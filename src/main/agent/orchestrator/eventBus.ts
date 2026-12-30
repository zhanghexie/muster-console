import { applySchedulerDisplayEdit, type SchedulerDisplayEdit } from '../../runtimeKernel/schedulerSession';
/**
 * 调度事件泵：主进程内订阅（onEvent）与渲染层推送（webContents.send）同源同序。
 * （自 orchestrator.ts 拆分；监听器表由门面持有，经 OrchestratorHost 触达。）
 */
import type { OrchestratorHost } from './internal';
import type { AgentHistoryEvent, ChatMessage } from '../../../shared/types';
import { hasSchedulerForegroundMessage, isSchedulerBackgroundMessage, projectSchedulerForegroundMessage, schedulerConversationMessage, schedulerForegroundHistoryPage } from '../../../shared/schedulerForeground';
import { getPressureLevel, subscribePressure, type PressureLevel } from '../../stability/backpressure';

// Card updates may ride ordinary tool progress on their private owner. Publish a
// card once per visible change; the bucket owns the lifetime of the original row.
const publishedBackgroundCards = new WeakMap<ChatMessage, string>();
const liveSequences = new WeakMap<OrchestratorHost, Map<string, number>>();

const TOKEN_COALESCE_NORMAL_MS = 16;
const TOKEN_COALESCE_ELEVATED_MS = 40;
/** critical 暂停期间单工作区最多缓存的 token 字符数；超出即标记 overflow，恢复时以快照追平 */
const MAX_CRITICAL_TOKEN_BUFFER_CHARS = 256 * 1024;

interface PendingTokenEntry {
  payload: Record<string, unknown> & { workspaceId: string; messageId: string; token: string; partIndex?: number };
  timer: ReturnType<typeof setTimeout> | null;
  overflowed?: boolean;
}

interface HostTokenCoalescer {
  pendingByWorkspace: Map<string, PendingTokenEntry>;
  lastSentAt: Map<string, number>;
}

const tokenCoalescers = new WeakMap<OrchestratorHost, HostTokenCoalescer>();
const activeHosts = new Set<WeakRef<OrchestratorHost>>();
let pressureSubscribed = false;

function tokenCoalesceWindowMs(level: PressureLevel = getPressureLevel()): number {
  if (level === 'elevated') return TOKEN_COALESCE_ELEVATED_MS;
  return TOKEN_COALESCE_NORMAL_MS;
}

function ensurePressureHook(): void {
  if (pressureSubscribed) return;
  pressureSubscribed = true;
  subscribePressure((level) => {
    for (const ref of [...activeHosts]) {
      const host = ref.deref();
      if (!host) {
        activeHosts.delete(ref);
        continue;
      }
      if (level === 'critical') {
        // 进入 critical：立刻撤掉所有待触发的 token 定时器，真正暂停流式 token 推送
        const c = tokenCoalescers.get(host);
        if (c) {
          for (const entry of c.pendingByWorkspace.values()) {
            if (entry.timer) {
              clearTimeout(entry.timer);
              entry.timer = null;
            }
          }
        }
        continue;
      }
      // 离开 critical（回到 elevated/normal）：立即排空因压力暂停的 token 缓冲或发送追平快照
      flushPendingTokens(host);
    }
  });
}

function coalescerFor(o: OrchestratorHost): HostTokenCoalescer {
  let c = tokenCoalescers.get(o);
  if (!c) {
    c = { pendingByWorkspace: new Map(), lastSentAt: new Map() };
    tokenCoalescers.set(o, c);
    ensurePressureHook();
    activeHosts.add(new WeakRef(o));
  }
  return c;
}

function sendSequencedToRenderer(o: OrchestratorHost, channel: string, rendererPayload: unknown): void {
  const sequencedChannels = channel === 'agent:message' || channel === 'agent:token' ||
    channel === 'agent:done' ||
    channel === 'agent:history';
  const eventSeq = sequencedChannels ? sequenceFor(o, rendererPayload) : undefined;
  const outgoing = eventSeq === undefined || !rendererPayload || typeof rendererPayload !== 'object'
    ? rendererPayload
    : { ...(rendererPayload as Record<string, unknown>), eventSeq };
  o.ctx.getWindow()?.webContents.send(channel, outgoing);
}

/**
 * 强制同步排空调度流式 token 缓冲（用于非 token 事件前保序、历史快照读取对齐 eventSeq、压力解除或关闭清理）。
 * @param skipOverflowSnapshot 若调用方紧接着会发送/返回完整消息或历史快照，则无需额外再推一次追平快照。
 */
export function flushPendingTokens(
  o: OrchestratorHost,
  workspaceId?: string,
  skipOverflowSnapshot = false
): void {
  const c = tokenCoalescers.get(o);
  if (!c || c.pendingByWorkspace.size === 0) return;
  if (workspaceId !== undefined) {
    const entry = c.pendingByWorkspace.get(workspaceId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    c.pendingByWorkspace.delete(workspaceId);
    c.lastSentAt.set(workspaceId, Date.now());
    if (entry.overflowed) {
      if (!skipOverflowSnapshot) {
        const bucket = o.buckets?.get(workspaceId);
        if (bucket) {
          sendSequencedToRenderer(o, 'agent:history', {
            workspaceId,
            ...schedulerForegroundHistoryPage(bucket.display)
          });
        }
      }
      return;
    }
    sendSequencedToRenderer(o, 'agent:token', entry.payload);
    return;
  }
  for (const wsId of [...c.pendingByWorkspace.keys()]) {
    flushPendingTokens(o, wsId, skipOverflowSnapshot);
  }
}

function sequenceFor(o: OrchestratorHost, payload: unknown): number | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const workspaceId = (payload as { workspaceId?: unknown }).workspaceId;
  if (typeof workspaceId !== 'string' || !workspaceId) return undefined;
  let byWorkspace = liveSequences.get(o);
  if (!byWorkspace) {
    byWorkspace = new Map();
    liveSequences.set(o, byWorkspace);
  }
  const next = (byWorkspace.get(workspaceId) ?? 0) + 1;
  byWorkspace.set(workspaceId, next);
  return next;
}

export function liveSequenceFor(o: OrchestratorHost, workspaceId: string): number | undefined {
  return liveSequences.get(o)?.get(workspaceId);
}

/**
 * Keep history publications bounded. Structural edits publish a tail page after
 * durable acceptance; subscribers use the supplied range metadata to fetch
 * older history rather than retaining a full broadcast copy.
 */
export function compactHistoryForRenderer(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const record = payload as {
    messages?: unknown;
    before?: unknown;
    total?: unknown;
    hasEarlier?: unknown;
  };
  if (!Array.isArray(record.messages)) return payload;
  if (
    Number.isSafeInteger(record.before) &&
    Number.isSafeInteger(record.total) &&
    typeof record.hasEarlier === 'boolean'
  ) return payload;
  return { ...(payload as Record<string, unknown>), ...schedulerForegroundHistoryPage(record.messages) };
}

/** 事件泵（orchestrator/* 模块经 OrchestratorHost.emit 推送；勿在模块外直接调用） */
export function emit(o: OrchestratorHost, channel: string, payload: unknown): void {
  // Durable event acceptance precedes publication. A failed append must not
  // report a successful message to subscribers or the renderer.
  if ((channel === 'agent:message' || channel === 'agent:token' || channel === 'agent:done') &&
      payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const bucket = typeof record.workspaceId === 'string' ? o.buckets?.get(record.workspaceId) : undefined;
    const session = bucket?.schedulerSession;
    if (session) {
      const insertionIndex = channel === 'agent:message' && typeof record.id === 'string' && !session.hasMessage(record.id)
        ? (bucket.display.at(-1)?.id === record.id ? bucket.display.length - 1 : bucket.display.findIndex(message => message.id === record.id))
        : undefined;
      session.recordDisplayEvent(channel, record,
        insertionIndex !== undefined && insertionIndex >= 0 ? insertionIndex : undefined);
    }
  }
  publish(o, channel, payload);
}

/** Accept a structural command before changing the live read model. */
export function commitDisplayEdit(o: OrchestratorHost, workspaceId: string, edit: SchedulerDisplayEdit, committed?: () => void): void {
  const bucket = o.ensureBucket(workspaceId);
  const removedIds = edit.removeIds?.length ? new Set(edit.removeIds) : undefined;
  const moved = new Set(edit.moveToTail);
  let visibleIndex = 0, firstRemovedIndex = -1;
  const visibleRemoved: string[] = [];
  let visibleMove = false;
  if (removedIds || moved.size) {
    for (const [i, row] of bucket.display.entries()) {
      if (!hasSchedulerForegroundMessage(row, bucket.display[i - 1])) continue;
      if (removedIds?.has(row.id)) {
        if (firstRemovedIndex < 0) firstRemovedIndex = visibleIndex;
        visibleRemoved.push(row.id);
      }
      if (moved.has(row.id)) visibleMove = true;
      visibleIndex++;
    }
  }
  bucket.schedulerSession?.recordEdit(edit);
  bucket.display = applySchedulerDisplayEdit(bucket.display, edit);
  if (bucket.streamingAssistant) bucket.streamingAssistant = bucket.display.find(message => message.id === bucket.streamingAssistant!.id);
  committed?.();
  if (visibleRemoved.length || visibleMove || edit.upsert?.some(item => hasSchedulerForegroundMessage(item.message))) {
    publishCurrentHistory(o, workspaceId, visibleRemoved.length ? { ids: visibleRemoved, from: firstRemovedIndex } : undefined);
  }
}

export function publishCurrentHistory(o: OrchestratorHost, workspaceId: string, removed?: AgentHistoryEvent['removed']): void {
  const bucket = o.ensureBucket(workspaceId);
  o.emit('agent:history', {
    workspaceId, ...schedulerForegroundHistoryPage(bucket.display),
    ...(removed ? { removed } : {})
  });
}

/** Only explicit reset or native-session import may replace the full projection. */
export function replaceDisplay(o: OrchestratorHost, workspaceId: string, reason: 'reset' | 'native-import'): void {
  const bucket = o.ensureBucket(workspaceId);
  if (reason === 'reset' && bucket.display.length) throw new Error('Reset must have an empty transcript');
  bucket.schedulerSession?.persist({ display: bucket.display, api: bucket.api, piSessionFile: bucket.piSessionFile });
  publishCurrentHistory(o, workspaceId);
}

/** Browsing is a read, never a durable history replacement. */
export function publishHistoryRange(o: OrchestratorHost, workspaceId: string, page: import('../../../shared/chatSurface').ChatHistoryPage): void {
  publish(o, 'agent:history', { ...page, workspaceId });
}

function publish(o: OrchestratorHost, channel: string, payload: unknown): void {
  for (const cb of o.eventListeners) {
    try {
      cb(channel, payload);
    } catch (e) {
      console.error('[orchestrator] event listener failed', e);
    }
  }
  if (channel === 'agent:thinking' || channel === 'agent:tool') return;
  let rendererPayload = payload;
  if (channel === 'agent:history') rendererPayload = compactHistoryForRenderer(payload);
  if (payload && typeof payload === 'object') {
    const record = payload as { workspaceId?: string; messageId?: string; message?: ChatMessage };
    if (channel === 'agent:message') {
      const message = payload as ChatMessage;
      if (isSchedulerBackgroundMessage(message)) {
        const card = projectSchedulerForegroundMessage(message);
        if (!card) return;
        const bucket = record.workspaceId ? o.buckets?.get(record.workspaceId) : undefined;
        const owner = bucket?.streamingAssistant?.id === message.id ? bucket.streamingAssistant
          : bucket?.display.find(item => item.id === message.id);
        if (owner && bucket && record.workspaceId) {
          const signature = JSON.stringify(card);
          const previous = publishedBackgroundCards.get(owner);
          if (previous === signature) return;
          publishedBackgroundCards.set(owner, signature);
          // A queued human message may already follow this previously invisible
          // owner. Inserting the card at its durable index keeps page cursors valid.
          const index = bucket.display.indexOf(owner);
          if (!previous && index >= 0 && bucket.display.slice(index + 1).some(item => hasSchedulerForegroundMessage(item))) {
            publishCurrentHistory(o, record.workspaceId);
            return;
          }
        }
        rendererPayload = { ...card, workspaceId: record.workspaceId };
      } else rendererPayload = schedulerConversationMessage(message);
    } else if (channel === 'agent:done' && record.message) {
      // The engine's terminal event still wakes internal mailbox/resume subscribers.
      if (isSchedulerBackgroundMessage(record.message)) return;
      rendererPayload = { ...record, message: schedulerConversationMessage(record.message) };
    } else if (record.messageId && channel === 'agent:token') {
      const bucket = record.workspaceId ? o.buckets?.get(record.workspaceId) : undefined;
      const owner = bucket?.streamingAssistant?.id === record.messageId ? bucket.streamingAssistant
        : bucket?.display.find(message => message.id === record.messageId);
      if (owner && isSchedulerBackgroundMessage(owner)) return;
    }
  }
  const workspaceId =
    rendererPayload && typeof rendererPayload === 'object' && typeof (rendererPayload as { workspaceId?: unknown }).workspaceId === 'string'
      ? (rendererPayload as { workspaceId: string }).workspaceId
      : undefined;

  if (
    channel === 'agent:token' &&
    workspaceId &&
    rendererPayload &&
    typeof rendererPayload === 'object' &&
    typeof (rendererPayload as { messageId?: unknown }).messageId === 'string' &&
    typeof (rendererPayload as { token?: unknown }).token === 'string'
  ) {
    const tokenPayload = rendererPayload as Record<string, unknown> & {
      workspaceId: string;
      messageId: string;
      token: string;
      partIndex?: number;
    };
    const c = coalescerFor(o);
    const pressure = getPressureLevel();
    const existing = c.pendingByWorkspace.get(workspaceId);
    if (existing) {
      if (
        existing.payload.messageId === tokenPayload.messageId &&
        existing.payload.partIndex === tokenPayload.partIndex
      ) {
        if (!existing.overflowed) {
          if (existing.payload.token.length + tokenPayload.token.length > MAX_CRITICAL_TOKEN_BUFFER_CHARS) {
            existing.overflowed = true;
            existing.payload.token = '';
          } else {
            existing.payload.token += tokenPayload.token;
          }
        }
        return;
      }
      if (pressure === 'critical') {
        // critical 暂停期间换段或换消息：标脏为 overflow，待压力恢复后以权威历史快照一次追平
        if (existing.timer) clearTimeout(existing.timer);
        existing.timer = null;
        existing.overflowed = true;
        existing.payload = { ...tokenPayload, token: '' };
        return;
      }
      // 切换消息或文本段前先同步冲刷旧缓冲，严格维持时序与 eventSeq 连续
      flushPendingTokens(o, workspaceId);
    }
    if (pressure === 'critical') {
      // critical 期间真正暂停流式 token 推送（不设定时发射），保留有界缓冲待压力回落或非 token 事件保序追平
      const overflowed = tokenPayload.token.length > MAX_CRITICAL_TOKEN_BUFFER_CHARS;
      c.pendingByWorkspace.set(workspaceId, {
        payload: overflowed ? { ...tokenPayload, token: '' } : { ...tokenPayload },
        timer: null,
        overflowed
      });
      return;
    }
    const windowMs = tokenCoalesceWindowMs(pressure);
    const now = Date.now();
    const last = c.lastSentAt.get(workspaceId) ?? 0;
    // Leading-edge：首拍或距上次发送已超过窗口时立刻直发（零首字延迟）
    if (now - last >= windowMs) {
      c.lastSentAt.set(workspaceId, now);
      sendSequencedToRenderer(o, channel, tokenPayload);
      return;
    }
    const delay = Math.max(1, windowMs - (now - last));
    const entry: PendingTokenEntry = {
      payload: { ...tokenPayload },
      timer: null
    };
    entry.timer = setTimeout(() => {
      flushPendingTokens(o, workspaceId);
    }, delay);
    entry.timer.unref?.();
    c.pendingByWorkspace.set(workspaceId, entry);
    return;
  }

  // 非 token 事件下发前必须先排空该工作区待发 token，保证 agent:message / agent:done / agent:history 严格排在末尾 token 之后
  if (workspaceId) {
    const carriesFullState = channel === 'agent:history' || channel === 'agent:done' || channel === 'agent:message';
    flushPendingTokens(o, workspaceId, carriesFullState);
  }
  sendSequencedToRenderer(o, channel, rendererPayload);
}

/**
 * 主进程内订阅 agent 事件（与渲染层推送同源同序）。
 * 主进程常驻服务用；回调抛错不影响渲染层推送。
 */
export function onEvent(
  o: OrchestratorHost,
  cb: (channel: string, payload: unknown) => void
): () => void {
  o.eventListeners.add(cb);
  return () => {
    o.eventListeners.delete(cb);
  };
}
