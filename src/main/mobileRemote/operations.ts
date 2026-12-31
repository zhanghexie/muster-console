import { createHash } from 'node:crypto';
import type {
  MobileApproval, MobileComposer, MobileConversation, MobileError, MobileMessage, MobileMessagePart, MobilePayload, MobilePhase,
  MobileQuestion, MobileQuestionAnswer, MobileQuestionItem, MobileRequest, MobileResponseResult, MobileTarget, MobileTurnState
} from '../../../packages/mobile-protocol';
import { attachmentDisplay } from '../../shared/attachmentDisplay';
import { isGlobalBoardSession } from '../../shared/boardStatus';
import { schedulerBoardItem, visibleSchedulerActivity } from '../../shared/schedulerBoard';
import { nextBoardItem, type BoardQueue, type BoardSummary } from '../../shared/boardNext';
import { schedulerReplyLine } from '../../shared/boardReplyPreview';
import { tailSummary } from '../../shared/chatTail';
import { omitGuiHostContextPrefix } from '../../shared/guiHostContext';
import { guiMessageText, type GuiApprovalView, type GuiChatMessage, type GuiUserQuestionView } from '../../shared/guiWorker';
import { t } from '../../shared/i18n';
import { isApprovalPending, messageInteractions, remoteSchedulerMessage } from '../../shared/humanInteraction';
import { clipObservationText } from '../../shared/sessionObservation';
import type { ChatImageAttachment, ChatMessage, ChatUserQuestionItem, ChatUserQuestionView, SessionMeta, WorkspaceInfo } from '../../shared/types';
import type { AgentSessionHost } from '../agentSession/host';
import type { Orchestrator } from '../agent/orchestrator';
import { prepareGuiInput } from '../attachments/guiInput';
import type { AppContext } from '../context';
import { plainTextFromPtyBuffer } from '../detect/stripAnsi';
import { sendSessionMail } from '../messages/assignment';
import { messagingTurnIdentity } from '../messaging/sessionAuthority';
import type { MobileSchedulerGrant } from './schedulerGrants';
import { collectEnvSecrets, redactSecrets } from '../redactSecrets';
import { matchesMobileInput, mobileAttachmentData, mobileAttachmentLimits, prepareMobileSchedulerInput, validMobileAttachmentInput } from './composerFiles';
import { applyMobileModel, readMobileModels } from './models';
import { mobilePreviewText, workerRecentActivity } from './recentActivity';
import { richTranscriptParts } from './transcript';
import { MobileTranscriptMedia, type MobileImageScope } from './transcriptMedia';
import type { MobileReceivedAttachment } from './uploads';
import { mobileWorkspaceAvatar, mobileWorkspaceIcon } from './workspaceAvatars';

const PAGE_SIZE = 24;
const MESSAGE_LIMIT = 12_000;
const THREAD_PAYLOAD_BUDGET = 512 * 1024;
const QUESTION_PAYLOAD_BUDGET = 80 * 1024;
const SEND_LIMIT = 16_000;
const TERMINAL_LIMIT = 6_000;
const RECEIPT_LIMIT = 1_024;

type Question = ChatUserQuestionView | GuiUserQuestionView;
type Mutation = Extract<MobileRequest, { type: 'send' | 'setModel' | 'approve' | 'answer' }>;
type ReceiptEntry = { fingerprint: string; result: Promise<MobileResponseResult>; settled: boolean };

function success(data: MobilePayload): MobileResponseResult { return { ok: true, data }; }
function failure(code: MobileError['code'], message: string): MobileResponseResult { return { ok: false, error: { code, message } }; }
function receipt(queued = false): MobileResponseResult { return success({ type: 'receipt', ...(queued ? { queued: true } : {}) }); }
function unavailable() { return failure('not_found', t('会话不存在')); }
function staleInteraction() { return failure('not_found', 'This request has already been handled or is unavailable.'); }
function attachmentFailure(message: unknown): MobileResponseResult {
  const detail = (message as Error | undefined)?.message || t('无法处理附件，请重新发送');
  return failure('bad_request', clip(redactSecrets(detail, collectEnvSecrets(process.env)), 500));
}

function discardUnsent(discard: (() => void) | undefined, result: MobileResponseResult): MobileResponseResult {
  if (!result.ok && result.error.code !== 'failed') {
    try { discard?.(); }
    catch (error) { console.warn('[mobile-remote] unable to discard unsubmitted attachments:', (error as Error).name); }
  }
  return result;
}

function clip(text: string, limit: number, fromEnd = false): string {
  if (text.length <= limit) return text;
  return fromEnd ? `…${text.slice(-limit).replace(/^[\uDC00-\uDFFF]/u, '')}`
    : `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '')}…`;
}

/** Compatibility field for old clients. Bare declarations and archiving never become a success. */
function mobilePhase(board: BoardSummary): MobilePhase {
  if (board.group === 'needsYou') return 'needs_you';
  if (board.group === 'attention') return 'error';
  if (board.group === 'working') return 'working';
  return board.state === 'accepted' || board.state === 'merged' ? 'done' : 'idle';
}

function workerConversation(row: SessionMeta, workspace: WorkspaceInfo | undefined, now: number): MobileConversation {
  const icon = mobileWorkspaceIcon(workspace?.avatar);
  const activity = row.mobileActivity;
  const board = nextBoardItem(row, now);
  if (board.group === 'needsYou' && board.state !== 'question' && board.state !== 'approval') board.desktopOnly = true;
  const preview = row.boardRequests?.some(request => request.desktopOnly)
    ? undefined : activity === undefined ? row.boardReplyPreview : activity?.preview;
  return {
    target: { kind: 'worker', id: row.id },
    workspaceId: row.workspaceId ?? '',
    workspaceName: clip(workspace?.name ?? (row.workspaceId ? t('已关闭工作区') : t('未归属')), 180),
    title: clip(row.name, 240),
    phase: mobilePhase(board), board,
    updatedAt: activity?.updatedAt ?? row.liveStatus?.ts ?? row.lastUsedAt ?? row.createdAt,
    ...(activity !== undefined ? { hasMessages: activity !== null } : {}),
    ...(preview ? { preview: clip(preview, 280) } : {}),
    ...(icon ? { icon } : {}),
    ...(row.archived ? { archived: true } : {})
  };
}

function schedulerConversation(ctx: AppContext, workspace: WorkspaceInfo, tail: readonly ChatMessage[],
  queue: BoardQueue | undefined, now: number): MobileConversation {
  const orchestrator = ctx.orchestrator;
  const state = ctx.schedulerStatus.get(workspace.id);
  const wait = orchestrator?.getHumanWait(workspace.id);
  const busy = orchestrator?.isBusy(workspace.id);
  const last = lastMatch(tail, visibleSchedulerActivity);
  const updatedAt = Math.max(last?.createdAt ?? 0, last?.finishedAt ?? 0, wait?.since ?? 0);
  const board = schedulerBoardItem({ last, wait: wait ?? null, status: state, busy, now });
  const latest = last?.role === 'user' ? attachmentDisplay(last.content) : undefined;
  const fallback = latest ? latest.text || latest.attachments.map(file => file.name).join(' · ') : last?.content;
  // Keep the text, status and timestamp on the same message. A fresh question
  // or image-only reply must never be paired with a previous success.
  const pending = wait && last?.userQuestion?.questionId === wait.questionId ? last.userQuestion : undefined;
  const question = pending && projectQuestion(pending);
  if (pending && (!question || question.localOnly)) board.desktopOnly = true;
  const preview = board.desktopOnly ? undefined
    : question?.status === 'pending' ? tailSummary(mobilePreviewText(question.text))
    : last && (schedulerReplyLine([last], mobilePreviewText) ||
      (fallback ? tailSummary(mobilePreviewText(fallback)) : last.images?.length ? t('图片') : undefined));
  const icon = mobileWorkspaceIcon(workspace.avatar);
  return {
    target: { kind: 'agent', id: workspace.id },
    workspaceId: workspace.id,
    workspaceName: clip(workspace.name, 180),
    title: clip(workspace.name, 240),
    phase: mobilePhase(board), board, updatedAt,
    ...(queue ? { boardQueue: queue } : {}),
    hasMessages: !!last,
    ...(preview ? { preview } : {}),
    ...(icon ? { icon } : {})
  };
}

function projectQuestionItem(item: ChatUserQuestionItem): MobileQuestionItem {
  return {
    id: item.id,
    text: clip(item.question, 2_000),
    ...(item.detail ? { detail: clip(item.detail, 3_000) } : {}),
    ...(item.header ? { header: clip(item.header, 240) } : {}),
    ...(item.options?.length ? { options: item.options.map(option => ({
      label: option.label, value: option.label,
      ...(option.description ? { description: clip(option.description, 1_000) } : {})
    })) } : {}),
    ...(item.multiSelect ? { multiSelect: true } : {}),
    ...(item.intent?.kind ? { intent: { kind: clip(item.intent.kind, 240), ...(item.intent.approve ? { approve: clip(item.intent.approve, 2_048) } : {}) } } : {}),
    ...(item.textInput ? { textInput: {
      allowEmpty: true,
      ...(item.textInput.defaultValue !== undefined ? { defaultValue: clip(item.textInput.defaultValue, 4_096) } : {}),
      ...(item.textInput.placeholder ? { placeholder: clip(item.textInput.placeholder, 240) } : {}),
      ...(item.textInput.multiline ? { multiline: true } : {})
    } } : {})
  };
}

function projectQuestion(question: Question): MobileQuestion | undefined {
  // Keep all submitted choices exact. A question too large for the mobile
  // protocol must be handled on the desktop instead of dropping choices.
  if (!question.questionId.trim() || question.questionId.length > 256 || question.questions.length > 16 || question.questions.some(item =>
    !item.id.trim() || item.id.length > 256 || (item.options?.length ?? 0) > 32 ||
    item.options?.some(option => !option.label.trim() || option.label.length > 2_048))) return undefined;
  const items = question.questions.map(projectQuestionItem);
  const first = items[0];
  const result: MobileQuestion = {
    id: question.questionId,
    text: first?.text ?? t('等你回答'),
    ...(items.length === 1 && first?.options ? { options: first.options } : {}),
    items,
    status: question.status,
    ...(question.deadlineAt !== undefined ? { deadlineAt: question.deadlineAt } : {}),
    ...(question.approval ? { approval: true } : {}),
    ...(question.localOnly || (question.approval && question.questions.some(item => (item.detail?.length ?? 0) > 3_000))
      ? { localOnly: true } : {}),
    answered: question.status !== 'pending',
    ...(question.status === 'pending' ? { canAbort: true } : {}),
    ...('abortReason' in question && question.abortReason ? { abortReason: question.abortReason } : {}),
    ...(question.answers?.length ? { answers: question.answers.slice(0, 16).map(answer => ({
      id: clip(answer.id, 256), selected: answer.selected.slice(0, 32).map(option => clip(option, 2_048)),
      ...(typeof answer.custom === 'string' ? { custom: clip(answer.custom, 4_096) } : {})
    })) } : {})
  };
  return JSON.stringify(result).length <= QUESTION_PAYLOAD_BUDGET ? result : undefined;
}

function approvalDetails(approval: GuiApprovalView) {
  const formattedInput = Object.keys(approval.input).length ? JSON.stringify(approval.input, null, 2) : '';
  const detail = [approval.reason, formattedInput].filter(Boolean).join('\n');
  const redacted = redactSecrets(detail, collectEnvSecrets(process.env));
  return { detail: clip(redacted, MESSAGE_LIMIT), complete: redacted === detail && redacted.length <= MESSAGE_LIMIT };
}

function onceChoice(approval: GuiApprovalView, approved: boolean): string | undefined {
  return approval.nativeChoices?.find(choice => choice.scope === 'once' && choice.kind === (approved ? 'allow_once' : 'reject_once'))?.id;
}

function projectApproval(approval: GuiApprovalView, pending: boolean): MobileApproval {
  const { detail, complete } = approvalDetails(approval);
  return {
    id: approval.approvalId,
    title: clip(approval.toolName, 240),
    ...(detail ? { detail } : {}),
    state: pending ? 'pending' : approval.status && approval.status !== 'pending' ? approval.status : 'resolved',
    ...(approval.deadlineAt !== undefined ? { deadlineAt: approval.deadlineAt } : {}),
    ...(approval.chosenNativeId ? { decision: clip(approval.nativeChoices?.find(choice => choice.id === approval.chosenNativeId)?.name ?? '', 512) } :
      approval.decisionReason ? { decision: clip(redactSecrets(approval.decisionReason), 512) } : {}),
    canApprove: pending && complete && (!approval.nativeChoices || !!onceChoice(approval, true)),
    canDeny: pending && (!approval.nativeChoices || !!onceChoice(approval, false))
  };
}

function finishText(text: string, message: { error?: string; aborted?: boolean; images?: readonly unknown[] }, attached = false): string {
  const body = text || (!attached && message.images?.length ? t('图片') : '');
  if (message.error) return clip([body, redactSecrets(message.error, collectEnvSecrets(process.env))].filter(Boolean).join('\n\n'), MESSAGE_LIMIT);
  if (message.aborted && !body) return t('已停止');
  return clip(body, MESSAGE_LIMIT);
}

function desktopQuestionText(text: string): string {
  return [text, t('完整问题可在桌面工作台查看。')].filter(Boolean).join('\n\n');
}

function mobileInteractionAnchors(message: GuiChatMessage | ChatMessage, pendingApproval = false) {
  return messageInteractions(message).map(item => {
    const partIndex = item.card.anchorPartIndex;
    if (item.kind === 'approval') return { partIndex, part: { kind: 'approval',
      approval: projectApproval(item.card, pendingApproval && isApprovalPending(item.card)) } satisfies MobileMessagePart };
    const question = projectQuestion(item.card);
    return { partIndex, part: question ? { kind: 'question', question } satisfies MobileMessagePart :
      { kind: 'notice', tone: 'info', text: t('完整问题可在桌面工作台查看。') } satisfies MobileMessagePart };
  });
}

function schedulerMessage(source: ChatMessage, media = new MobileTranscriptMedia()): MobileMessage | undefined {
  const message = remoteSchedulerMessage(source);
  const parts = message.parts?.filter(part => part.kind === 'text');
  const body = parts?.length ? parts.map(part => part.text).join('') : message.content;
  const display = message.role === 'user' ? attachmentDisplay(body) : { text: body, attachments: [] };
  const attachments = display.attachments.map(file => file.name);
  media.attached(message.images, display.attachments);
  const text = finishText(media.markdown(display.text), message, attachments.length > 0);
  const question = message.userQuestion && projectQuestion(message.userQuestion);
  const anchors = mobileInteractionAnchors(message);
  const tools = message.toolCalls ?? message.archivedTools?.map(toolCall => ({ ...toolCall, arguments: '' })) ?? [];
  const structured = richTranscriptParts({ ...message, fallbackText: display.text || message.archiveSummary || '', anchors,
    parts: message.role === 'user' ? undefined : message.parts?.length ? message.parts : [
      ...(message.thinking ? [{ kind: 'thinking' as const, text: message.thinking }] : []),
      ...tools.map(toolCall => ({ kind: 'tool' as const, toolCall })),
      ...(display.text || message.archiveSummary ? [{ kind: 'text' as const, text: display.text || message.archiveSummary || '' }] : [])
    ] }, media);
  const images = media.references();
  if (!text && !structured.length && !images.length && !attachments.length) return undefined;
  return {
    id: message.id, role: message.host ? 'system' : message.role,
    text: message.userQuestion && !question ? desktopQuestionText(text) : text, createdAt: message.createdAt,
    ...(question ? { question } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(structured.length ? { parts: structured } : {}),
    ...(images.length ? { images } : {})
  };
}

function workerMessage(message: GuiChatMessage, pendingApproval: boolean, generatedImages: boolean,
  media = new MobileTranscriptMedia()): MobileMessage | undefined {
  if (message.host && !message.approval && !message.userQuestion) return undefined;
  const body = guiMessageText(message);
  const visible = message.workerTask && message.role === 'user' ? omitGuiHostContextPrefix(body) : body;
  const display = message.role === 'user' ? attachmentDisplay(visible) : { text: visible, attachments: [] };
  const attachments = display.attachments.map(file => file.name);
  media.attached(message.images, display.attachments);
  const text = finishText(media.markdown(display.text), message, attachments.length > 0);
  const question = message.userQuestion && projectQuestion(message.userQuestion);
  const approval = message.approval && projectApproval(message.approval, pendingApproval);
  const anchors = mobileInteractionAnchors(message, pendingApproval);
  const structured = richTranscriptParts({ ...message, fallbackText: display.text, anchors, generatedImages,
    parts: message.role === 'user' ? undefined : message.parts }, media);
  const images = media.references();
  if (!text && !structured.length && !images.length && !attachments.length) return undefined;
  return {
    id: message.id, role: message.host ? 'system' : message.role,
    text: message.userQuestion && !question ? desktopQuestionText(text) : text, createdAt: message.ts,
    ...(approval ? { approval } : {}),
    ...(question ? { question } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(structured.length ? { parts: structured } : {}),
    ...(images.length ? { images } : {})
  };
}

function mobileHistoryPage<T>(page: { messages: readonly T[]; before: number }, project: (row: T) => MobileMessage | undefined) {
  const messages: MobileMessage[] = [];
  let size = 2;
  let index = page.messages.length - 1;
  for (; index >= 0; index--) {
    const message = project(page.messages[index]!);
    if (!message) continue;
    const nextSize = JSON.stringify(message).length + 1;
    if (messages.length && size + nextSize > THREAD_PAYLOAD_BUDGET) break;
    size += nextSize;
    messages.push(message);
  }
  // Cursor indexes the original history, including rows hidden in this projection.
  const olderThan = page.before + index + 1;
  return { messages: messages.reverse(), ...(olderThan > 0 ? { olderThan } : {}) };
}

function normalizeAnswers(request: Extract<Mutation, { type: 'answer' }>, question: Question): MobileQuestionAnswer[] | undefined {
  const items: readonly ChatUserQuestionItem[] = question.questions;
  const first = items[0];
  const simple: MobileQuestionAnswer[] | undefined = typeof request.answer === 'string' && items.length === 1 && first
    ? [{ id: first.id, ...(first.options?.some(option => option.label === request.answer)
      ? { selected: [request.answer] } : { selected: [], custom: request.answer }) }]
    : undefined;
  const answer = request.answers ?? simple;
  if (!answer || !items.length || items.length > 16 || answer.length !== items.length || new Set(answer.map(row => row.id)).size !== items.length) return undefined;
  const valid = answer.every(row => {
    const item = items.find(candidate => candidate.id === row.id);
    if (!item || !Array.isArray(row.selected) || row.selected.length > (item.multiSelect ? 32 : 1) ||
        new Set(row.selected).size !== row.selected.length || !row.selected.every(value =>
          typeof value === 'string' && value.length <= 2_048 && item.options?.some(option => option.label === value)) ||
        (row.custom !== undefined && (typeof row.custom !== 'string' || row.custom.length > 4_096))) return false;
    if (item.textInput) return row.selected.length === 0 && typeof row.custom === 'string';
    return !!row.selected.length || !!row.custom?.trim();
  });
  return valid ? answer : undefined;
}

function lastMatch<T>(values: readonly T[], accept: (value: T) => boolean): T | undefined {
  for (let index = values.length - 1; index >= 0; index--) {
    const value = values[index]!;
    if (accept(value)) return value;
  }
  return undefined;
}

function findInteraction<T extends { userQuestion?: Question }>(messages: readonly T[], questionId: string): Question | undefined {
  return lastMatch(messages, message => message.userQuestion?.questionId === questionId && message.userQuestion.status === 'pending')?.userQuestion;
}

function currentWorker(ctx: AppContext, id: string): SessionMeta | undefined {
  const row = ctx.sessions.get(id);
  if (!row || row.hidden || row.retainedWorktreeOnly || !isGlobalBoardSession(row) ||
      ctx.config.get().closedWorkspaces?.some(workspace => workspace.id === row.workspaceId)) return undefined;
  return row;
}

function openWorkspace(ctx: AppContext, id: string): WorkspaceInfo | undefined {
  if (ctx.config.get().closedWorkspaces?.some(workspace => workspace.id === id)) return undefined;
  return ctx.workspaces.list().find(workspace => workspace.id === id);
}

function liveMobileApproval(ctx: AppContext, worker: SessionMeta, message: GuiChatMessage): boolean {
  return !!(message.approval && ctx.agentSessions && !worker.archived && readPendingApproval(ctx.agentSessions, worker.id, message.approval.approvalId));
}

function messageKey(request: Mutation): string {
  return createHash('sha256').update(JSON.stringify(['mobile', request.id, request.target.kind, request.target.id])).digest('hex');
}

function readSnapshot(ctx: AppContext): MobileResponseResult {
  const workspaces = ctx.workspaces.list();
  const workspaceMap = new Map(workspaces.map(workspace => [workspace.id, workspace]));
  const now = Date.now();
  const queues = new Map(ctx.sessions.boardQueues?.().map(q => [q.workspaceId, q]));
  const agents = workspaces.map(workspace => schedulerConversation(ctx, workspace,
    ctx.orchestrator?.getHistoryRange(workspace.id, undefined, 12).messages ?? [], queues.get(workspace.id), now));
  const conversations = ctx.sessions.list().filter(isGlobalBoardSession)
    .map(row => {
      const conversation = workerConversation(row, workspaceMap.get(row.workspaceId ?? ''), now);
      const notice = row.meta?.workerCompletionNotice;
      if (notice === 'enabled' || notice === 'silent') conversation.excludeFromRecents = true;
      return conversation;
    });
  return success({ type: 'snapshot', agents, conversations });
}

async function readComposer(ctx: AppContext, target: MobileTarget, signal?: AbortSignal): Promise<MobileComposer> {
  const attachments = mobileAttachmentLimits(ctx);
  try {
    const picker = await readMobileModels(ctx, target, signal ?? new AbortController().signal);
    return { models: picker?.models ?? [], modelId: picker?.modelId, attachments };
  } catch {
    // An unavailable external model catalog should not hide an accessible
    // conversation or change the model selected on the host.
    return { models: [], attachments };
  }
}

function schedulerTurnState(scheduler: Orchestrator, workspaceId: string): MobileTurnState {
  if (scheduler.getHumanWait(workspaceId)) return 'waiting';
  if (scheduler.backgroundTurn(workspaceId)) return 'background';
  return scheduler.currentAssistantMessageId(workspaceId) ? 'processing' : 'idle';
}

function guiTurnState(gui: AgentSessionHost, sessionId: string): MobileTurnState {
  if (gui.getActiveTurnStartedAt(sessionId) === undefined) return 'idle';
  const entry = gui.entries.get(sessionId);
  if (entry?.activeUserQuestion || entry?.activeApproval ||
      [...gui.subagentApprovals.values()].some(approval => approval.sessionId === sessionId)) return 'waiting';
  return 'processing';
}

async function readThread(ctx: AppContext, target: MobileTarget, before?: number, signal?: AbortSignal): Promise<MobileResponseResult> {
  const workspaces = ctx.workspaces.list();
  if (target.kind === 'agent') {
    const workspace = workspaces.find(row => row.id === target.id);
    if (!workspace) return unavailable();
    const scheduler = ctx.orchestrator;
    if (!scheduler) return failure('busy', 'Scheduler is starting. Try again shortly.');
    const composer = before === undefined ? await readComposer(ctx, target, signal) : undefined;
    if (composer && (ctx.orchestrator !== scheduler || !openWorkspace(ctx, workspace.id))) return unavailable();
    const page = scheduler.getHistoryRange(workspace.id, before, PAGE_SIZE);
    const tail = before !== undefined ? scheduler.getHistoryRange(workspace.id, undefined, 12).messages : page.messages;
    return success({ type: 'thread', ...schedulerConversation(ctx, workspace, tail,
      ctx.sessions.boardQueues?.().find(q => q.workspaceId === workspace.id), Date.now()), canSend: true,
      ...mobileHistoryPage(page, schedulerMessage),
      ...(composer ? { composer, turnState: schedulerTurnState(scheduler, workspace.id),
        queuedCount: scheduler.queuedConversationCount(workspace.id) } : {}) });
  }
  const worker = currentWorker(ctx, target.id);
  if (!worker) return unavailable();
  const workspace = workspaces.find(workspace => workspace.id === worker.workspaceId);
  if (ctx.sessions.isChatRuntime(worker.runtime)) {
    const gui = ctx.agentSessions;
    if (!gui) return failure('busy', t('GUI 会话宿主未就绪'));
    const composer = !worker.archived && workspace && before === undefined ? await readComposer(ctx, target, signal) : undefined;
    const row = composer ? currentWorker(ctx, target.id) : worker;
    if (!row || row.workspaceId !== worker.workspaceId || row.runtime !== worker.runtime || ctx.agentSessions !== gui) return unavailable();
    const canSend = !row.archived && !!workspace;
    const page = gui.getHistoryRange(row.id, before, PAGE_SIZE);
    if (!page) return failure('busy', t('GUI 会话宿主未就绪'));
    // A cold tail read can backfill boardReply on the stored session. Its
    // pre-read projection still describes the previous state until fetched again.
    let current = before === undefined && !gui.entries.has(row.id) ? currentWorker(ctx, row.id) : row;
    if (!current) return unavailable();
    if (before === undefined && current.mobileActivity === undefined) {
      // Backfill a legacy row only while the authorized thread already has its
      // newest page loaded. A nonterminal window of hidden rows proves no absence.
      const activity = workerRecentActivity(page.messages, row.runtime);
      if (activity || !page.hasEarlier) {
        ctx.sessions.setBoardReplyPreview?.(row.id, current.boardReplyPreview ?? '', activity);
        current = { ...current, mobileActivity: activity };
      }
    }
    return success({ type: 'thread', ...workerConversation(current, workspace, Date.now()), canSend,
      ...mobileHistoryPage(page, message => workerMessage(message, liveMobileApproval(ctx, row, message), row.runtime === 'codex-gui')),
      ...(canSend && composer ? { composer, turnState: guiTurnState(gui, row.id) } : {}) });
  }
  const raw = worker.archived ? ctx.sessions.archivedTerminalHistory(worker.id)
    : plainTextFromPtyBuffer(ctx.pty.getBufferTail(worker.id, TERMINAL_LIMIT) ?? '').text;
  const text = clipObservationText(redactSecrets(raw.trim(), collectEnvSecrets(process.env)), TERMINAL_LIMIT, true).text;
  const header = workerConversation(worker, workspace, Date.now());
  const records = ctx.shellApi?.questions.list(worker.id) ?? [];
  const interactions = records.flatMap(record => {
    const question = projectQuestion(record.userQuestion);
    return question ? [{ id: question.id, role: 'assistant' as const, text: '', question, createdAt: record.createdAt }] : [];
  });
  return success({ type: 'thread', ...header, canSend: !worker.archived && !!workspace,
    messages: [...(text ? [{ id: `terminal:${worker.id}`, role: 'system' as const, text, createdAt: header.updatedAt }] : []), ...interactions] });
}

async function readMobileImage(ctx: AppContext, request: Extract<MobileRequest, { type: 'image' }>, signal?: AbortSignal): Promise<MobileResponseResult> {
  const { target, messageId, imageId, offset = 0, revision } = request;
  const media = new MobileTranscriptMedia();
  let scope: MobileImageScope;
  if (target.kind === 'agent') {
    const workspace = openWorkspace(ctx, target.id);
    if (!workspace || !ctx.orchestrator) return unavailable();
    const message = ctx.orchestrator.getHistoryRange(workspace.id, undefined, 1, messageId).messages.find(row => row.id === messageId);
    if (!message || !schedulerMessage(message, media)) return unavailable();
    scope = { owner: `scheduler:${workspace.id}`, cwd: workspace.path,
      roots: [workspace.path, ...(workspace.roots ?? []).map(root => root.path)].filter(Boolean) };
  } else {
    const worker = currentWorker(ctx, target.id);
    if (!worker || !ctx.sessions.isChatRuntime(worker.runtime)) return unavailable();
    const message = ctx.agentSessions?.getHistoryRange(worker.id, undefined, 1, messageId)?.messages.find(row => row.id === messageId);
    if (!message || !workerMessage(message, liveMobileApproval(ctx, worker, message), worker.runtime === 'codex-gui', media)) return unavailable();
    const workspace = worker.workspaceId ? openWorkspace(ctx, worker.workspaceId) : undefined;
    const cwd = worker.cwd ?? worker.sourceRoot?.cwd ?? workspace?.path;
    const roots = [worker.sourceRoot?.path, workspace?.path, cwd].filter((item): item is string => !!item);
    scope = { owner: `gui:${worker.id}`, cwd, roots };
  }
  const image = await media.read(imageId, scope, offset, revision, signal);
  return image ? success(image) : failure('not_found', t('图片不存在或无法读取'));
}

async function sendScheduler(ctx: AppContext, scheduler: Orchestrator, workspaceId: string, key: string, text: string,
  files: readonly MobileReceivedAttachment[], grant: MobileSchedulerGrant, signal?: AbortSignal): Promise<MobileResponseResult> {
  const { userMessageId, assistantMessageId } = messagingTurnIdentity(key);
  const originalBranch = scheduler.ensureBucket(workspaceId).schedulerSession;
  const originalSession = scheduler.getCurrentSessionFile(workspaceId);
  // A reconnect can retract an unadmitted request. Once admitted, the host owns
  // the turn, so a screen lock does not cancel it or change its permissions.
  const isCurrent = () => !signal?.aborted && !grant.signal.aborted && ctx.orchestrator === scheduler &&
    scheduler.buckets.get(workspaceId)?.schedulerSession === originalBranch &&
    ctx.workspaces.list().some(workspace => workspace.id === workspaceId) && scheduler.getCurrentSessionFile(workspaceId) === originalSession;
  const prior = scheduler.getHistoryRange(workspaceId, undefined, 1, userMessageId).messages.find(row => row.id === userMessageId);
  if (prior) {
    const matches = await matchesMobileInput(prior.content, text, files, `scheduler:${workspaceId}`);
    if (!isCurrent()) return unavailable();
    return matches ? receipt(prior.queued === true) : failure('bad_request', 'Request ID was already used.');
  }
  let discard: (() => void) | undefined;
  let images: ChatImageAttachment[] | undefined;
  let modelCurrent = () => true;
  const retryModel = () => failure('bad_request', t('附件处理期间模型配置已变化，请重新发送'));
  if (files.length) {
    try {
      const prepared = await prepareMobileSchedulerInput(ctx, scheduler, workspaceId, text, files, cleanup => { discard = cleanup; });
      ({ text, images, modelCurrent } = prepared);
      if (!isCurrent()) return discardUnsent(discard, unavailable());
      if (!modelCurrent()) return discardUnsent(discard, retryModel());
      const guard = scheduler.checkSendImages(workspaceId, images);
      if (!guard.ok) return discardUnsent(discard, failure('bad_request', guard.error));
    } catch (error) { return discardUnsent(discard, attachmentFailure(error)); }
  }
  const result = await new Promise<MobileResponseResult>(resolve => {
    const rejected = (error?: unknown) => resolve(!isCurrent() ? unavailable() : !modelCurrent() ? retryModel()
      : failure('busy', error instanceof Error ? error.message : t('发送未受理，请稍后重试')));
    void scheduler.send(text, workspaceId, images, {
      messageId: userMessageId, beforeStart: () => isCurrent() && modelCurrent(),
      onAccepted: queued => resolve(receipt(queued)), onSkipped: rejected,
      workbenchRemote: { source: 'mobile', assistantId: assistantMessageId, ...grant, settle() {} }
    }).then(rejected, () => resolve(failure('failed', 'The host could not confirm submission. Check the conversation before resending.')));
  });
  return discardUnsent(discard, result);
}

async function sendGui(ctx: AppContext, gui: AgentSessionHost, row: SessionMeta, workspaceId: string, key: string, text: string,
  files: readonly MobileReceivedAttachment[], signal?: AbortSignal): Promise<MobileResponseResult> {
  const { userMessageId } = messagingTurnIdentity(key);
  const previousMessage = () => gui.getHistoryRange(row.id, undefined, 1, userMessageId)?.messages.find(message => message.id === userMessageId);
  const prior = previousMessage();
  const currentTarget = () => {
    const latest = currentWorker(ctx, row.id);
    return !signal?.aborted && ctx.agentSessions === gui && latest && !latest.archived && latest.workspaceId === workspaceId &&
      latest.runtime === row.runtime && ctx.workspaces.list().some(workspace => workspace.id === workspaceId) ? latest : undefined;
  };
  let discard: (() => void) | undefined;
  let images: ChatImageAttachment[] | undefined;
  let current = row;
  if (prior) {
    const previous = guiMessageText(prior);
    if (!await matchesMobileInput(previous, text, files, `gui:${row.id}`)) return failure('bad_request', 'Request ID was already used.');
    const latest = currentTarget();
    const stillPresent = previousMessage();
    if (!latest || !stillPresent || guiMessageText(stillPresent) !== previous) return unavailable();
    current = latest;
    text = previous;
  } else if (files.length) {
    if (gui.isBusy(row.id)) return failure('busy', 'This session is busy. Try again when it is idle.');
    try {
      const prepared = await prepareGuiInput(ctx, row, text, mobileAttachmentData(files), {
        maxTextChars: 36_000, registerDiscard: cleanup => { discard = cleanup; }
      });
      ({ text, images } = prepared);
      const latest = currentTarget();
      if (!latest) return discardUnsent(discard, unavailable());
      current = latest;
    } catch (error) { return discardUnsent(discard, attachmentFailure(error)); }
  }
  try { gui.open(current); }
  catch (error) { return discardUnsent(discard, attachmentFailure(error)); }
  const submitted = gui.sendWorkbenchRemoteInput(row.id, { workspaceId, requestId: key, text, ...(images?.length ? { images } : {}) });
  if (submitted.status === 'accepted') return receipt();
  if (submitted.status === 'retryable') return discardUnsent(discard, failure('busy', 'This session is busy. Try again when it is idle.'));
  return discardUnsent(discard, failure(submitted.status === 'unknown' ? 'failed' : 'denied',
    'The host could not confirm submission. Check the conversation before resending.'));
}

function readPendingApproval(gui: AgentSessionHost, id: string, approvalId: string): GuiApprovalView | undefined {
  const entry = gui.entries.get(id);
  if (!entry) return undefined;
  const belongs = entry.activeApproval?.approvalId === approvalId || gui.subagentApprovals.get(approvalId)?.sessionId === id;
  return belongs ? lastMatch(entry.messages, message => message.approval?.approvalId === approvalId)?.approval : undefined;
}

async function mutate(ctx: AppContext, request: Mutation, signal: AbortSignal | undefined,
  files: readonly MobileReceivedAttachment[], grant?: MobileSchedulerGrant): Promise<MobileResponseResult> {
  if (signal?.aborted) return failure('denied', 'The connection was closed.');
  const target = request.target;
  const scheduler = ctx.orchestrator;
  const gui = ctx.agentSessions;
  const worker = target.kind === 'worker' ? currentWorker(ctx, target.id) : undefined;
  const workspaceId = target.kind === 'agent' ? target.id : worker?.workspaceId;
  if (!workspaceId || !ctx.workspaces.list().some(workspace => workspace.id === workspaceId) || worker?.archived) return unavailable();
  const isGui = !!worker && ctx.sessions.isChatRuntime(worker.runtime);
  if (request.type === 'setModel') {
    if (target.kind === 'worker' && !isGui) return failure('denied', t('此会话不支持从手机切换模型'));
    const result = await applyMobileModel(ctx, target, request.modelId, signal ?? new AbortController().signal);
    if (!result) return failure('busy', 'The session host is temporarily unavailable.');
    return result.ok ? receipt() : failure('denied', clip(redactSecrets(result.error, collectEnvSecrets(process.env)), 500));
  }
  if (request.type === 'send') {
    const text = request.text.trim();
    if ((!text && !files.length) || text.length > SEND_LIMIT || text.includes('\0')) {
      return failure('bad_request', t('请输入消息或添加附件，正文最多 16,000 个字符。'));
    }
    if ((request.attachmentIds?.length || files.length) && !validMobileAttachmentInput(ctx, request.attachmentIds ?? [], files)) {
      return failure('bad_request', t('附件缺失或超过本机接收上限，请重新添加后发送。'));
    }
    const key = messageKey(request);
    if (target.kind === 'agent') {
      if (!grant || grant.signal.aborted) return failure('denied', t('手机配对授权已失效，请重新配对。'));
      return scheduler ? sendScheduler(ctx, scheduler, workspaceId, key, text, files, grant, signal)
        : failure('busy', 'Scheduler is starting. Try again shortly.');
    }
    if (!worker) return unavailable();
    if (isGui) {
      if (!gui) return failure('busy', t('GUI 会话宿主未就绪'));
      const result = await sendGui(ctx, gui, worker, workspaceId, key, text, files, signal);
      if (result.ok) ctx.sessions.autoNameFromInstruction(worker.id, text);
      return result;
    }
    if (files.length) return failure('denied', t('此终端会话仅接收文本消息，请在桌面端添加附件。'));
    await sendSessionMail(ctx, { sessionId: worker.id, text, from: 'human', idempotencyKey: `mobile-${key}` });
    return receipt(true);
  }
  if (request.type === 'approve') {
    if (!isGui || !gui) return staleInteraction();
    const approval = readPendingApproval(gui, target.id, request.approvalId);
    if (!approval) return staleInteraction();
    const choice = onceChoice(approval, request.approved);
    if ((approval.nativeChoices && !choice) || (request.approved && !approvalDetails(approval).complete)) {
      return failure('denied', 'Review this request on the host to see the full input or additional permission options.');
    }
    return gui.respondApproval(target.id, request.approvalId, request.approved, undefined, choice) ? receipt() : staleInteraction();
  }
  const question = target.kind === 'agent' && scheduler?.getHumanWait(workspaceId)?.questionId === request.questionId
    ? findInteraction(scheduler.buckets.get(workspaceId)?.display ?? [], request.questionId)
    : target.kind === 'agent' ? undefined : isGui ? findInteraction(gui?.entries.get(target.id)?.messages ?? [], request.questionId)
      : findInteraction(ctx.shellApi?.questions.list(target.id) ?? [], request.questionId);
  if (!question) return staleInteraction();
  if (projectQuestion(question)?.localOnly) {
    return failure('denied', 'Review this request on the host.');
  }
  const action = request.abort === true ? 'abort' : 'answer';
  const answers = action === 'answer' ? normalizeAnswers(request, question) : undefined;
  if (action === 'answer' && !answers) return failure('bad_request', 'Answer each question using its available options.');
  const accepted = target.kind === 'agent' ? scheduler?.respondUserQuestion(workspaceId, request.questionId, action, answers)
    : isGui ? gui?.respondUserQuestion(target.id, request.questionId, action, answers)
      : ctx.shellApi?.questions.respond(target.id, request.questionId, action, answers);
  return accepted ? receipt() : staleInteraction();
}

/** An allowlisted remote surface. Caller identity and request validation belong to the authenticated transport. */
export function createMobileOperations(ctx: AppContext) {
  const receipts = new Map<string, ReceiptEntry>();

  async function dispatch(request: MobileRequest, signal?: AbortSignal, files: readonly MobileReceivedAttachment[] = [],
    grant?: MobileSchedulerGrant): Promise<MobileResponseResult> {
    if (signal?.aborted) return failure('denied', 'The connection was closed.');
    try {
      if (request.type === 'snapshot') return readSnapshot(ctx);
      if (request.type === 'thread') {
        const result = await readThread(ctx, request.target, request.before, signal);
        if (!result.ok || result.data.type !== 'thread' || request.before !== undefined) return result;
        // Hash the visible projection, including the cursor and composer. A
        // message can change while streaming without acquiring a new ID.
        const revision = createHash('sha256').update(JSON.stringify(result.data)).digest('hex');
        const { queuedCount, ...thread } = result.data;
        return request.revision === revision ? success({ type: 'threadUnchanged', revision })
          : success({ ...thread, revision, ...(queuedCount === undefined ? {} : { queuedCount }) });
      }
      if (request.type === 'image') return await readMobileImage(ctx, request, signal);
      if (request.type === 'workspaceAvatar') {
        const workspace = openWorkspace(ctx, request.target.id);
        return workspace ? await mobileWorkspaceAvatar(workspace.avatar, request) : unavailable();
      }
      const allowed = request.type === 'send' || request.type === 'setModel' || request.type === 'approve' || request.type === 'answer';
      if (!allowed) return failure('bad_request', 'Unsupported mobile request.');
      // The transport prefixes the request ID with the authenticated device ID.
      // Keep only digests and receipts here, never mobile message text.
      const hash = createHash('sha256').update(JSON.stringify(request));
      for (const file of files) hash.update(JSON.stringify([file.id, file.name, file.mimeType, file.bytes.length])).update(file.bytes);
      const fingerprint = hash.digest('hex');
      const existing = receipts.get(request.id);
      if (existing) return existing.fingerprint === fingerprint ? existing.result : failure('bad_request', 'Request ID was already used.');
      if (receipts.size >= RECEIPT_LIMIT) {
        const removable = [...receipts].find(([, entry]) => entry.settled);
        if (!removable) return failure('busy', 'Too many pending requests. Try again shortly.');
        receipts.delete(removable[0]);
      }
      const result = Promise.resolve().then(() => mutate(ctx, request, signal, files, grant)).catch(error =>
        failure('failed', clip(redactSecrets((error as Error)?.message || 'The host could not confirm this operation.', collectEnvSecrets(process.env)), 500)));
      const entry: ReceiptEntry = { fingerprint, result, settled: false };
      receipts.set(request.id, entry);
      void result.then(value => {
        entry.settled = true;
        // A rejected-before-admission request is safe to retry after state changes.
        if (!value.ok && value.error.code !== 'failed') receipts.delete(request.id);
      });
      return result;
    } catch (error) {
      return failure('failed', clip(redactSecrets((error as Error)?.message || 'The host could not read the conversation.', collectEnvSecrets(process.env)), 500));
    }
  }

  return { dispatch };
}
