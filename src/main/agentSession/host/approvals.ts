import { hasConfiguredPermissions, initialGuiWorkerMode, isOpen } from './internal';
/**
 * AgentSessionHost 工具执行人机门：审批卡（含后台子代理审批冒泡）与用户提问卡。
 * 主进程是审批/消息状态的唯一 writer；卡面渲染与应答经渲染层 IPC 回流。
 */
import { randomUUID } from 'node:crypto';
import { decideToolCallPermission } from '../tools/policy';
import type {
  GuiApprovalDecision,
  GuiApprovalRequest,
  GuiUserQuestionOutcome,
  GuiUserQuestionRequest
} from '../types';
import { automaticApprovalDecision, isNativeAllow } from '../drivers/nativePermissionPolicy';
import type { GuiApprovalView, GuiChatMessage } from '../../../shared/guiWorker';
import { HUMAN_RESPONSE_TIMEOUT_MESSAGE, rememberInteraction } from '../../../shared/humanInteraction';
import { humanResponseDeadline, scheduleHumanResponseDeadline } from '../humanResponseDeadline';
import { t } from '../../../shared/i18n';
import type { GuiWorkerMode } from '../../../shared/types';
import { isPlanToolName } from '../../../shared/planExtract';
import {
  buildPlanApprovalGate,
  parsePlanSubmission,
  resolvePlanApproval
} from '../../../shared/planApproval';
import type { HostCore, SessionEntry } from './internal';
import { applySignal, log, persistEntry, syncEntry } from './base';
import { approvalSignal } from '../../tasks/deliveryAuthority';

const timedOutApproval: GuiApprovalDecision = { approved: false, timedOut: true, reason: HUMAN_RESPONSE_TIMEOUT_MESSAGE };

function approvalView(req: GuiApprovalRequest, approvalId: string, deadlineAt: number): GuiApprovalView {
  return {
    approvalId, deadlineAt, status: 'pending',
    toolCallId: req.toolCallId, toolName: req.toolName, input: req.input, reason: req.reason,
    nativeChoices: req.nativeChoices, nativeSource: req.nativeSource
  };
}

function settleApprovalView(message: GuiChatMessage | null | undefined, id: string, decision: GuiApprovalDecision, cancelled: boolean): void {
  if (message?.approval?.approvalId !== id) return;
  message.approval = {
    ...message.approval,
    status: decision.timedOut ? 'timedOut' : cancelled ? 'aborted' : decision.approved ? 'approved' : 'denied',
    ...(decision.nativeChoiceId === undefined ? {} : { chosenNativeId: decision.nativeChoiceId }),
    ...(decision.reason === undefined || decision.timedOut ? {} : { decisionReason: decision.reason })
  };
}

function restoreActivity(host: HostCore, entry: SessionEntry, source: string): void {
  if (entry.closed) return;
  if (entry.activeApproval || entry.activeUserQuestion ||
      [...host.subagentApprovals.values()].some(approval => approval.sessionId === entry.sessionId)) {
    host.ctx.sessions.broadcast?.();
    return;
  }
  applySignal(host, entry, entry.busy ? 'active' : 'idle', source);
}

export function respondApproval(
  host: HostCore,
  sessionId: string,
  approvalId: string,
  approved: boolean,
  reason?: string,
  nativeChoiceId?: string
): boolean {
  // 后台子代理审批卡：按 approvalId 独立应答（先查冒泡表，再走本回合审批）
  const sub = host.subagentApprovals.get(approvalId);
  if (sub) {
    const entry = host.entries.get(sessionId);
    if (!entry || sub.sessionId !== sessionId || !sub.isCurrent()) return false;
    if (Date.now() >= sub.deadlineAt) {
      finishSubagentApproval(host, entry, approvalId, timedOutApproval);
      return false;
    }
    const choice = sub.nativeChoices?.find(item => item.id === nativeChoiceId);
    if (sub.nativeChoices ? !choice : nativeChoiceId !== undefined) return false;
    return finishSubagentApproval(host, entry, approvalId,
      choice ? { approved: isNativeAllow(choice), nativeChoiceId } : { approved, reason });
  }
  const entry = host.entries.get(sessionId);
  if (!entry) return false;
  const active = entry.activeApproval;
  if (active?.approvalId !== approvalId || (active.isCurrent && !active.isCurrent())) return false;
  if (Date.now() >= (active.deadlineAt ?? Infinity)) {
    resolveApprovalInternal(host, entry, approvalId, timedOutApproval);
    return false;
  }
  if (active.nativeChoices) {
    const choice = active.nativeChoices.find(item => item.id === nativeChoiceId);
    if (!choice || !active.isCurrent?.()) return false;
    return resolveApprovalInternal(host, entry, approvalId, { approved: isNativeAllow(choice), nativeChoiceId });
  }
  if (nativeChoiceId) return false;
  return resolveApprovalInternal(host, entry, approvalId, { approved, reason });
}

/** fire-time 模式快照（后台子代理审批门控活读用）；会话未打开返回 null */
export function getPolicyState(
  host: HostCore,
  sessionId: string
): { mode: GuiWorkerMode; planExecuting: boolean; allowedPrompts: string[] } | null {
  const entry = host.entries.get(sessionId);
  if (!entry) {
    const session=host.ctx.sessions.get(sessionId);
    return session&&isOpen(host,sessionId)?{mode:initialGuiWorkerMode(session),planExecuting:false,allowedPrompts:[]}:null;
  }
  return approvalPolicy(entry);
}

export function approvalPolicy(entry: SessionEntry): { mode: GuiWorkerMode; planExecuting: boolean; allowedPrompts: string[] } {
  if (entry.deliveryAuthority && !entry.deliveryAuthority.isCurrent()) {
    return { mode: 'ask', planExecuting: false, allowedPrompts: [] };
  }
  return {
    mode: entry.mode,
    planExecuting: entry.planExecuting,
    allowedPrompts: entry.planAllowedPrompts
  };
}

/**
 * 后台子代理审批冒泡：在父会话消息流挂一张独立审批卡（不占当前回合）。
 * 卡面渲染与应答复用现有审批卡 UI（respondApproval 按 approvalId 匹配）。
 */
function requestSubagentHumanApproval(
  host: HostCore,
  parentSessionId: string,
  req: GuiApprovalRequest,
  signal?: AbortSignal
): Promise<GuiApprovalDecision> {
  const entry = host.entries.get(parentSessionId);
  if (!entry || entry.closed || signal?.aborted) return Promise.resolve({ approved: false, reason: '父会话已关闭' });
  const isCurrent = () => !entry.closed && !entry.abortRequested && !signal?.aborted &&
    host.entries.get(parentSessionId) === entry && !!host.ctx.sessions.get(parentSessionId);
  return new Promise<GuiApprovalDecision>((resolve) => {
    const approvalId = randomUUID();
    const deadlineAt = humanResponseDeadline(req.timeoutMs);
    const card: GuiChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      parts: [],
      approval: approvalView(req, approvalId, deadlineAt),
      ts: Date.now()
    };
    entry.messages.push(card);
    const cancel = () => finishSubagentApproval(host, entry, approvalId, signal?.reason === HUMAN_RESPONSE_TIMEOUT_MESSAGE
      ? timedOutApproval : { approved: false, reason: t('审批请求已取消') }, true);
    const stopTimer = scheduleHumanResponseDeadline(deadlineAt, () => finishSubagentApproval(host, entry, approvalId, timedOutApproval));
    host.subagentApprovals.set(approvalId, { requestedAt: card.ts, cardId: card.id, sessionId: parentSessionId, deadlineAt, nativeChoices: req.nativeChoices, isCurrent,
      resolve: decision => { stopTimer(); signal?.removeEventListener('abort', cancel); resolve(decision); } });
    signal?.addEventListener('abort', cancel, { once: true });
    applySignal(host, entry, 'blocked', 'gui-subagent-approval');
    persistEntry(host, entry, [card]);
    syncEntry(host, entry);
  });
}

function finishSubagentApproval(host: HostCore, entry: SessionEntry, id: string, decision: GuiApprovalDecision, cancelled = false): boolean {
  const pending = host.subagentApprovals.get(id);
  if (!pending || pending.sessionId !== entry.sessionId) return false;
  host.subagentApprovals.delete(id);
  if (Date.now() >= pending.deadlineAt) decision = timedOutApproval;
  const message = entry.messages.find(item => item.id === pending.cardId);
  settleApprovalView(message, id, decision, cancelled);
  pending.resolve(decision);
  restoreActivity(host, entry, 'gui-subagent-approval-resolved');
  persistEntry(host, entry, [message]);
  syncEntry(host, entry);
  return true;
}

/** Background operations keep their parent-session identity and originating cancellation. */
export async function requestSubagentApproval(host: HostCore, parentSessionId: string, req: GuiApprovalRequest, signal?: AbortSignal): Promise<GuiApprovalDecision> {
  const entry = host.entries.get(parentSessionId);
  if (!entry || entry.closed || entry.abortRequested || signal?.aborted || !host.ctx.sessions.get(parentSessionId)) {
    return { approved: false, reason: 'Parent session is closed or the request was cancelled' };
  }
  const authority = entry.deliveryAuthority;
  const cancelled = { approved: false, reason: t('审批请求已取消') };
  if (authority && !authority.isCurrent()) return cancelled;
  signal = approvalSignal(authority, signal);
  const human = (reason: string) => usesAutomaticPermissions(host, entry) || req.nativeChoices?.length === 0
    ? Promise.resolve(automaticApprovalDecision(req.nativeChoices))
    : requestSubagentHumanApproval(host, parentSessionId, { ...req, reason }, signal);
  const result = await (req.nativeChoices ? human(req.reason ?? 'Native permission request') : authorizeWorkerOperation(host, entry, req, human));
  return authority && !authority.isCurrent() ? cancelled : result;
}

/** 拒绝某会话消息流里还挂着的子代理审批卡（close/clear 用） */
export function rejectSubagentApprovalsFor(host: HostCore, entry: SessionEntry, reason: string): void {
  cancelPlanApproval(entry);
  for (const [aid, sub] of [...host.subagentApprovals]) {
    if (sub.sessionId !== entry.sessionId) continue;
    finishSubagentApproval(host, entry, aid, { approved: false, reason }, true);
  }
}

export function resolveApprovalInternal(
  host: HostCore,
  entry: SessionEntry,
  approvalId: string,
  decision: GuiApprovalDecision,
  cancelled = false
): boolean {
  const ap = entry.activeApproval;
  if (!ap || ap.approvalId !== approvalId) return false;
  entry.activeApproval = null;
  if (Date.now() >= (ap.deadlineAt ?? Infinity)) decision = timedOutApproval;
  const message = ap.message ?? entry.assistant;
  settleApprovalView(message, approvalId, decision, cancelled);
  ap.resolve(decision);
  restoreActivity(host, entry, 'gui-approval-resolved');
  persistEntry(host, entry, [message]);
  syncEntry(host, entry);
  return true;
}

/**
 * C2 计划门：计划类工具提交（结构化工具输入）→ 会话输入区。
 * 批准 → 回灌「Approved Plan」+ allowedPrompts 预授权；空答案=拒绝；计划卡可回看（挂卡照旧）。
 */
const planApproval = new WeakMap<SessionEntry, { controller: AbortController; approve(): void }>();

export function cancelPlanApproval(entry: SessionEntry): void {
  planApproval.get(entry)?.controller.abort();
}

async function handlePlanApproval(
  host: HostCore,
  entry: SessionEntry,
  req: GuiApprovalRequest,
  signal?: AbortSignal,
  isCurrent?: () => boolean
): Promise<GuiApprovalDecision> {
  if (entry.closed) return { approved: false, reason: t('会话已关闭') };
  const sub = parsePlanSubmission(req.toolName, req.input);
  // 空答案=拒绝：提不出够长计划正文就地拒绝，不进卡
  if (!sub) return { approved: false, reason: t('计划为空或过短，已拒绝') };
  const gate = buildPlanApprovalGate(sub);
  const controller = new AbortController();
  let auto = usesAutomaticPermissions(host, entry);
  const cancel = () => controller.abort();
  let result: Parameters<typeof resolvePlanApproval>[1];
  if (auto) {
    result = { confirmed: true };
  } else {
    cancelPlanApproval(entry);
    planApproval.set(entry, { controller, approve() {
      auto = true;
      controller.abort();
    } });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      const approve = t('批准计划');
      const answer = await handleUserQuestionRequest(host, entry, {
        approval: true, timeoutMs: req.timeoutMs,
        questions: [{ id: 'plan-approval', question: t('审批计划'),
          detail: [gate.summary, gate.confirmNote].filter(Boolean).join('\n\n'),
          options: [{ label: approve }, { label: t('拒绝') }],
          intent: { kind: 'plan-review', approve } }]
      }, controller.signal);
      if (answer.kind === 'timedOut') return timedOutApproval;
      const selected = answer.kind === 'answered' && answer.answers.length === 1 ? answer.answers[0] : undefined;
      result = selected?.id === 'plan-approval' && selected.custom !== undefined
        ? { kind: 'custom', freeText: selected.custom }
        : { confirmed: selected?.id === 'plan-approval' && selected.selected.length === 1 && selected.selected[0] === approve };
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (planApproval.get(entry)?.controller === controller) planApproval.delete(entry);
    }
  }
  if (entry.closed || entry.abortRequested || signal?.aborted || (controller.signal.aborted && !auto) || (isCurrent && !isCurrent())) {
    return { approved: false, reason: t('审批请求已取消') };
  }
  const outcome = resolvePlanApproval(sub, auto && usesAutomaticPermissions(host, entry) ? { confirmed: true } : result);
  if (!outcome.approved) {
    return {
      approved: false,
      reason:
        outcome.reason === 'empty-answer'
          ? t('空答案视为拒绝')
          : (outcome.freeText ?? t('计划未获批准'))
    };
  }
  // C2 批准产物落会话：feedback 经下一回合 turn-prefix 回灌（takePlanApprovedFeedback
  // 取走即清）；allowedPrompts 即刻生效（decideToolCallPermission 的 shell 预授权面，
  // 严格匹配——等值/纯空白前缀，含元字符不命中）
  if (outcome.feedback) entry.planApprovedFeedback = outcome.feedback;
  if (entry.deliveryAuthority) {
    // Keep grants explicitly issued in unrelated, direct user conversations.
    const prompts = entry.planDeliveryGrant?.prompts ?? new Set<string>();
    for (const prompt of outcome.allowedPrompts ?? []) if (!entry.planAllowedPrompts.includes(prompt)) prompts.add(prompt);
    entry.planDeliveryGrant = { authority: entry.deliveryAuthority, prompts, feedback: outcome.feedback };
  } else if (entry.planDeliveryGrant) {
    for (const prompt of outcome.allowedPrompts ?? []) entry.planDeliveryGrant.prompts.delete(prompt);
    if (outcome.feedback) entry.planDeliveryGrant.feedback = undefined;
  }
  if (outcome.allowedPrompts?.length) {
    const merged = [
      ...new Set([...entry.planAllowedPrompts, ...outcome.allowedPrompts])
    ];
    entry.planAllowedPrompts = merged.slice(0, 20);
  }
  syncEntry(host, entry);
  return {
    approved: true,
    feedback: outcome.feedback,
    allowedPrompts: outcome.allowedPrompts
  };
}

/** C2 计划批准回灌：startTurn 前缀注入用；取走即清（不重复注入） */
export function takePlanApprovedFeedback(entry: SessionEntry): string {
  const fb = entry.planApprovedFeedback ?? '';
  entry.planApprovedFeedback = null;
  return fb;
}

function usesAutomaticPermissions(host: HostCore, entry: SessionEntry): boolean {
  const session = host.ctx.sessions.get(entry.sessionId);
  return !!session && !session.archived && !hasConfiguredPermissions(session);
}

export function resolveAutomaticApprovals(host: HostCore, entry: SessionEntry): void {
  if (!usesAutomaticPermissions(host, entry)) return;
  if (entry.busy && !entry.closed && !entry.abortRequested) planApproval.get(entry)?.approve();
  const active = entry.activeApproval;
  if (active) {
    const valid = entry.busy && !entry.closed && !entry.abortRequested && (active.isCurrent?.() ?? !active.nativeChoices);
    const decision = valid ? automaticApprovalDecision(active.nativeChoices) : { approved: false, reason: t('审批请求已取消') };
    resolveApprovalInternal(host, entry, active.approvalId, decision);
  }
  for (const [approvalId, pending] of host.subagentApprovals) {
    if (pending.sessionId !== entry.sessionId || !pending.isCurrent()) continue;
    finishSubagentApproval(host, entry, approvalId, automaticApprovalDecision(pending.nativeChoices));
  }
}

/** C2 计划门：计划类工具提交进入会话输入区，沿用原有审批策略。 */
export async function handleApprovalRequest(
  host: HostCore,
  entry: SessionEntry,
  req: GuiApprovalRequest,
  signal?: AbortSignal,
  isCurrent?: () => boolean
): Promise<GuiApprovalDecision> {
  const authority = entry.deliveryAuthority;
  const current = () => (!authority || authority.isCurrent()) && (!isCurrent || isCurrent());
  const decision = await requestCurrentApproval(host, entry, req, approvalSignal(authority, signal), authority ? current : isCurrent);
  return authority && !authority.isCurrent() ? { approved: false, reason: t('审批请求已取消') } : decision;
}

async function requestCurrentApproval(
  host: HostCore, entry: SessionEntry, req: GuiApprovalRequest, signal?: AbortSignal, isCurrent?: () => boolean
): Promise<GuiApprovalDecision> {
  if (signal?.aborted || entry.closed || entry.abortRequested || (isCurrent && !isCurrent())) return { approved: false, reason: t('审批请求已取消') };
  if (req.nativeChoices) {
    if (!isCurrent?.()) return { approved: false, reason: t('审批请求已取消') };
    return queueExternalApproval(host, entry, req, signal, isCurrent);
  }
  if (entry.runtimeId !== 'pi') {
    if (req.requireHumanApproval) return queueExternalApproval(host, entry, req, signal, isCurrent);
    return { approved: false, reason: 'The engine did not provide native approval choices.' };
  }
  if (isPlanToolName(req.toolName)) {
    return handlePlanApproval(host, entry, req, signal, isCurrent);
  }
  return authorizeWorkerOperation(host, entry, req, reason => automaticOrHuman(host, entry, { ...req, reason }, signal, isCurrent));
}

const externalApprovals = new WeakMap<SessionEntry, Promise<unknown>>();

function queueExternalApproval(host: HostCore, entry: SessionEntry, req: GuiApprovalRequest, signal?: AbortSignal, isCurrent?: () => boolean): Promise<GuiApprovalDecision> {
  const cancelled = { approved: false, reason: t('审批请求已取消') };
  const turnId = entry.activeExecutionTurnId;
  const previous = externalApprovals.get(entry) ?? Promise.resolve();
  const result = previous.then(() => entry.closed || entry.abortRequested || !turnId ||
    entry.activeExecutionTurnId !== turnId || signal?.aborted || (isCurrent && !isCurrent())
    ? cancelled : automaticOrHuman(host, entry, req, signal, isCurrent));
  const tail = result.catch(() => {});
  externalApprovals.set(entry, tail);
  void tail.finally(() => {
    if (externalApprovals.get(entry) === tail) externalApprovals.delete(entry);
  });
  if (!signal) return result;
  return new Promise((resolve, reject) => {
    const cancel = () => resolve(cancelled);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    void result.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

function automaticOrHuman(host: HostCore, entry: SessionEntry, req: GuiApprovalRequest, signal?: AbortSignal, isCurrent?: () => boolean): Promise<GuiApprovalDecision> {
  if (usesAutomaticPermissions(host, entry)) {
    const decision = automaticApprovalDecision(req.nativeChoices);
    if (!decision.approved) log(host, entry, 'warn', decision.reason ?? 'The Harness denied the request.');
    return Promise.resolve(decision);
  }
  if (req.nativeChoices?.length === 0) return Promise.resolve(automaticApprovalDecision(req.nativeChoices));
  return requestHumanApproval(host, entry, req, signal, isCurrent);
}

function requestHumanApproval(host: HostCore, entry: SessionEntry, req: GuiApprovalRequest, signal?: AbortSignal, isCurrent?: () => boolean): Promise<GuiApprovalDecision> {
  return new Promise<GuiApprovalDecision>((resolve) => {
    // 会话关闭后仍可能有迟到请求：直接拒绝
    if (entry.closed || signal?.aborted) {
      resolve({ approved: false, reason: t('会话已关闭') });
      return;
    }
    const approvalId = randomUUID();
    const deadlineAt = humanResponseDeadline(req.timeoutMs);
    const finish = (decision: GuiApprovalDecision): void => {
      stopTimer();
      signal?.removeEventListener('abort', cancel);
      resolve(decision);
    };
    const cancel = (): void => {
      resolveApprovalInternal(host, entry, approvalId, signal?.reason === HUMAN_RESPONSE_TIMEOUT_MESSAGE
        ? timedOutApproval : { approved: false, reason: t('审批请求已取消') }, true);
    };
    const stopTimer = scheduleHumanResponseDeadline(deadlineAt, () => resolveApprovalInternal(host, entry, approvalId, timedOutApproval));
    if (entry.activeApproval) {
      resolveApprovalInternal(host, entry, entry.activeApproval.approvalId, {
        approved: false, reason: t('新的审批请求已到达，旧请求已自动拒绝')
      }, true);
    }
    const message = interactionMessage(entry);
    entry.activeApproval = { approvalId, requestedAt: Date.now(), toolCallId: req.toolCallId, message, deadlineAt, resolve: finish, nativeChoices: req.nativeChoices, isCurrent };
    if (message.approval) rememberInteraction(message, { kind: 'approval', card: message.approval });
    message.approval = { ...approvalView(req, approvalId, deadlineAt), anchorPartIndex: message.parts.length };
    applySignal(host, entry, 'blocked', 'gui-approval');
    persistEntry(host, entry, [message]);
    syncEntry(host, entry);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

function interactionMessage(entry: SessionEntry): GuiChatMessage {
  if (entry.assistant) return entry.assistant;
  const message: GuiChatMessage = { id: randomUUID(), role: 'assistant', parts: [], ts: Date.now() };
  entry.messages.push(message);
  return message;
}

async function authorizeWorkerOperation(host: HostCore, entry: SessionEntry, req: GuiApprovalRequest, human: (reason: string) => Promise<GuiApprovalDecision>): Promise<GuiApprovalDecision> {
  if (entry.closed || entry.abortRequested) return { approved: false, reason: 'Session closed or cancelled' };
  // The gateway evaluated the real action already. Its prompt is an actual
  // human decision, not the native transport's preliminary permission hop.
  if (req.requireHumanApproval) return human(req.reason ?? 'Tool permission requires approval');
  const ids = entry.toolset?.hostTools.map(tool => tool.id) ?? [];
  const canonical = ids.find(id => id === req.toolName || id.replace(/\./g, '_') === req.toolName) ?? req.toolName;
  const input = req.input && typeof req.input === 'object' && !Array.isArray(req.input) ? req.input as Record<string, unknown> : {};
  const policy = decideToolCallPermission({ mode: entry.mode, planExecuting: entry.planExecuting,
    engineToolName: canonical, input, cwd: entry.turnWorkspaceContext?.cwd ?? entry.cwd, workspaceContext: entry.turnWorkspaceContext,
    hostToolIds: ids, hostClassOf: name => entry.toolset?.hostClassOf(name) ?? 'dynamic', allowedPrompts: entry.planAllowedPrompts });
  if (policy.decision === 'deny') return { approved: false, reason: policy.ruleReason ?? 'Operation is outside the session permission scope' };
  if (policy.decision === 'auto') return { approved: true };
  // Explicit engine/user/directory prompts retain their original human path.
  return human(policy.ruleReason ?? req.reason ?? 'Tool permission requires approval');
}

/** 用户提问（ask_user_question）：挂卡等渲染层作答（respondUserQuestion） */
export function handleUserQuestionRequest(
  host: HostCore,
  entry: SessionEntry,
  req: GuiUserQuestionRequest,
  signal?: AbortSignal
): Promise<GuiUserQuestionOutcome> {
  const authority = req.approval ? entry.deliveryAuthority : undefined;
  if (authority && !authority.isCurrent()) return Promise.resolve({ kind: 'aborted' });
  signal = approvalSignal(authority, signal);
  const pending = new Promise<GuiUserQuestionOutcome>((resolve) => {
    if (entry.closed || entry.abortRequested || signal?.aborted) {
      resolve({ kind: 'aborted' });
      return;
    }
    const questionId = randomUUID();
    const deadlineAt = humanResponseDeadline(req.timeoutMs);
    const finish = (outcome: GuiUserQuestionOutcome): void => {
      stopTimer();
      signal?.removeEventListener('abort', cancel);
      resolve(outcome);
    };
    const cancel = (): void => {
      resolveUserQuestionInternal(host, entry, questionId, { kind: signal?.reason === HUMAN_RESPONSE_TIMEOUT_MESSAGE ? 'timedOut' : 'aborted' });
    };
    const stopTimer = scheduleHumanResponseDeadline(deadlineAt, () => resolveUserQuestionInternal(host, entry, questionId, { kind: 'timedOut' }));
    if (entry.activeUserQuestion) {
      resolveUserQuestionInternal(host, entry, entry.activeUserQuestion.questionId, { kind: 'aborted' });
    }
    const message = interactionMessage(entry);
    entry.activeUserQuestion = { questionId, requestedAt: Date.now(), message, deadlineAt, resolve: finish };
    if (message.userQuestion) rememberInteraction(message, { kind: 'question', card: message.userQuestion });
    message.userQuestion = {
      questionId, questions: req.questions, status: 'pending', deadlineAt, anchorPartIndex: message.parts.length,
      ...(req.approval ? { approval: true } : {}), ...(req.localOnly ? { localOnly: true } : {})
    };
    applySignal(host, entry, 'blocked', 'gui-user-question');
    persistEntry(host, entry, [message]);
    syncEntry(host, entry);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
  return authority ? pending.then(outcome => authority.isCurrent() ? outcome : { kind: 'aborted' }) : pending;
}

/** 渲染层作答/取消（IPC agentSession:respondUserQuestion）；返回是否命中挂起卡 */
export function respondUserQuestion(
  host: HostCore,
  sessionId: string,
  questionId: string,
  action: 'answer' | 'abort',
  answers?: Array<{ id: string; selected: string[]; custom?: string }>,
  local = false
): boolean {
  const entry = host.entries.get(sessionId);
  const pending = entry?.activeUserQuestion;
  if (!entry || entry.closed || entry.abortRequested || pending?.questionId !== questionId) return false;
  if (pending.message?.userQuestion?.localOnly && !local) return false;
  if (Date.now() >= (pending.deadlineAt ?? Infinity)) {
    resolveUserQuestionInternal(host, entry, questionId, { kind: 'timedOut' });
    return false;
  }
  if (action === 'abort') {
    return resolveUserQuestionInternal(host, entry, questionId, { kind: 'aborted' });
  }
  return resolveUserQuestionInternal(host, entry, questionId, {
    kind: 'answered',
    answers: (answers ?? []).map((a) => ({
      id: String(a.id),
      selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
      ...(typeof a.custom === 'string' ? { custom: a.custom } : {})
    }))
  });
}

export function resolveUserQuestionInternal(
  host: HostCore,
  entry: SessionEntry,
  questionId: string,
  outcome: GuiUserQuestionOutcome
): boolean {
  const uq = entry.activeUserQuestion;
  if (!uq || uq.questionId !== questionId) return false;
  entry.activeUserQuestion = null;
  if (Date.now() >= (uq.deadlineAt ?? Infinity)) outcome = { kind: 'timedOut' };
  const message = uq.message ?? entry.assistant;
  if (message?.userQuestion?.questionId === questionId) {
    message.userQuestion =
      outcome.kind === 'answered'
        ? { ...message.userQuestion, status: 'answered', answers: outcome.answers }
        : { ...message.userQuestion, status: outcome.kind };
  }
  uq.resolve(outcome);
  restoreActivity(host, entry, 'gui-question-resolved');
  persistEntry(host, entry, [message]);
  syncEntry(host, entry);
  return true;
}
