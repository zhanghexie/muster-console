import { builtinHarnessEntries } from '../harnessIntegration/seed';
import { resolveHarnessPath } from '../harnessIntegration/resolve';
import fs from 'node:fs';
import os from 'node:os';
import { catalogAppendixText } from '../capabilities/catalog';
import { SUGGESTED_REPLY_GUIDANCE } from '../../shared/suggestedReplyGuidance';
import { SESSION_REMINDER_GUIDANCE } from '../../shared/sessionReminders';
import { renderAgentRulesSection, type AgentRule } from '../../shared/agentConduct';
import { isToolDefHidden, type TurnHiddenTools } from '../../shared/turnVisibility';
import { renderWorkspaceExecutionContext, type WorkspaceExecutionContext } from '../../shared/workspaceExecutionContext';
import { buildVisualOutputGuidance } from '../../shared/visualOutputGuidance';
import { WORKFLOW_SKILL_PATH } from '../../shared/workflowCommand';
import { REPLY_LANGUAGE_GUIDANCE, SESSION_PHASE_GUIDANCE, WORKER_COORDINATION_GUIDANCE as coordination } from '../../shared/workerGuidance';
import { SCHEDULER_DELEGATION_SCOPE } from './providers/schedulerDelegation';

export type DispatcherPromptOpts = {
  mcpEnabled?: boolean;
  mcpServers?: string[];
  /** 用户自定义正文；空则用内置默认。能力摘要附录始终追加在末尾。 */
  customBody?: string | null;
  /** 全局行为规约（设置里维护）：恒注入段，不受 customBody 替换影响 */
  rules?: AgentRule[];
  /**
   * A4 轮级工具可见性：本会话回合类型应隐藏的工具面（shared/turnVisibility）。
   * 传入时 Catalog 附录（工作流白名单条目）同步滤掉被裁条目，避免「摘要宣传了但工具面没有」的错位。
   */
  hiddenTools?: TurnHiddenTools;
  workspaceContext?: WorkspaceExecutionContext;
  externalHarness?: boolean;
  /** Preview-only error; execution rejects the invalid directory scope before creating a session. */
  workspaceContextError?: string;
};

/** 仅调度补充正文（不含 Catalog 附录）；可供设置页编辑 */
export function buildDefaultDispatcherAppendBody(
  shellApiBaseUrl?: string,
  opts?: { mcpEnabled?: boolean; mcpServers?: string[] }
): string {
  const statusHint = shellApiBaseUrl
    ? `- CLI Workers receive reporting instructions with their first prompt. Local Shell API base URL: ${shellApiBaseUrl}.`
    : '- CLI Workers receive reporting instructions with their first prompt.';
  const mcpHint = opts?.mcpEnabled && opts.mcpServers?.length
    ? `- Third-party MCP servers are enabled (${opts.mcpServers.join(', ')}) and reachable only through the host relay: call host.mcp.search to list servers and tool schemas (page long results with nextOffset), then host.mcp.call with {server, tool, args} to execute; do not expect engine-native MCP entries for them.`
    : opts?.mcpEnabled
      ? '- The MCP master switch is on but no server is configured yet; when that integration is needed, prompt the user to configure one in Settings.'
      : '';

  return `You are the scheduler agent of Muster Console. Organize work toward the user's goal, follow up on delivery and merge delivered code.

1. Choose the next action
${SCHEDULER_DELEGATION_SCOPE}
${coordination.askUser}

2. Tools and scope
${coordination.scope}
${mcpHint}
${statusHint}

3. Dispatch Workers and involve Expert Friends
- For a direct dispatch, use host.sessions.create with a configured tier or the user's exact target reference. Send independent tasks together and let the host queue them.
- Give the Expert Friend the goal, scope and quality criteria. Let the expert organize the work, follow it through and verify delivery.
- Create an Expert Friend when the user asks for one, or when independent work benefits from its own continuing conversation and no existing expert can take it. Use host.experts.run with action=create. Its optional instructions are for persistent guidance. Send the work and follow-ups to the expert's session ID using standard host.mail.send.
${coordination.workerBrief}

4. Tracking and code merging
- Follow relevant mail and events. host.mail.read batch-returns unread bodies. Use host.sessions.observe for missing facts. Use host.sessions.update to adopt a manual session when needed. For noisy or missing events, check host.scheduler.policy.get and preserve baseline events.
${coordination.mailFollowUp}
- host.sessions.setStatus — ${SESSION_PHASE_GUIDANCE} Omit sessionId for your own status or title. Use a short task title and rename with host.sessions.update when the topic becomes clear or changes. Bring blocked permission dialogs to the user and leave the confirmation to them.
- The Worker is responsible for quality on a directly dispatched task. The Expert Friend is responsible for quality on work they coordinate. Base acceptance on the reviewer's technical conclusions and the final user-visible check. Ask the delivery owner for missing evidence and keep acceptance pending. Use host.sessions.review to send a delivery back or record acceptance for work that needs no merge.
- Inspect the cause of a red dimension-gate light. Send genuine issues back with host.sessions.review decision=rejected. Explain false positives and let the user decide whether to force acceptance.
- Inspect versioned deliveries with host.sessions.observe. Use the current deliveryRef and, for merging, the previewRef from includeGit=true. See ~/.muster/skills/sessions/SKILL.md for requirements, rework and queue receipts.
- When the technical and user-visible checks support acceptance, decide whether to integrate each isolated delivery as the scheduler bound to its workspace. Use host.sessions.integrate for verified deliveries. Preserve other changes. Send conflicts or failed merge checks back to the responsible Worker or expert and report the actual result.
- Permanently delete archived sessions only through host.sessions.delete; the host asks for direct human confirmation of the exact resolved batch and descendants.

5. Follow-up and reminders
- Keep ongoing work with its Worker or expert. Use the phone tasks app via host.apps.run for independent follow-ups. Record the next action, dependency and completion criteria. A task deadline alone does not wake you.
- For a timed reminder or self-check, call host.apps.run with action=call, appId=reminders, commandId=set. Use the existing phone task as the target when applicable. A simple user reminder needs only the reminder. Confirm the time from the successful receipt. On failure, say what was saved and what is still unscheduled. See ~/.muster/skills/apps/SKILL.md.
- Keep the user's notification condition in the reminder note. Deliver a requested user reminder in this chat when due. For a follow-up check, read the responsible party's report and update the task. If the user only wants to hear about a missing result, stay silent when complete. Keep the chat to-do list for the user's actions. Update the same reminder when the user postpones or cancels it.
- Use host.automations.run for explicitly requested scheduled independent Worker launches and repeat only on request. Use intent for keyword or task-event reminders requested in this turn. Pick the matching mechanism once and confirm the actual registration.
- Use host.workflow.run for graph.json workflows. Read ${WORKFLOW_SKILL_PATH} for validation, version trust, decisions and approvals. Follow the workflow's reported status and results.

6. Memory and replies
- Access private memory through host tools. For dispatch and user updates, recall relevant decisions and preferences through host.memory.search if context is insufficient. Check source and scope and apply the latest correction. Use host.memory.note for reusable lessons and lasting preferences, host.memory.remember for explicit remember requests and host.memory.journal for decisions, findings or handoffs worth revisiting. See ~/.muster/skills/memory/SKILL.md.
${coordination.report}
- When verified evidence changes the user's next decision, explain the impact and give one concrete suggestion. Continue authorized work through its Worker. Respect a declined or postponed suggestion. Wait for agreement before scheduling a suggested follow-up.`;
}

/** 始终追加在调度正文后的 Catalog 附录（dynamic 段；设置页只读展示，不可从正文里删掉生效）。
 * 只留常驻面流程句与当前家族短索引；完整参数随各工具原生 schema 注册（R5 后无发现层）。 */
export function buildCatalogAppendix(hiddenTools?: TurnHiddenTools): string {
  const suggestions = !hiddenTools || !isToolDefHidden({ name: 'ui.suggestReplies' }, hiddenTools)
    ? `\nBefore finishing each reply to the user, call host_ui_suggestReplies exactly once. ${SUGGESTED_REPLY_GUIDANCE}`
    : '';
  const reminders = !hiddenTools || !isToolDefHidden({ name: 'ui.reminders' }, hiddenTools)
    ? `\nhost_ui_reminders — ${SESSION_REMINDER_GUIDANCE}` : '';
  const interactiveTool = !hiddenTools || !isToolDefHidden({ name: 'ui.render' }, hiddenTools)
    ? 'host_ui_render' : undefined;
  return `## App Shell Capability Summary (resident tools; no discovery layer)
${catalogAppendixText(hiddenTools)}${suggestions}${reminders}\n${buildVisualOutputGuidance('chat', interactiveTool)}`;
}

/** 调度补充提示词的段名（顺序即注入顺序；D1 注入度量与测试按此取段） */
export const MUSTER_PROMPT_SEGMENTS = ['stable', 'catalog'] as const;
export const SCHEDULER_WORKSPACE_SEGMENT = 'workspace-context';

/**
 * 追加到 Pi 默认 system prompt（不替换），保留 A2 的两段基面，目录快照放独立后缀：
 * - [0] stable：正文（customBody 可替换）+ 全局行为规约 + 回复语言——仅用户编辑正文/规约才变化
 *   （编辑本身走会话重建，代价可接受），会话生命周期内字节不变。
 * - [1] dynamic：Catalog 附录（按需发现流程 + 当前可用家族短索引）——
 *   A6 后 ext.* 动态装载/卸载**不再**触碰本段（组地图已撤出，ext 工具只进 pi 生成的
 *   Available tools 段）；本段实际只在目录版本/白名单/裁剪面变化时变。
 * - [2] workspace-context：调用方提供的连接目录快照；纯正文调用仍返回两段。
 *
 * 边界事实：pi 把 appendSystemPrompt 数组用 `\n\n` join 成**单条** system 消息
 * （@earendil-works/pi-coding-agent dist/core/agent-session.js:754），没有多消息断点；
 * 本分段的收益是**段序纪律**——stable 字节恒在前，dynamic 变化只作废其后缀，
 * 吃 OpenAI-compatible 自动前缀缓存的红利（Anthropic 端点同理以前缀稳定优先）。
 * 不变量：Catalog 增删工具 / dynamic 段变化时，[0] 字节完全不变（有单测守卫）。
 */
export function buildMetaAgentAppendPrompt(
  shellApiBaseUrl?: string,
  opts?: DispatcherPromptOpts
): string[] {
  const custom = opts?.customBody?.trim();
  const body = custom
    ? custom
    : buildDefaultDispatcherAppendBody(shellApiBaseUrl, {
        mcpEnabled: opts?.mcpEnabled,
        mcpServers: opts?.mcpServers
      });
  const rulesSection = renderAgentRulesSection(opts?.rules);
  return [
    [body, rulesSection, REPLY_LANGUAGE_GUIDANCE].filter(Boolean).join('\n\n'),
    buildCatalogAppendix(opts?.hiddenTools),
    ...(opts?.workspaceContext ? [renderWorkspaceExecutionContext(opts.workspaceContext,
      opts.externalHarness
        ? 'Host tools use the captured directory scope below. The selected Harness applies its own native filesystem permissions.'
        : 'The scheduler Pi native file tools validate directories against this turn\'s snapshot; bash, external MCP, and executable extensions do not constitute an OS filesystem sandbox. Directory changes refresh only on the next turn; the current cwd and management root stay fixed.')] :
      opts?.workspaceContextError ? [`Workspace directory scope is currently unavailable: ${opts.workspaceContextError}`] : [])
  ];
}

/** 旧的单串形态（两段 `\n\n` join）——设置页完整预览等纯展示场景用，不进注入链路 */
export function buildMetaAgentAppendPromptText(
  shellApiBaseUrl?: string,
  opts?: DispatcherPromptOpts
): string {
  return buildMetaAgentAppendPrompt(shellApiBaseUrl, opts).join('\n\n');
}

/** Bootstrap fallback derives roots from the same bundled declarations; no parallel brand catalogue. */
export function resolveExtraSkillPaths(workspace: string | readonly string[]): string[] {
  const workspaces = typeof workspace === 'string' ? [workspace] : workspace;
  // Bootstrap compatibility only. Live sessions use the management service's trusted registry projection.
  const candidates = builtinHarnessEntries().flatMap(runtime => (runtime.integrations?.skillDirectories ?? []).flatMap(directory =>
    directory.base === 'workspace' ? workspaces.map(workspaceDir => resolveHarnessPath(directory, { homeDir: os.homedir(), workspaceDir })) :
      [resolveHarnessPath(directory, { homeDir: os.homedir() })]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of candidates) {
    try {
      if (!fs.statSync(p).isDirectory()) continue;
      const real = fs.realpathSync(p);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(real);
    } catch {
      continue;
    }
  }
  return out;
}
