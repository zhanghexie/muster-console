import type { BoardQueue } from '../../shared/boardNext';
import type { DelegateRecord } from './delegateStore';

type DelegateProblem = Pick<DelegateRecord, 'queueId' | 'queueRevision' | 'sessionId' | 'at' | 'owner' |
  'callerSessionId' | 'schedulerSessionId' | 'remote' | 'remoteScope'> & { state: 'failed' | 'blocked' };

// Read-only projection for scheduler deltas. Importing it never initializes SQLite or a launch subsystem.
let pending: ReadonlyMap<string, DelegateRecord> | undefined;

export function bindDelegateProblems(source?: ReadonlyMap<string, DelegateRecord>): void { pending = source; }

export function hasQueueReceipts(): boolean { return !!pending?.size; }

/** Snapshot the accepted FIFO without reading the stored request or instantiating sessions. */
export function listBoardQueues(open: ReadonlySet<string>, registered: ReadonlySet<string>): BoardQueue[] {
  const byWorkspace = new Map<string, BoardQueue>();
  if (pending) for (const row of pending.values()) {
    if (row.owner === 'worker' || !open.has(row.workspaceId) || registered.has(row.reservedId) ||
        row.sessionId && registered.has(row.sessionId) || row.state !== 'queued' && row.state !== 'launching') continue;
    const summary = byWorkspace.get(row.workspaceId) ?? { workspaceId: row.workspaceId, queued: 0, starting: 0, since: row.enqueuedAt };
    summary.since = Math.min(summary.since, row.enqueuedAt);
    if (row.state === 'queued') summary.queued++;
    else summary.starting++;
    byWorkspace.set(row.workspaceId, summary);
  }
  return [...byWorkspace.values()];
}

export function listDelegateProblems(workspaceId: string, scheduler?: { branch: string; remoteScope?: string }): DelegateProblem[] {
  const problems: DelegateProblem[] = [];
  if (!pending) return problems;
  for (const row of pending.values()) {
    if (row.workspaceId !== workspaceId || (row.state !== 'failed' && row.state !== 'blocked')) continue;
    if (scheduler && (row.owner !== 'scheduler' || row.schedulerSessionId !== scheduler.branch ||
        !!row.remote !== !!scheduler.remoteScope || row.remoteScope !== scheduler.remoteScope)) continue;
    const { queueId, queueRevision, sessionId, at, owner, callerSessionId, schedulerSessionId, remote, state } = row;
    problems.push({ queueId, queueRevision, sessionId, at, owner, callerSessionId, schedulerSessionId, remote, state,
      ...(scheduler?.remoteScope ? { remoteScope: scheduler.remoteScope } : {}) });
  }
  return problems;
}
