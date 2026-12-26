import { boardTone, type BoardGroup, type BoardState, type BoardSummary } from '../../packages/mobile-protocol/board';
import { boardStatusOfSession, type BoardStatus } from './boardStatus';
import { isDimensionGateRedSession } from './dimensionGates';
import { hasRunningExecution } from './sessionActivity';
import type { SessionMeta } from './types';
import { currentWorkerDelivery, requiresHumanReview, unresolvedRequiredChecks, versionedDelivery,
  type DeliveryCandidate, type DeliveryRepositoryResult } from './workerDelivery';

export type { BoardGroup, BoardState, BoardSummary };
export type { BoardQueue } from '../../packages/mobile-protocol/board';
export { boardGroupText, boardStateText, boardTone, compareBoardItems } from '../../packages/mobile-protocol/board';

export interface BoardRequest {
  id: string;
  kind: 'approval' | 'question';
  /** Bounded text of an already visible question. Never include tool parameters. */
  prompt?: string;
  desktopOnly?: true;
  since?: number;
  deadlineAt?: number;
}

export const RECENT_RESULT_MS = 7 * 24 * 60 * 60_000;
export function currentBoardRequests(s: SessionMeta, now: number): BoardRequest[] {
  if (s.archived || !s.boardRequests?.length) return [];
  return s.boardRequests.filter(item => !item.deadlineAt || item.deadlineAt > now)
    .sort((a, b) => (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) || (a.since ?? 0) - (b.since ?? 0));
}

/** Count distinct repository receipts against the approved source and target, independent
 * of repository traversal order. Older single-tree receipts omit the two input commits. */
function integrated(results: DeliveryRepositoryResult[] = [], candidates?: DeliveryCandidate[]) {
  const remaining = candidates && new Map(candidates.map(c => [c.repository, c]));
  const seen = new Set<string>();
  for (const r of results) {
    if (r.status !== 'merged' && r.status !== 'already-merged' && r.status !== 'skipped-unchanged') continue;
    const key = JSON.stringify([r.group ?? '', r.repo]);
    if (seen.has(key)) continue;
    if (remaining) {
      const match = candidates?.find(c => remaining.has(c.repository) &&
        (!r.target || c.target === r.target) && (!r.headCommit || c.sourceCommit === r.headCommit) &&
        (!r.targetCommit || c.targetCommit === r.targetCommit));
      if (!match) continue;
      remaining.delete(match.repository);
    }
    seen.add(key);
  }
  return seen.size;
}

/** Shared by desktop, Web Access and the native snapshot. This is a view, never an authorization check.
 * Keep runtime status/phase independent: an idle engine can still have a pending delivery. */
export function nextBoardItem(s: SessionMeta, now = Date.now()): BoardSummary {
  const d = versionedDelivery(s);
  const turn = currentWorkerDelivery(s)?.turn;
  const latest = s.acceptanceLog?.at(-1);
  const phase = s.phase;
  const ts = s.activity?.ts ?? s.lastUsedAt ?? s.createdAt;
  const at = d?.pendingSince ?? turn?.finishedAt ?? phase?.ts ?? d?.startedAt ?? ts;
  const issues = d ? unresolvedRequiredChecks(d) : [];
  const failed = issues.filter(c => c.status === 'fail').length;
  const missing = issues.filter(c => !c.manual && c.status !== 'fail').length;
  const item = (group: BoardGroup, state: BoardState, since = at, extra?: Partial<BoardSummary>): BoardSummary => ({
    group, state, since, ...(s.archived ? { archived: true } : {}),
    ...(failed ? { failed } : {}), ...(missing ? { missing } : {}), ...extra
  });
  const result = (state: BoardState, since: number, extra?: Partial<BoardSummary>) =>
    item(now - since <= RECENT_RESULT_MS ? 'done' : s.archived ? 'archived' : 'other', state, since, extra);

  const requests = currentBoardRequests(s, now);
  const first = requests[0];
  if (first) return item('needsYou', first.kind, first.since ?? ts, {
    pending: requests.length, ...(first.desktopOnly ? { desktopOnly: true } : {}), ...(first.deadlineAt ? { deadlineAt: first.deadlineAt } : {})
  });
  if (!s.archived && s.eventWriteFault && !s.eventWriteFault.resumedTo)
    return item('needsYou', 'recover', s.eventWriteFault.updatedAt);
  const runtime = boardStatusOfSession(s, now);
  if (!s.archived && !s.boardRequests?.length) {
    if (runtime === 'blocked' && (s.activity?.kind === 'blocked' || !turn)) return item('needsYou', s.activity?.event === 'gui-user-question' ? 'question'
      : s.activity?.event?.startsWith('gui-') ? 'approval' : 'terminal', ts);
    if (s.activity?.kind === 'waiting_input' && runtime === 'waiting') return item('needsYou', 'terminal', ts);
  }

  if (d?.operation) {
    const op = d.operation;
    if (op.stage === 'unknown') return op.kind === 'integrate'
      ? item('attention', 'partial', at, { merged: integrated(op.results, op.candidate), total: op.candidate?.length ?? op.results?.length })
      : item('attention', 'uncertain');
    return item('working', op.kind === 'integrate' ? 'merging' : op.kind === 'amend' ? 'correcting' : 'returned');
  }

  // A prior result must not hide a new live execution after a conversation is reopened.
  const inFlight = !s.archived && s.runtimePresence !== 'dormant' && runtime !== 'error' &&
    (hasRunningExecution(s.activity) || runtime === 'working');
  if (inFlight) return item('working', d?.rework && d.execution && !d.turn ? 'repairing' : 'working', ts);

  const decision = d && latest?.round === d.round && latest.requirementsRef === d.requirementsRef &&
    (!d.lastDecision?.deliveryRef || d.lastDecision.deliveryRef === latest.deliveryRef) ? latest : undefined;
  if (d?.review === 'passed') {
    if (failed || missing || issues.length || decision?.decision !== 'passed' || d.lastDecision?.decision !== 'passed')
      return item('attention', 'uncertain');
    if (d.lastDecision.merged) {
      const candidates = d.candidate ?? decision.candidate;
      const total = candidates?.length ?? 0;
      const merged = integrated(decision.results, candidates);
      if (!total || merged !== total || decision.results?.length !== total ||
          !decision.operationId || d.lastOperation?.id !== decision.operationId ||
          d.lastOperation.kind !== 'integrate' || d.lastOperation.expected !== decision.deliveryRef)
        return item('attention', 'partial', decision.at, { merged, total });
      return result('merged', decision.at, { merged, total });
    }
    if (decision.actor === 'human') return result('accepted', decision.at);
    return result('verified', decision.at);
  }
  // A normal session has no versioned delivery. Match its explicit decision
  // to the completion written by the same action, never to a later "mark done".
  if (!d && latest?.decision === 'passed' && !latest.round && !latest.deliveryRef &&
      (phase?.value === 'done' && phase.ts === latest.at || !phase && s.archived)) {
    if (latest.results) {
      const merged = integrated(latest.results), total = latest.repositoryCount ?? 0;
      return total && merged === total && latest.results.length === total
        ? result('merged', latest.at, { merged, total }) : item('attention', 'partial', latest.at, { merged, total });
    }
    if (latest.actor === 'human') return result('accepted', latest.at);
    if (latest.actor === 'scheduler') return result('verified', latest.at);
  }
  if (s.archived) {
    return item('archived', d?.review === 'stopped' || latest?.decision === 'processed' ? 'stopped' : 'archived', latest?.at ?? at);
  }
  // Restart reconciliation also captures settled needs_you sessions so their context
  // is available for resumption. That snapshot by itself is not a new failure.
  const snapshot = s.interruptSnapshot;
  const reviewRequested = phase?.value === 'needs_you' && runtime === 'waiting';
  const interrupted = snapshot && !(snapshot.reason !== 'preemption' && snapshot.phase === 'needs_you' && reviewRequested) &&
    snapshot.interruptedAt >= Math.max(phase?.ts ?? 0, turn?.finishedAt ?? 0, s.boardReply?.finishedAt ?? 0, d?.startedAt ?? 0);
  if (s.workerRouting?.phase === 'blocked' || interrupted || (!d && runtime === 'error'))
    return item('needsYou', 'recover', interrupted ? snapshot.interruptedAt : at);
  if (s.workerRouting?.phase === 'switching' || s.workerRouting?.phase === 'starting') return item('working', 'starting');
  if (d?.review === 'stopped') return item('other', turn?.status === 'cancelled' ? 'cancelled' : 'stopped');
  if (turn?.status === 'failed' || turn?.status === 'timed-out') return item('attention', 'failed');
  if (turn?.status === 'cancelled') return item('other', 'cancelled');
  if (!d && s.worktreeGroups?.groups.some(g => g.integration?.some(r => r.status === 'failed' || r.status === 'blocked'))) {
    const groups = s.worktreeGroups.groups;
    const merged = groups.reduce((n, g) => n + integrated(g.integration), 0);
    if (merged) return item('attention', 'partial', at, { merged, total: groups.reduce((n, g) => n + 1 + g.repos.length, 0) });
  }
  if (s.boardGatePending) return item('working', 'checking');
  if (s.boardVerifyingSince !== undefined && d?.review === 'pending') return item('working', 'verifying', s.boardVerifyingSince);
  if (s.reviewDeferred || d?.review === 'deferred') return item('other', 'held');
  if (isDimensionGateRedSession(s)) return item('working', 'blocked', s.dimensionGates?.at);
  if (reviewRequested) {
    if (phase.source === 'llm') return item('needsYou', 'terminal', phase.ts);
    if (failed || missing || d?.review === 'working') return item('needsYou', 'decide', phase.ts);
    return item('needsYou', 'review', phase.ts);
  }
  if (d) {
    if (d.review === 'verified' && !issues.length && decision?.decision === 'verified' && d.lastDecision?.decision === 'verified') {
      if (requiresHumanReview(d)) return item('attention', 'uncertain');
      if (d.goal === 'integrate') return item('working', 'integrate', decision.at);
      return result('verified', decision.at);
    }
    if (d.review === 'verified' && !issues.length) return item('attention', 'uncertain');
    if (d.review === 'pending' || d.review === 'verified') {
      if (!d.mail && !d.request && d.noticeIssue && s.meta?.workerCompletionNotice === 'enabled' && !d.rechecked)
        return item('attention', d.noticeIssue === 'mismatch' ? 'interrupted' : 'uncertain');
      if (failed || missing) return item('working', 'blocked');
      return item('working', d.mail || d.request || d.noticeStoredAt ? 'stored' : 'waiting');
    }
    if (runtime === 'error' || runtime === 'no_signal') return item('attention', runtime === 'error' ? 'failed' : 'noSignal');
    if (d.rework && !d.execution) return item('working', 'returned');
    if (d.turn || phase?.value === 'done') return item('attention', 'uncertain');
    return item('working', runtime === 'quiet' ? 'quiet' : 'assigned');
  }

  if (runtime === 'done') return result(phase?.source === 'user' ? 'marked' : 'reported', phase?.ts ?? ts);
  if (runtime === 'no_signal') return item('attention', 'noSignal');
  if (runtime === 'scheduled') return item('other', 'scheduled');
  if (runtime === 'quiet') return item('working', 'quiet', ts);
  if (s.queuedInjects) return item('working', 'queued', ts);
  if (s.lifecycle === 'starting' || s.status === 'starting') return item('working', 'starting');
  if (s.boardReply && !currentWorkerDelivery(s)) return result('reply', s.boardReply.finishedAt);
  return item('other', 'idle', ts);
}

/** The old icon palette has one green check. Reserve it for a proven human acceptance or merge. */
export function boardIcon(summary: BoardSummary): BoardStatus {
  switch (boardTone(summary)) {
    case 'done': return 'done';
    case 'error': return 'error';
    case 'active': return 'working';
    case 'waiting': return summary.state === 'approval' ? 'blocked' : 'waiting';
    default: return summary.group === 'archived' ? 'exited' : summary.group === 'working' || summary.group === 'done' ? 'quiet' : 'idle';
  }
}
