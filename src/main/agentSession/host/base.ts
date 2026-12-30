/**
 * AgentSessionHost 横切底层：推送、日志、转写同步/落盘、看板活动信号、
 * 注入队列胶囊联动与用量元数据落盘节流。被其余 host/* 模块共用。
 */
import type { GuiChatMessage, GuiMessageMetaPatch, GuiMessagePart, GuiWorkerPush } from '../../../shared/guiWorker';
import { countInjectQueued } from '../../../shared/injectQueue';
import type { GuiDriverConnectInput, GuiRuntimeDriver, GuiRuntimeProbeResult } from '../types';
import type { HostCore, SessionEntry } from './internal';
import { t } from '../../../shared/i18n';
import { advanceGuiLiveSequence, advanceGuiMessagesVersion, guiMessagesVersion } from './messagesVersion';
import { guiReplyLine, settledBoardReply } from '../../../shared/boardReplyPreview';
import { workerRecentActivity } from '../../mobileRemote/recentActivity';
import { SessionEventWriteBackpressure } from '../../runtimeKernel/sessionEventWriteError';
import { SessionEventFlushBackpressure } from '../../runtimeKernel/sessionEventLog';
import { getPressureLevel, subscribePressure, type PressureLevel } from '../../stability/backpressure';

const GUI_SYNC_TAIL_SIZE = 120;
/** 主进程 delta / tool-delta 短窗口合批间隔（ms）：正常 / 主线程受压 / 渲染进程卡死 */
export const GUI_DELTA_BATCH_MS = 16;
export const GUI_DELTA_BATCH_ELEVATED_MS = 40;
export const GUI_DELTA_BATCH_CRITICAL_MS = 120;
/** 单次合批 delta 的最大累积字符数：极端巨流时提前冲刷，避免单帧 IPC 过大 */
const MAX_BATCHED_DELTA_CHARS = 64 * 1024;

type MessageChanges = readonly (GuiChatMessage | null | undefined)[] | 'replace';
type BatchableDeltaPayload =
  | Extract<GuiWorkerPush, { kind: 'delta' }>
  | Extract<GuiWorkerPush, { kind: 'tool-delta' }>;

interface DeltaBatchState {
  host: HostCore;
  entry: SessionEntry;
  cooldownTimer: ReturnType<typeof setTimeout> | null;
  pending: BatchableDeltaPayload | null;
  pendingKey: string | null;
}

const deltaBatches = new WeakMap<SessionEntry, DeltaBatchState>();
const activeDeltaBatches = new Set<DeltaBatchState>();
let offDeltaPressure: (() => void) | undefined;

export function guiDeltaBatchIntervalMs(level: PressureLevel = getPressureLevel()): number {
  if (level === 'critical') return GUI_DELTA_BATCH_CRITICAL_MS;
  if (level === 'elevated') return GUI_DELTA_BATCH_ELEVATED_MS;
  return GUI_DELTA_BATCH_MS;
}

function deltaBatchKey(payload: BatchableDeltaPayload): string {
  return payload.kind === 'delta'
    ? `d:${payload.messageId}:${payload.partIndex}:${payload.deltaKind}`
    : `t:${payload.messageId}:${payload.partIndex}:${payload.toolId}`;
}

function ensureDeltaPressureSubscription(): void {
  if (offDeltaPressure) return;
  offDeltaPressure = subscribePressure(level => handleDeltaPressureChange(level));
}

function unsubscribeDeltaPressureIfIdle(): void {
  if (activeDeltaBatches.size > 0) return;
  const off = offDeltaPressure;
  offDeltaPressure = undefined;
  off?.();
}

function disposeDeltaBatchState(state: DeltaBatchState): void {
  if (state.cooldownTimer) {
    clearTimeout(state.cooldownTimer);
    state.cooldownTimer = null;
  }
  state.pending = null;
  state.pendingKey = null;
  activeDeltaBatches.delete(state);
  if (deltaBatches.get(state.entry) === state) deltaBatches.delete(state.entry);
  unsubscribeDeltaPressureIfIdle();
}

function armDeltaBatchTimer(state: DeltaBatchState, delayMs = guiDeltaBatchIntervalMs()): void {
  if (state.cooldownTimer) clearTimeout(state.cooldownTimer);
  activeDeltaBatches.add(state);
  ensureDeltaPressureSubscription();
  const timer = setTimeout(() => {
    state.cooldownTimer = null;
    onDeltaBatchTimer(state);
  }, delayMs);
  timer.unref?.();
  state.cooldownTimer = timer;
}

function onDeltaBatchTimer(state: DeltaBatchState): void {
  const { host, entry } = state;
  if (entry.clearing || host.entries.get(entry.sessionId) !== entry) {
    disposeDeltaBatchState(state);
    return;
  }
  const pending = state.pending;
  if (!pending) {
    disposeDeltaBatchState(state);
    return;
  }
  state.pending = null;
  state.pendingKey = null;
  emitPushNow(host, entry, pending, true);
  if (!entry.closed && !entry.clearing && host.entries.get(entry.sessionId) === entry) {
    armDeltaBatchTimer(state);
  } else {
    disposeDeltaBatchState(state);
  }
}

function handleDeltaPressureChange(level: PressureLevel): void {
  if (activeDeltaBatches.size === 0) {
    unsubscribeDeltaPressureIfIdle();
    return;
  }
  if (level === 'normal') {
    for (const state of [...activeDeltaBatches]) {
      if (state.entry.clearing || state.host.entries.get(state.entry.sessionId) !== state.entry) {
        disposeDeltaBatchState(state);
        continue;
      }
      if (state.cooldownTimer) {
        clearTimeout(state.cooldownTimer);
        state.cooldownTimer = null;
      }
      if (state.pending) {
        const pending = state.pending;
        state.pending = null;
        state.pendingKey = null;
        emitPushNow(state.host, state.entry, pending, true);
        if (!state.entry.closed && !state.entry.clearing && state.host.entries.get(state.entry.sessionId) === state.entry) {
          armDeltaBatchTimer(state, GUI_DELTA_BATCH_MS);
        } else {
          disposeDeltaBatchState(state);
        }
      } else {
        disposeDeltaBatchState(state);
      }
    }
    return;
  }
  const delayMs = guiDeltaBatchIntervalMs(level);
  for (const state of [...activeDeltaBatches]) {
    if (state.cooldownTimer) armDeltaBatchTimer(state, delayMs);
  }
}

export interface EntryToolCapFlushHook {
  flush: (host: HostCore, entry: SessionEntry, materializeOnly: boolean) => void;
  clear: () => void;
}

const entryToolCapHooks = new WeakMap<SessionEntry, Set<EntryToolCapFlushHook>>();

export function registerEntryToolCapHook(entry: SessionEntry, hook: EntryToolCapFlushHook): void {
  let set = entryToolCapHooks.get(entry);
  if (!set) {
    set = new Set();
    entryToolCapHooks.set(entry, set);
  }
  set.add(hook);
}

export function unregisterEntryToolCapHook(entry: SessionEntry, hook: EntryToolCapFlushHook): void {
  const set = entryToolCapHooks.get(entry);
  if (!set) return;
  set.delete(hook);
  if (set.size === 0) entryToolCapHooks.delete(entry);
}

export function flushEntryToolCaps(host: HostCore, entry: SessionEntry, materializeOnly = false): void {
  const set = entryToolCapHooks.get(entry);
  if (!set || set.size === 0) return;
  for (const hook of [...set]) {
    hook.flush(host, entry, materializeOnly);
  }
}

export function clearEntryToolCaps(entry: SessionEntry): void {
  const set = entryToolCapHooks.get(entry);
  if (!set || set.size === 0) return;
  for (const hook of [...set]) {
    hook.clear();
  }
  entryToolCapHooks.delete(entry);
}

function clearPendingDeltaPush(entry: SessionEntry): void {
  clearEntryToolCaps(entry);
  const state = deltaBatches.get(entry);
  if (!state) return;
  disposeDeltaBatchState(state);
}

/**
 * 硬保序冲刷：在任何非 delta/tool-delta 事件、历史快照读取、会话结束/关闭前同步发射缓冲中的合并增量，
 * 保证渲染层收到的事件顺序与 liveSeq 严格单调连续且无残留定时器。
 */
export function flushPendingDeltaPush(host: HostCore, entry: SessionEntry): boolean {
  const state = deltaBatches.get(entry);
  if (!state) return false;
  const pending = state.pending;
  disposeDeltaBatchState(state);
  if (!pending || entry.clearing || entry.closed) return false;
  emitPushNow(host, entry, pending, true);
  return true;
}

function emitPushNow(
  host: HostCore,
  entry: SessionEntry | undefined,
  payload: GuiWorkerPush,
  isMessageEvent: boolean
): void {
  const enriched = entry
    ? (() => {
        // Any push can follow a mutation to the live entry (metadata pushes are
        // emitted alongside message edits and may be delivered with no window).
        // Advance the validator before broadcasting so a later cold read cannot
        // incorrectly reuse a pre-push messagesVersion.
        advanceGuiMessagesVersion(entry);
        if (!isMessageEvent) return payload;
        const liveSeq = advanceGuiLiveSequence(entry);
        return { ...payload, messagesVersion: guiMessagesVersion(entry), liveSeq };
      })()
    : payload;
  try {
    host.ctx.getWindow()?.webContents.send('agentSession:event', enriched);
  } catch {
    /* 窗口可能已销毁 */
  }
  // 辅助应用窗口（扩展独立窗口）里的 AI 侧栏共用同一会话流。
  try {
    host.ctx.sendToAuxiliaryRenderers('agentSession:event', enriched);
  } catch {
    /* 同上 */
  }
  for (const cb of host.pushSubs) {
    try {
      cb(enriched);
    } catch (e) {
      console.error('[agentSession] push subscriber failed', e);
    }
  }
}

function enqueueDeltaPush(host: HostCore, entry: SessionEntry, payload: BatchableDeltaPayload): void {
  const key = deltaBatchKey(payload);
  let state = deltaBatches.get(entry);
  if (!state) {
    // Leading edge：首条增量 0ms 延迟立即发出，同时开启短窗口合批冷却
    state = { host, entry, cooldownTimer: null, pending: null, pendingKey: null };
    deltaBatches.set(entry, state);
    armDeltaBatchTimer(state);
    emitPushNow(host, entry, payload, true);
    if (entry.closed || entry.clearing || host.entries.get(entry.sessionId) !== entry) {
      if (deltaBatches.get(entry) === state) disposeDeltaBatchState(state);
    }
    return;
  }
  if (state.pending && state.pendingKey !== key) {
    // 切换 messageId / partIndex / deltaKind / toolId 前必须先同步冲刷旧增量保序
    const prev = state.pending;
    state.pending = null;
    state.pendingKey = null;
    emitPushNow(host, entry, prev, true);
    if (deltaBatches.get(entry) !== state) {
      if (entry.closed || entry.clearing || host.entries.get(entry.sessionId) !== entry) {
        emitPushNow(host, entry, payload, true);
        return;
      }
      state = { host, entry, cooldownTimer: null, pending: null, pendingKey: null };
      deltaBatches.set(entry, state);
    }
  }
  // 即使新增量暂缓于短合批窗口，也立即推进 messagesVersion，防止并发冷读误复用旧快照
  advanceGuiMessagesVersion(entry);
  if (state.pending && state.pendingKey === key) {
    state.pending = { ...state.pending, delta: state.pending.delta + payload.delta };
  } else {
    state.pending = { ...payload };
    state.pendingKey = key;
  }
  if (state.pending.delta.length >= MAX_BATCHED_DELTA_CHARS) {
    const oversized = state.pending;
    state.pending = null;
    state.pendingKey = null;
    emitPushNow(host, entry, oversized, true);
    armDeltaBatchTimer(state);
    return;
  }
  if (!state.cooldownTimer) armDeltaBatchTimer(state);
}

export function getDriver(host: HostCore, runtimeId: string): GuiRuntimeDriver | undefined {
  return host.drivers.get(runtimeId);
}

/** chat runtime 可用性预检：交给 driver.probe（未实现按 unknown；异常不打断批量预检） */
export async function probeRuntime(
  host: HostCore,
  runtimeId: string,
  piModeId?: string,
  modelOverride?: GuiDriverConnectInput['modelOverride']
): Promise<GuiRuntimeProbeResult> {
  const driver = getDriver(host, runtimeId);
  if (!driver) {
    return {
      status: 'unknown',
      problems: [
        {
          code: 'error',
          message: t('GUI runtime「{{id}}」的 driver 未注册（应用初始化异常）', { id: runtimeId })
        }
      ]
    };
  }
  if (typeof driver.probe !== 'function') return { status: 'unknown', problems: [] };
  try {
    return await driver.probe({ ...(piModeId ? { piModeId } : {}), ...(modelOverride ? { modelOverride } : {}) });
  } catch (e) {
    return {
      status: 'unknown',
      problems: [
        { code: 'error', message: t('预检异常：{{message}}', { message: (e as Error).message }) }
      ]
    };
  }
}

export function push(
  host: HostCore,
  payload: GuiWorkerPush,
  toolPartForStore?: Extract<GuiMessagePart, { kind: 'tool' }>
): void {
  const isMessageEvent =
    payload.kind === 'sync' ||
    payload.kind === 'delta' ||
    payload.kind === 'part' ||
    payload.kind === 'tool-delta' ||
    payload.kind === 'message-meta';
  // Only message events advance the live cursor. Execution, usage and metadata
  // pushes must not create false gaps for a renderer that is recovering ranges.
  const entry = host.entries.get(payload.sessionId);
  if (
    entry &&
    !entry.closed &&
    !entry.clearing &&
    (payload.kind === 'delta' || payload.kind === 'tool-delta' || (payload.kind === 'part' && payload.part.kind === 'tool'))
  ) {
    // Accept the durable event before publishing the corresponding live event.
    const write = () => {
      if (payload.kind === 'delta') host.store.recordDelta(payload.sessionId, payload.messageId, payload.deltaKind, payload.delta);
      else if (payload.kind === 'tool-delta') {
        if (toolPartForStore) host.store.recordToolPart(payload.sessionId, payload.messageId, toolPartForStore, payload.delta);
      } else if (payload.part.kind === 'tool') {
        host.store.recordToolPart(payload.sessionId, payload.messageId, payload.part);
      }
    };
    try { write(); }
    catch (error) {
      if (!(error instanceof SessionEventFlushBackpressure)) throw error;
      const message = entry.messages?.find(item => item.id === payload.messageId);
      host.deferForEventWriteFlush(entry, error, { write, message });
      return;
    }
  }
  if (entry && (payload.kind === 'delta' || payload.kind === 'tool-delta')) {
    if (entry.closed || entry.clearing) {
      clearPendingDeltaPush(entry);
      emitPushNow(host, entry, payload, true);
      return;
    }
    enqueueDeltaPush(host, entry, payload);
    return;
  }
  if (entry) {
    flushPendingDeltaPush(host, entry);
  }
  emitPushNow(host, entry, payload, isMessageEvent);
}

export function log(host: HostCore, entry: SessionEntry, level: 'info' | 'warn' | 'error', msg: string): void {
  const tag = `[agentSession:${entry.runtimeId}]`;
  if (level === 'error') console.error(tag, msg);
  else if (level === 'warn') console.warn(tag, msg);
  else console.log(tag, msg);
}

/**
 * 原生输入排队条数变化同步到会话胶囊。
 * pending 不变则静默（用户手打排队不吵醒调度）。
 */
export function applyInjectQueueChange(
  host: HostCore,
  entry: SessionEntry
): void {
  const pending = countInjectQueued(entry.queue);
  const prev = host.ctx.sessions.get(entry.sessionId)?.queuedInjects ?? 0;
  if (pending === prev) return;
  host.ctx.sessions.setQueuedInjects?.(entry.sessionId, pending);

}

export function syncEntry(host: HostCore, entry: SessionEntry): void {
  if (entry.eventWriteFlush) return;
  flushEntryToolCaps(host, entry, true);
  const start = Math.max(0, entry.messages.length - GUI_SYNC_TAIL_SIZE);
  push(host, {
    kind: 'sync',
    sessionId: entry.sessionId,
    messages: entry.messages.slice(start),
    before: start,
    total: entry.messages.length,
    hasEarlier: start > 0
  });
}

/**
 * 单个 part 落定（工具卡新增/出结果）：只推那一个 part，不推全量 messages。
 *
 * 全量 sync 在工具密集回合里很贵——真机一条 assistant 消息可到 2.93MB（277 个
 * 工具卡、工具输出 2.29MB），每个工具的 start/result 各推一次 = 一个回合 554 次
 * 全量，实测渲染层固定开销 3.39ms/次（主进程另有同量克隆）。part 粒度把每次的
 * payload 压到一个工具卡。消息级变化（计划卡、审批、排队、错误）仍走全量 sync。
 */
export function syncPart(host: HostCore, entry: SessionEntry, msg: GuiChatMessage, partIndex: number): void {
  const part = msg.parts[partIndex];
  if (!part) {
    // 下标对不上时先记录完整目标消息，再发布尾部投影。
    persistEntry(host, entry, [msg]);
    syncEntry(host, entry);
    return;
  }
  push(host, {
    kind: 'part',
    sessionId: entry.sessionId,
    messageId: msg.id,
    partIndex,
    part
  });
}

/**
 * 运行中工具卡增量输出：IPC 只推本次追加片段（O(delta)），落盘继续复用
 * store.recordToolPart 的 tool-output-delta 通道。
 */
export function syncToolDelta(
  host: HostCore,
  entry: SessionEntry,
  msg: GuiChatMessage,
  partIndex: number,
  toolId: string,
  delta: string
): void {
  if (!delta) return;
  const part = msg.parts[partIndex];
  if (!part || part.kind !== 'tool' || part.tool.id !== toolId) {
    persistEntry(host, entry, [msg]);
    syncEntry(host, entry);
    return;
  }
  push(
    host,
    {
      kind: 'tool-delta',
      sessionId: entry.sessionId,
      messageId: msg.id,
      partIndex,
      toolId,
      delta
    },
    part
  );
}

/**
 * 单消息元数据局部补丁（turnChanges / engineInputRef）：替代 120 条尾部全量 sync，
 * 显著降低每回合审阅状态跃迁（preparing/collecting/finalizing/ready）时的 IPC 序列化压力。
 */
export function syncMessageMeta(
  host: HostCore,
  entry: SessionEntry,
  msg: GuiChatMessage,
  patch: GuiMessageMetaPatch
): void {
  if (entry.eventWriteFlush) return;
  push(host, {
    kind: 'message-meta',
    sessionId: entry.sessionId,
    messageId: msg.id,
    patch
  });
}

export function retainEventWrite(entry: SessionEntry, changes: MessageChanges): void {
  if (changes === 'replace') entry.deferredEventWrite = 'replace';
  else if (entry.deferredEventWrite !== 'replace') {
    entry.deferredEventWrite ??= new Set();
    for (const message of changes) if (message) entry.deferredEventWrite.add(message);
  }
}

function saveEntryChanges(host: HostCore, entry: SessionEntry, changes: MessageChanges): void {
  const messages = changes === 'replace' ? entry.messages : changes.filter((message): message is GuiChatMessage => !!message);
  host.store.save(entry.sessionId, messages, entry.lastUsage,
    changes === 'replace' ? entry.injections : undefined, changes === 'replace' ? entry.compactions : undefined, changes !== 'replace');
}

export function saveDeferredEventWrite(host: HostCore, entry: SessionEntry): boolean {
  const deferred = entry.deferredEventWrite;
  if (!deferred) return false;
  saveEntryChanges(host, entry, deferred === 'replace' ? deferred : [...deferred]);
  entry.deferredEventWrite = undefined;
  return true;
}

export function persistEntry(host: HostCore, entry: SessionEntry, changes: MessageChanges): void {
  // Clear owns a durable tombstone and deletes this file after draining prior
  // writes. Late events must not schedule a new history write behind it.
  if (entry.clearing) return;
  // A retired entry can still receive a late driver callback after close has
  // removed it from the host. Do not resurrect its event log or checkpoint.
  if (entry.closed && host.entries.get(entry.sessionId) !== entry) return;
  host.ctx?.sessions?.setBoardReplyPreview?.(entry.sessionId, guiReplyLine(entry.messages),
    workerRecentActivity(entry.messages, entry.runtimeId), settledBoardReply(entry.messages));
  // Also cover message edits persisted without a UI push (for example hidden lifecycle work).
  advanceGuiMessagesVersion(entry);
  if (entry.deferEventWrite) { retainEventWrite(entry, changes); return; }
  try {
    saveEntryChanges(host, entry, changes);
  } catch (error) {
    if (error instanceof SessionEventFlushBackpressure) {
      retainEventWrite(entry, changes);
      host.deferForEventWriteFlush(entry, error);
      return;
    }
    if (!(error instanceof SessionEventWriteBackpressure)) throw error;
    retainEventWrite(entry, changes);
    if (!host.ctx.sessions.get(entry.sessionId)?.eventWriteFault?.cleanup && entry.busy) throw error;
  }
}

export function applySignal(
  host: HostCore,
  entry: SessionEntry,
  kind: 'active' | 'idle' | 'blocked',
  event: string
): void {
  host.ctx.sessions.applyActivitySignal(entry.sessionId, kind, event);
}

/** 用量元数据节流落盘：正文/工具由事件日志直接受理，不再周期性复制整条 assistant。 */
export function scheduleStreamingPersist(host: HostCore, entry: SessionEntry): void {
  if (host.streamPersistTimers.has(entry.sessionId)) return;
  const timer = setTimeout(() => {
    host.streamPersistTimers.delete(entry.sessionId);
    if (host.entries.get(entry.sessionId) === entry && !entry.closed) {
      try { persistEntry(host, entry, []); }
      catch (error) {
        // Background accounting must not escape a timer callback during a
        // write fault. The writer reports the failure and owns the retry.
        log(host, entry, 'error', String(error));
      }
    }
  }, 2000);
  timer.unref?.();
  host.streamPersistTimers.set(entry.sessionId, timer);
}

export function cancelStreamingPersist(host: HostCore, sessionId: string): void {
  const timer = host.streamPersistTimers.get(sessionId);
  if (timer) {
    clearTimeout(timer);
    host.streamPersistTimers.delete(sessionId);
  }
  const entry = host.entries.get(sessionId);
  if (entry) {
    if (entry.clearing || entry.closed) {
      clearPendingDeltaPush(entry);
    } else {
      flushEntryToolCaps(host, entry, false);
      flushPendingDeltaPush(host, entry);
    }
  }
}
