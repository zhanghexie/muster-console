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

export interface WorkerDeliveryState {
  assignmentId: string;
  mail?: WorkerDeliveryMail;
  turn?: WorkerDeliveryTurn;
  workflowOutput?: { runId: string; nodeId: string; attemptId: string };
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
