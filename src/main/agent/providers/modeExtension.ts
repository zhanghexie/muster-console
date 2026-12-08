/**
 * 调度 Agent 的 ask / plan 模式（pi 内联扩展）。
 *
 * pi 核心不内置权限弹窗与计划模式，官方通过扩展 API 提供：
 * - `setActiveTools` + `tool_call` 拦截：ask（只读）与 plan（计划）模式都禁用
 *   edit/write，并把 bash 限制为只读白名单；
 * - `before_agent_start`：回合前注入模式提示（plan 要求输出编号计划）；
 * - `agent_end`：从回复中提取「Plan:」步骤 / 追踪 [DONE:n] 执行进度。
 *
 * 状态由 ModeController 持有（每工作区一个，piProvider 注册表管理），
 * orchestrator 通过 controller 与扩展通信（setMode / executePlan / 回调通知）。
 * 执行计划走 orchestrator.send 正常管道（不使用 pi.sendMessage 自触发回合，
 * 保证 UI 消息流、busy 状态与停止按钮行为一致）。
 */

import type { AgentMode, PlanStepView } from '../../../shared/types';
import { isReadOnlyShellCommand } from '../../../shared/guiWorkerPolicy';
import { extractPlan, markCompletedSteps, type ExtractedPlan } from '../../../shared/planExtract';
import { currentTurnUserText } from '../turnScope';
import { isSchedulerBackgroundTurn } from './schedulerPublication';
import { HOST_NOTIFICATION_CUSTOM_TYPE } from '../../../shared/hostNotification';
import { DELEGATION_GUIDANCE, DIRECT_EXECUTION_GUIDANCE, isSchedulerImplementationAction,
  isSchedulerImplementationTool, requestsSchedulerExecution } from './schedulerDelegation';

/** plan 模式直接禁用的工具（ask 同样禁用；bash 保留但走只读白名单） */
const READONLY_DISABLED_TOOLS = new Set(['edit', 'write']);

const schedulerReadOnlyContext =
  '调度只查看派单和回调所需的资料。将源码排查、技术核验和代码审查交给 Worker 或专家朋友做只读取证。需要用户决策时用 host.ask。';

const planContext = (role: 'worker' | 'scheduler') => `[PLAN MODE ACTIVE]
${role === 'scheduler' ? '你正处于计划模式，仅安排只读取证和拟定分工。' : '你正处于计划模式——只读探索，用于安全地分析代码。'}
限制：
- 内置 edit / write 工具已禁用
${role === 'scheduler'
  ? `${schedulerReadOnlyContext}\n根据回报拟定各步的执行方、交付物和验收标准。请`
  : '- bash 仅允许只读命令（查看/搜索类）\n请先探索代码，然后'}输出一份带编号的详细计划，格式：
Plan:
1. 第一步……
2. 第二步……
${role === 'scheduler'
  ? '本轮只派发取证和规划，待用户批准计划后再派发实施。'
  : '不要尝试做任何修改，只描述你将怎么做。如需澄清可以提问。'}
用户可能对计划提出修改意见：收到反馈后输出修订后的完整计划（同格式，不要只回差异）。`;

const askContext = (role: 'worker' | 'scheduler') => `[READ-ONLY MODE]
${role === 'scheduler' ? '用户开启了只读模式。本轮仅组织只读取证和回调。' : '用户开启了只读模式：你不允许修改任何东西。'}
- 内置 edit / write 工具已禁用
${role === 'scheduler'
  ? `${schedulerReadOnlyContext}\n依据负责方的结论和已有的用户可见证据答复。需要实施时先向用户说明，等用户同意并切换模式后再派发。`
  : '- bash 仅允许只读命令（查看/搜索类）\n请只做阅读、搜索、分析类工作；如需修改，先向用户说明并获得同意（用户会切换模式后再执行）。'}`;

/** pi 扩展 API 的最小结构（与 piProvider 的 PiApi 同风格：宽松类型） */
interface ModeExtApi {
  on: (event: string, handler: (event: never, ctx?: unknown) => unknown) => void;
  getActiveTools: () => string[];
  setActiveTools: (names: string[]) => void;
}

type ToolCallEvent = { toolName?: string; toolCallId?: string; input?: Record<string, unknown> };
type BeforeAgentStartResult = {
  message?: { customType?: string; content: string; display?: boolean };
};
type AgentEndEvent = { messages?: Array<{ role?: string; content?: unknown }> };

function assistantText(messages: AgentEndEvent['messages']): string {
  if (!messages) return '';
  const parts: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'assistant') continue;
    const c = m.content;
    if (typeof c === 'string') parts.unshift(c);
    else if (Array.isArray(c)) {
      parts.unshift(
        c
          .map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : ''))
          .join('\n')
      );
    }
    // 只取最后一条 assistant
    break;
  }
  return parts.join('\n');
}

export class ModeController {
  mode: AgentMode;
  planSteps: PlanStepView[] = [];
  executing = false;
  /** 由扩展 factory 注入：切换工具集 */
  applyTools: (() => void) | null = null;
  /** 计划提取 / 进度更新 / 全部完成回调（orchestrator 更新计划卡消息） */
  onPlanExtracted: ((plan: ExtractedPlan) => void) | null = null;
  onPlanUpdated: ((steps: PlanStepView[]) => void) | null = null;
  onPlanCompleted: (() => void) | null = null;

  constructor(initial: AgentMode = 'default') {
    this.mode = initial;
  }

  setMode(mode: AgentMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    // 离开 plan 时清掉旧计划状态
    if (mode !== 'plan') {
      this.planSteps = [];
      this.executing = false;
    }
    this.applyTools?.();
  }

  /** 开始执行计划：置 executing、刷新工具集，返回执行 prompt（走 orchestrator.send） */
  executePlan(): string | null {
    if (this.mode !== 'plan' || this.executing || this.planSteps.length === 0) return null;
    this.executing = true;
    this.applyTools?.();
    const remaining = this.planSteps
      .filter((s) => !s.completed)
      .map((s) => `${s.step}. ${s.text}`)
      .join('\n');
    return `执行以下计划：

${remaining}

按顺序执行每一步。每完成一步，在回复中包含 [DONE:${this.planSteps[0].step}] 样式的标记（数字为步骤号）。`;
  }

  abandonPlan(): void {
    this.planSteps = [];
    this.executing = false;
    this.applyTools?.();
  }
}

/** 每 wsId 一个 controller；session 重建时由 piProvider 更新 */
const controllers = new Map<string, ModeController>();

export function getModeController(wsId?: string): ModeController | undefined {
  return wsId ? controllers.get(wsId) : undefined;
}

export function ensureModeController(wsId: string | undefined, initial: AgentMode): ModeController {
  const key = wsId || 'default';
  let c = controllers.get(key);
  if (!c) {
    c = new ModeController(initial);
    controllers.set(key, c);
  }
  // 已有 controller 的模式同步由 orchestrator.bindModeController 负责（需触发 applyTools）
  return c;
}

export interface ModeToolBinding {
  attach(): void;
  detach(): void;
}

/** 创建 mode 扩展 factory（加入 DefaultResourceLoader.extensionFactories） */
export function createModeExtensionFactory(
  controller: ModeController,
  role: 'worker' | 'scheduler' = 'worker',
  bindTools: (binding: ModeToolBinding) => void = binding => binding.attach()
): (api: ModeExtApi) => void {
  return (api) => {
    let filteredTools: string[] = [];
    let orderBeforeFiltering: string[] = [];
    let directRequest = false;
    let backgroundTurn = false;
    let sawStartingMessage = false;

    /** ask / plan（非执行态）都进入只读工具集：禁 edit/write */
    const readonlyActive = (): boolean =>
      controller.mode === 'ask' || (controller.mode === 'plan' && !controller.executing);
    const restrictImplementation = (): boolean =>
      role === 'scheduler' && controller.mode !== 'default' && (!directRequest || readonlyActive());

    const applyTools = (): void => {
      const active = api.getActiveTools();
      const availableNames = new Set([...active, ...filteredTools]);
      const available = [...new Set([...orderBeforeFiltering.filter(name => availableNames.has(name)), ...availableNames])];
      const hidden = (name: string): boolean => (readonlyActive() && READONLY_DISABLED_TOOLS.has(name)) ||
        (restrictImplementation() && isSchedulerImplementationTool(name));
      filteredTools = available.filter(hidden);
      orderBeforeFiltering = filteredTools.length ? available : [];
      const selected = available.filter(name => !hidden(name));
      if (selected.length !== active.length || selected.some((name, index) => name !== active[index])) {
        api.setActiveTools(selected);
      }
    };
    const detach = (): void => {
      if (controller.applyTools === applyTools) controller.applyTools = null;
    };
    bindTools({ attach: () => { controller.applyTools = applyTools; }, detach });
    api.on('session_shutdown', detach);

    // 会话建立/恢复时若已在只读类模式（ask/plan），立即收掉写工具
    api.on('session_start', () => {
      if (readonlyActive() || restrictImplementation()) applyTools();
    });

    // 只读类模式：bash 仅放行只读白名单（powershell 同判——无 Git Bash 时 driver 会
    // 把 bash 换成 pi 自带 powershell，只判 bash 该门控会整体失效，M-2）
    api.on('tool_call', async (raw: never) => {
      const event = raw as ToolCallEvent;
      const tool = String(event.toolName ?? '');
      if (restrictImplementation() && (isSchedulerImplementationTool(tool) ||
          isSchedulerImplementationAction(tool, event.input))) {
        return { block: true, reason: 'Delegate this implementation to a Worker with host.sessions.create, or send the follow-up using host.mail.send.' };
      }
      if ((readonlyActive() || restrictImplementation()) && (tool === 'bash' || tool === 'powershell')) {
        const command = String(event.input?.command ?? '');
        if (!isReadOnlyShellCommand(command)) {
          return {
            block: true,
            reason: readonlyActive()
              ? `当前为${controller.mode === 'ask' ? '只读' : '计划'}模式，仅允许只读命令（被拒：${command.slice(0, 120)}）。如需修改请先经用户切换模式/批准执行。`
              : 'The scheduler shell allows targeted read-only commands. Send implementation or test work to a Worker.'
          };
        }
      }
      return;
    });

    // 回合前注入模式上下文
    api.on('before_agent_start', (raw: never) => {
      // pi>=1.2：idle 的 sendCustomMessage({triggerTurn:true}) 触发的 run（memory 回执/安全审查）
      // 也走本钩子；此类结构化 run 不注入模式上下文，维持旧版注入面
      const startEvent = raw as { messageType?: 'user' | 'custom'; systemPromptOptions: { selectedTools: string[]; sections: Record<string, string> } };
      if (role === 'scheduler') {
        backgroundTurn = isSchedulerBackgroundTurn();
        directRequest = startEvent.messageType === 'user' && !readonlyActive() && requestsSchedulerExecution(currentTurnUserText());
        sawStartingMessage = false;
        applyTools();
        startEvent.systemPromptOptions.selectedTools = api.getActiveTools();
        startEvent.systemPromptOptions.sections['scheduler-delegation'] = directRequest
          ? DIRECT_EXECUTION_GUIDANCE : DELEGATION_GUIDANCE + (readonlyActive()
            ? '\n- Limit delegated work to read-only evidence and planning. Wait for user approval before dispatching implementation.' : '');
      }
      if (startEvent.messageType === 'custom') return undefined;
      if (controller.mode === 'plan' && !controller.executing) {
        if (backgroundTurn) return;
        const result: BeforeAgentStartResult = {
          message: { customType: 'agent-mode-context', content: planContext(role), display: false }
        };
        return result;
      }
      if (controller.mode === 'ask') {
        const result: BeforeAgentStartResult = {
          message: { customType: 'agent-mode-context', content: askContext(role), display: false }
        };
        return result;
      }
      if (controller.mode === 'plan' && controller.executing && controller.planSteps.length > 0) {
        const remaining = controller.planSteps
          .filter((s) => !s.completed)
          .map((s) => `${s.step}. ${s.text}`)
          .join('\n');
        const result: BeforeAgentStartResult = {
          message: {
            customType: 'agent-mode-context',
            content: restrictImplementation()
              ? `[EXECUTING PLAN]\n剩余步骤：\n${remaining}\n将获批步骤派给 Worker 或请专家朋友协调。依据负责方的技术核验结论和用户可见效果确认步骤完成后，再用 [DONE:n] 标记。缺少证据时请负责方补充。`
              : `[EXECUTING PLAN - 已授权完整工具]\n剩余步骤：\n${remaining}\n按顺序执行，完成后用 [DONE:n] 标记。`,
            display: false
          }
        };
        return result;
      }
      return;
    });

    if (role === 'scheduler') {
      const closeDirectRequest = (): void => {
        if (!directRequest) return;
        directRequest = false;
        applyTools();
      };
      // Steering joins an existing Pi run. Never carry a previous instruction's
      // implementation tools into the newly consumed user message or host notification.
      api.on('message_start', raw => {
        const message = (raw as { message?: { role?: string; customType?: string } }).message;
        if (message?.role === 'user') {
          if (sawStartingMessage) closeDirectRequest();
          sawStartingMessage = true;
        } else if (message?.role === 'custom' && message.customType === HOST_NOTIFICATION_CUSTOM_TYPE) {
          closeDirectRequest();
        }
      });
      api.on('agent_settled', closeDirectRequest);
    }

    // 回合结束：提取计划 / 追踪进度
    api.on('agent_end', (raw: never) => {
      const event = raw as AgentEndEvent;
      const text = assistantText(event.messages);
      if (controller.mode === 'plan' && !controller.executing) {
        // A mail-handling turn cannot replace the user's pending plan with its internal prose.
        if (backgroundTurn) return;
        const extracted = extractPlan(text);
        if (extracted) {
          controller.planSteps = extracted.steps;
          controller.onPlanExtracted?.(extracted);
        }
        return;
      }
      if (controller.executing && controller.planSteps.length > 0) {
        if (markCompletedSteps(text, controller.planSteps)) {
          controller.onPlanUpdated?.(controller.planSteps);
        }
        if (controller.planSteps.every((s) => s.completed)) {
          controller.executing = false;
          controller.onPlanCompleted?.();
        }
      }
    });
  };
}
