import {
  sessionEventWriteGuidance, sessionEventWriteRemedy, sessionEventWriteTitle,
  type SessionEventWriteFault
} from '../../../shared/sessionEventWriteFault';
import { noteSessionEventWriteFailed } from '../../orchestrator/events';
import { captureGuiWorkContext } from '../workSnapshot';
import { disposeNodeReplSession } from '../tools/nodeRepl';
import { requestMailboxWake } from '../../messages/wake';
import { classifySessionEventWriteError, type SessionEventWriteState } from '../../runtimeKernel/sessionEventWriteError';
import type { HostCore, SessionEntry } from './internal';
import { log, persistEntry } from './base';
import { retirementBarrier, retireConnection, retirePendingConnection, retireSessionResource } from './retirement';
import { dispatchAfterTurn, finishTurn } from './turn';
import { endWorkspaceContext } from './workspaceContext';

// Six retries at 0.2/0.4/0.8/1.6/3.2/6.4 seconds fit before this deadline.
// Only a failed writer can arm it. A quiet, healthy engine never hits it.
export const GUI_EVENT_WRITE_STALL_MS = 15_000;

export function eventWriteBlockMessage(host: HostCore, sessionId: string): string | undefined {
  const fault = host.ctx.sessions.get(sessionId)?.eventWriteFault;
  if (fault) return `${sessionEventWriteTitle(fault.reason)} (${fault.code}) ${sessionEventWriteGuidance(fault)}`;
}

export function clearEventWriteDeadline(entry: SessionEntry): void {
  clearTimeout(entry.eventWriteDeadline);
  entry.eventWriteDeadline = undefined;
}

export function onEventWriteFailure(host: HostCore, sessionId: string, state: SessionEventWriteState): void {
  const session = host.ctx.sessions.get(sessionId);
  if (!session) return;
  const entry = host.entries.get(sessionId);
  const previous = session.eventWriteFault;
  if (state === 'progress') {
    if (entry) clearEventWriteDeadline(entry);
    return;
  }
  if (state === 'drained') {
    if (previous?.storage !== 'pending' || entry?.eventWriteDrain) return;
    const drain = finishEventWriteDrain(host, sessionId, entry).catch(error => {
      console.error('[agentSession] event write recovery failed:', sessionId, error);
    }).finally(() => { if (entry?.eventWriteDrain === drain) entry.eventWriteDrain = undefined; });
    if (entry) entry.eventWriteDrain = drain;
    return;
  }
  if (session.archived) return;
  const fault: SessionEventWriteFault = {
    ...classifySessionEventWriteError(state.error),
    pendingBytes: state.pendingBytes,
    updatedAt: Date.now(),
    storage: 'pending',
    cleanup: previous?.cleanup,
    resumedTo: previous?.resumedTo
  };
  if (entry?.busy && !entry.closed && !entry.eventWriteDeadline && !fault.cleanup) {
    const timer = setTimeout(() => {
      if (host.entries.get(sessionId) !== entry || entry.closed) return;
      void interruptForEventWriteFault(host, entry).catch(error => log(host, entry, 'error', String(error)));
    }, GUI_EVENT_WRITE_STALL_MS);
    timer.unref?.();
    entry.eventWriteDeadline = timer;
  }
  host.ctx.sessions.setGuiEventWriteFault(sessionId, fault);
  if (previous?.storage === 'pending') return;
  noteSessionEventWriteFailed({
    workspaceId: session.workspaceId,
    sessionId,
    sessionName: session.name,
    detail: `${sessionEventWriteTitle(fault.reason)} (${fault.code}，${fault.pendingBytes} B)。${sessionEventWriteRemedy(fault.reason)}`
  });
}

/** A bounded append was refused, or no batch reached disk within the grace period. */
export function interruptForEventWriteFault(host: HostCore, entry: SessionEntry): Promise<void> {
  if (entry.eventWriteCleanup) return entry.eventWriteCleanup;
  const sessionId = entry.sessionId;
  const fault = host.ctx.sessions.get(sessionId)?.eventWriteFault;
  if (!fault || entry.closed) return Promise.resolve();
  clearEventWriteDeadline(entry);
  entry.eventWriteProgress = captureGuiWorkContext(host.ctx, sessionId);
  const connection = retireConnection(host, entry);
  retirePendingConnection(host, entry, entry.connecting, connection);
  retireSessionResource(host, sessionId, async () => {
    await Promise.all([
      host.ctx.bgTasks?.killAllForSessionAndWait(sessionId),
      disposeNodeReplSession(sessionId)
    ]);
  });
  const cleanup = retirementBarrier(host, sessionId).then(() => {
    endWorkspaceContext(entry);
    const current = host.ctx.sessions.get(sessionId)?.eventWriteFault;
    if (!current || current.cleanup !== 'pending') return;
    host.ctx.sessions.setGuiEventWriteFault(sessionId, { ...current, cleanup: 'released', updatedAt: Date.now() }, true);
    return captureRecoverySnapshot(host, sessionId, entry.eventWriteProgress);
  }, (error: unknown) => {
    const current = host.ctx.sessions.get(sessionId)?.eventWriteFault;
    if (current?.cleanup === 'pending') {
      host.ctx.sessions.setGuiEventWriteFault(sessionId, { ...current, cleanup: 'failed', updatedAt: Date.now() });
    }
    throw error;
  });
  entry.eventWriteCleanup = cleanup;
  // Settle cards, approvals and the logical turn in memory. The writer is
  // still faulty, so the final edits follow the existing batch after a drain.
  entry.deferEventWrite = fault.storage === 'pending';
  host.ctx.sessions.setGuiEventWriteFault(sessionId, { ...fault, cleanup: 'pending', updatedAt: Date.now() });
  if (entry.busy) finishTurn(host, entry, { storageError: sessionEventWriteTitle(fault.reason) });
  return cleanup;
}

async function finishEventWriteDrain(host: HostCore, sessionId: string, entry?: SessionEntry): Promise<void> {
  if (entry) {
    clearEventWriteDeadline(entry);
    entry.deferEventWrite = false;
  }
  // A delta or a finishing edit at the byte limit remains in the live message.
  // Retry only those edited messages after the original suffix has drained.
  if (entry?.deferredEventWrite) {
    const deferred = entry.deferredEventWrite;
    entry.deferredEventWrite = undefined;
    try {
      persistEntry(host, entry, deferred === 'replace' ? deferred : [...deferred]);
    } catch (error) {
      entry.deferredEventWrite ??= deferred;
      console.error('[agentSession] retained GUI edits could not be written:', sessionId, error);
      return;
    }
    if (entry.deferredEventWrite) return;
    // If this write also fails the writer already owns the newly admitted
    // edits, and will report its next successful drain.
    await host.store.flushEvents(sessionId, 'gui-write-recovery');
  }
  const fault = host.ctx.sessions.get(sessionId)?.eventWriteFault;
  if (fault?.storage !== 'pending') return;
  if (fault.resumedTo) {
    host.ctx.sessions.setGuiEventWriteFault(sessionId, undefined);
  } else if (fault.cleanup) {
    host.ctx.sessions.setGuiEventWriteFault(sessionId, { ...fault, storage: 'saved', updatedAt: Date.now() });
    await captureRecoverySnapshot(host, sessionId, entry?.eventWriteProgress);
  } else {
    host.ctx.sessions.setGuiEventWriteFault(sessionId, undefined);
    if (entry?.resumeQueueAfterEventWrite) dispatchAfterTurn(host, entry);
    const workspaceId = host.ctx.sessions.get(sessionId)?.workspaceId;
    if (workspaceId && !entry?.busy && !host.ctx.sessions.get(sessionId)?.archived) requestMailboxWake(host.ctx, sessionId, workspaceId);
  }
}

async function captureRecoverySnapshot(host: HostCore, sessionId: string, progress?: string): Promise<void> {
  const current = host.ctx.sessions.get(sessionId);
  const fault = current?.eventWriteFault;
  if (!current || current.archived || fault?.cleanup !== 'released' || fault.resumedTo) return;
  try {
    await host.ctx.sessions.captureManagedInterruptSnapshot(sessionId, Date.now(), progress ?? captureGuiWorkContext(host.ctx, sessionId), 'storage-fault');
  } catch (error) {
    console.error('[agentSession] cannot save storage interruption snapshot:', sessionId, error);
  }
}
