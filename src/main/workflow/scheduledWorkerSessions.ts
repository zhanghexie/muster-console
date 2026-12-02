import { createHash } from 'node:crypto';
import { stableStringify, type WorkflowRunRecord, type WorkflowTriggerEntry } from '../../shared/workflow';
import { workflowGraphWorkerRouting, type WorkflowGraphNode, type WorkflowGraphSnapshot } from '../../shared/workflowGraph';
import { workflowFingerprint } from './store';

export const SCHEDULED_WORKER_SCOPE = 'schedule:worker-scope';
export const MAX_SCHEDULED_WORKER_SESSIONS = 4096;

export interface ScheduledWorkerScope {
  workflowName: string;
  callPath: string[];
  reuse: boolean;
}

type WorkerSession = NonNullable<WorkflowTriggerEntry['workerSessions']>[string];

export function scheduledWorkerScope(rec: WorkflowRunRecord): ScheduledWorkerScope | undefined {
  const value = rec.memo[SCHEDULED_WORKER_SCOPE] as Partial<ScheduledWorkerScope> | undefined;
  if (value && typeof value.workflowName === 'string' && Array.isArray(value.callPath) &&
      value.callPath.every(part => typeof part === 'string') && typeof value.reuse === 'boolean') {
    return { workflowName: value.workflowName, callPath: value.callPath, reuse: value.reuse };
  }
  if (rec.trigger === 'schedule' && !rec.parentRunId) {
    return { workflowName: rec.name, callPath: [], reuse: rec.graph?.definition.triggers?.scheduleSessionMode === 'reuse' };
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** Same call site and iteration can continue after a compatible definition edit. */
export function scheduledWorkerSlot(callPath: readonly string[], node: WorkflowGraphNode,
  snapshot: WorkflowGraphSnapshot, attemptId: string): { key: string; signature: string } {
  const iteration = node.type === 'repeat' ? attemptId.match(/:iteration:(\d+)$/)?.[1] ?? '' : '';
  const dynamicTask = snapshot.nodes[node.id]?.expansionDepth ? node.task : undefined;
  return {
    key: digest([callPath, node.id, iteration, dynamicTask]),
    signature: digest([node.type, node.isolate, node.roleId, workflowGraphWorkerRouting(snapshot, node)])
  };
}

export function hasCompletedScheduledWorkers(rec: WorkflowRunRecord): boolean {
  return rec.trigger === 'schedule' && !rec.parentRunId && (rec.status === 'completed' || rec.status === 'failed') &&
    rec.endedAt !== undefined;
}

/** Reconstruct from durable run records, including histories created before session continuity existed. */
export function visitScheduledWorkerSessions(top: WorkflowRunRecord, records: ReadonlyMap<string, WorkflowRunRecord>,
  add: (key: string, session: WorkerSession) => void): void {
  if (!hasCompletedScheduledWorkers(top)) return;
  const walk = (rec: WorkflowRunRecord, callPath: string[]): void => {
    const graph = rec.graph;
    if (!graph || rec.workerOutputProtocol !== 'explicit-v1' || rec.endedAt === undefined ||
        (rec.status !== 'completed' && rec.status !== 'failed')) return;
    for (const node of graph.definition.nodes) {
      const state = graph.nodes[node.id];
      if (node.type === 'workflow') {
        for (const attempt of state?.attempts ?? []) {
          const key = `graph:workflow:${attempt.creationKey}`;
          const child = records.get(`wf-${workflowFingerprint(rec.runId, key)}`);
          if (child?.parentRunId === rec.runId && child.workspaceId === rec.workspaceId) walk(child, [...callPath, node.id, child.name]);
        }
        continue;
      }
      if ((node.type !== 'agent' && node.type !== 'repeat') || state?.status !== 'succeeded') continue;
      const attempt = state.attempts.at(-1);
      if (attempt?.status !== 'succeeded') continue;
      const rounds = node.type === 'repeat' && Array.isArray(attempt.output) ? attempt.output.length : 1;
      for (let index = 0; index < rounds; index++) {
        const suffix = node.type === 'repeat' ? `:iteration:${index + 1}` : '';
        const result = rec.memo[`graph:delegate:${attempt.creationKey}${suffix}`] as { sessionId?: unknown } | undefined;
        const sessionId = result?.sessionId ?? (node.type === 'repeat' ? attempt.sessionIds?.[index] : attempt.sessionId);
        if (typeof sessionId !== 'string' || !sessionId) continue;
        const { key, signature } = scheduledWorkerSlot(callPath, node, graph, `${attempt.id}${suffix}`);
        add(key, { sessionId, signature, finishedAt: attempt.endedAt ?? rec.endedAt });
      }
    }
  };
  walk(top, []);
}
