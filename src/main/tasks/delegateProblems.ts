import type { DelegateRecord } from './delegateStore';

type DelegateProblem = Pick<DelegateRecord, 'queueId' | 'queueRevision' | 'sessionId' | 'at' | 'owner' |
  'callerSessionId' | 'schedulerSessionId' | 'remote' | 'remoteScope'> & { state: 'failed' | 'blocked' };

// Read-only projection for scheduler deltas. Importing it never initializes SQLite or a launch subsystem.
let pending: ReadonlyMap<string, DelegateRecord> | undefined;

export function bindDelegateProblems(source?: ReadonlyMap<string, DelegateRecord>): void { pending = source; }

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
