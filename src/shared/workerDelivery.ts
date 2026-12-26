import type { SessionMeta } from './types';

export interface WorkerDeliveryMail {
  messageId: string;
  mailboxWorkspaceId: string;
  storedAt: number;
}

export interface WorkerDeliveryTurn {
  status: 'completed' | 'failed' | 'timed-out' | 'cancelled';
  finishedAt: number;
  messageId?: string;
}

/** The expected next decision never authorizes a merge or approval. */
export const DELIVERY_GOALS = ['verify', 'human', 'integrate', 'human-integrate'] as const;
export type DeliveryGoal = typeof DELIVERY_GOALS[number];

export function parseDeliveryGoal(value: unknown, isolated: boolean): DeliveryGoal | undefined {
  if (value === undefined) return;
  const goal = DELIVERY_GOALS.find(item => item === value);
  if (!goal || (isolated ? goal === 'human' : goal === 'integrate' || goal === 'human-integrate'))
    throw new Error('Invalid deliveryGoal. Use verify, human (shared), integrate or human-integrate (isolated).');
  return goal;
}

export function requiresHumanReview(d: WorkerDeliveryState): boolean {
  return d.goal === 'human' || d.goal === 'human-integrate';
}

export type DeliveryReview = 'working' | 'pending' | 'deferred' | 'verified' | 'passed' | 'stopped';

/** No transcript, user excerpts, task text, absolute path or credentials in broadcast snapshots. */
export interface DeliveryOrigin {
  schedulerSessionId?: string;
  remote?: boolean;
  remoteScope?: string;
  requestId: string;
  inputId: string;
  wakeId?: string;
}

export interface DeliveryCheck {
  id: string;
  /** Stable algorithm version. When it changes, re-read before accepting a prior verdict. */
  checker?: 1;
  basis?: 'snapshot' | 'commit' | 'handoff' | 'receipt' | 'candidate' | 'review';
  artifact?: string;
  status: 'pass' | 'fail' | 'unchecked';
  required: boolean;
  reason?: string;
  fingerprint?: string;
  manual?: boolean;
}

export interface DeliveryCandidate {
  /** Host fingerprint of repository identity, including worktree and source branch. */
  repository: string;
  name?: string;
  source?: string;
  sourceCommit: string;
  target: string;
  targetCommit: string;
}

export interface DeliveryOperation {
  kind: 'return' | 'integrate' | 'amend';
  id: string;
  expected: string;
  stage: 'reserved' | 'release' | 'running' | 'unknown';
  messageId?: string;
  candidate?: DeliveryCandidate[];
  /** Includes both the options and the authorized sender, never the mail body. */
  fingerprint: string;
  draftDigest?: string;
  results?: DeliveryRepositoryResult[];
  /** Read-only facts collected after interruption. Reachability is not attribution. */
  reconciliation?: { repository: string; currentTarget?: string; containsSource?: boolean; unchangedSource?: boolean }[];
}

export interface DeliveryJudgment { id: string; evidence: string; reason: string }
export interface DeliveryRepositoryResult {
  group?: string;
  repo: string;
  target?: string;
  status: import('./types').GitRepoIntegrateEntry['status'] | 'not-started';
  mergedCommit?: string;
  headCommit?: string;
  targetCommit?: string;
}

export interface WorkerDeliveryState {
  assignmentId: string;
  /** Absent on legacy assignments and graph attempts. */
  round?: number;
  revision?: number;
  deliveryRef?: string;
  review?: DeliveryReview;
  goal?: DeliveryGoal;
  /** Explicitly returned for rework. New assignments and corrections can share a round. */
  rework?: boolean;
  verification?: { deliveryRef: string; startedAt: number; turnId: string };
  /** First pending transition of this uninterrupted wait, preserved across additional evidence. */
  pendingSince?: number;
  origin?: DeliveryOrigin;
  execution?: { turnId: string; replyId: string; inputId: string; round: number; requirementsRef?: string };
  requirementsRef?: string;
  checks?: DeliveryCheck[];
  candidate?: DeliveryCandidate[];
  operation?: DeliveryOperation;
  lastOperation?: { id: string; expected: string; fingerprint: string; messageId?: string; kind?: DeliveryOperation['kind'];
    deliveryRef?: string; round?: number; requirementsRef?: string };
  /** Reply to a lost response only while the result is still the current decision. */
  lastDecision?: { fingerprint: string; deliveryRef?: string; decision: 'verified' | 'deferred' | 'linked' | 'passed' | 'processed'; merged?: boolean };
  declaration?: { value: 'done' | 'needs_you'; executionId?: string };
  request?: WorkerDeliveryMail;
  noticeId?: string;
  noticeStoredAt?: number;
  noticeIssue?: 'mismatch' | 'unconfirmed';
  evidenceRequirementsRef?: string;
  /** A scheduler can recheck a settled artifact without pretending the Worker executed the amendment. */
  rechecked?: { requirementsRef: string; deliveryRef: string; evidenceId: string };
  linked?: boolean;
  startedAt?: number;
  judgments?: DeliveryJudgment[];
  mail?: WorkerDeliveryMail;
  turn?: WorkerDeliveryTurn;
  workflowOutput?: { runId: string; nodeId: string; attemptId: string };
}

/** Manual criteria stay unchecked mechanically even after a validated judgment. */
export function unresolvedRequiredChecks(d: WorkerDeliveryState): DeliveryCheck[] {
  return d.checks?.filter(c => c.required && (c.manual
    ? !((d.review === 'verified' || d.review === 'passed') && d.judgments?.some(j => j.id === c.id && !!j.evidence && !!j.reason))
    : c.status !== 'pass')) ?? [];
}

export type VersionedDelivery = WorkerDeliveryState & Required<Pick<WorkerDeliveryState,
  'round' | 'revision' | 'deliveryRef' | 'review' | 'origin'>>;

export function versionedDelivery(session?: SessionMeta): VersionedDelivery | undefined {
  const d = session && currentWorkerDelivery(session);
  if (!d?.origin || !d.round || !d.revision || !d.deliveryRef || !d.review ||
      d.assignmentId !== `worker:${session?.id}`) return;
  return d as VersionedDelivery;
}

export function workerTaskMessageId(sessionId: string): string {
  return `worker-task-${sessionId}`;
}

export function workflowWorkerDeliveryId(runId: string, attemptId: string): string {
  return `workflow:${runId}:${attemptId}`;
}

export function workerDeliveryAssignmentId(session: SessionMeta): string | undefined {
  const runId = session.meta?.workflowRunId || session.meta?.workflowGraphRunId;
  const attemptId = session.meta?.workflowAttemptId;
  if (runId && attemptId) return workflowWorkerDeliveryId(runId, attemptId);
  if (session.meta?.workerCompletionNotice === 'enabled' || session.meta?.workerCompletionNotice === 'silent') {
    return `worker:${session.id}`;
  }
  return undefined;
}

export function currentWorkerDelivery(session: SessionMeta): WorkerDeliveryState | undefined {
  const delivery = session.workerDelivery;
  return delivery && delivery.assignmentId === workerDeliveryAssignmentId(session) ? delivery : undefined;
}
