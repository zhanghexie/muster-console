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

const GUI_SYNC_TAIL_SIZE = 120;
type MessageChanges = readonly (GuiChatMessage | null | undefined)[] | 'replace';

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
}
