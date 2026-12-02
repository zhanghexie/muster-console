import type { WorkflowRunView } from './workflow';
import { graphEdgeSelected, isGraphNodeTerminal, type WorkflowGraphEdge, type WorkflowGraphSnapshot } from './workflowGraph';

export const WORKFLOW_APPROVAL_EXPIRED_MESSAGE = '审批已过期，需要新的决策';

export interface WorkflowApprovalEvidence {
  nodeId: string;
  name: string;
  roleName?: string;
  direct: boolean;
  output?: unknown;
  error?: string;
  sessionIds: string[];
}

export function workflowApprovalAskKey(creationKey: string): string {
  return `graph:ask:${creationKey}`;
}

export function waitingWorkflowApprovals(graph: WorkflowGraphSnapshot) {
  return graph.definition.nodes.flatMap(node => {
    const state = graph.nodes[node.id];
    const attempt = state?.attempts.at(-1);
    return node.type === 'approval' && state?.status === 'waiting-input' && attempt?.status === 'running'
      ? [{ nodeId: node.id, attempt }]
      : [];
  });
}

export function pendingWorkflowApprovalNodeId(run: Pick<WorkflowRunView, 'graph' | 'pendingAsk'>): string | undefined {
  const { graph, pendingAsk } = run;
  if (!graph || pendingAsk?.to !== 'human') return undefined;
  const candidates = waitingWorkflowApprovals(graph);
  if (pendingAsk.nodeId) {
    return candidates.find(({ nodeId, attempt }) => nodeId === pendingAsk.nodeId &&
      (pendingAsk.attemptId === undefined || attempt.id === pendingAsk.attemptId))?.nodeId;
  }
  return candidates.length === 1 ? candidates[0].nodeId : undefined;
}

/** Read the chosen upstream paths in the saved run, nearest sources first. */
export function workflowApprovalEvidence(graph: WorkflowGraphSnapshot, approvalNodeId: string): WorkflowApprovalEvidence[] {
  const { definition, nodes } = graph;
  const definitions = new Map(definition.nodes.map(node => [node.id, node]));
  const roles = new Map(definition.roles?.map(role => [role.id, role.name]));
  if (definitions.get(approvalNodeId)?.type !== 'approval') return [];
  const incoming = new Map<string, WorkflowGraphEdge[]>();
  for (const edge of definition.edges) {
    const edges = incoming.get(edge.to);
    if (edges) edges.push(edge);
    else incoming.set(edge.to, [edge]);
  }
  const queue = [approvalNodeId];
  const seen = new Set(queue);
  const evidence: WorkflowApprovalEvidence[] = [];
  for (const id of queue) {
    const destination = nodes[id];
    const startedAt = destination?.attempts.at(-1)?.startedAt ?? destination?.startedAt;
    const joinsPredecessors = definitions.get(id)?.type === 'join';
    for (const edge of incoming.get(id) ?? []) {
      if (seen.has(edge.from)) continue;
      const source = nodes[edge.from];
      const node = definitions.get(edge.from);
      if (!node || !source || !isGraphNodeTerminal(source.status) ||
          (startedAt !== undefined && source.endedAt !== undefined && source.endedAt > startedAt)) continue;
      const joinFailure = joinsPredecessors && source.status === 'failed' &&
        !edge.condition && (!edge.when || edge.when === 'success');
      if (!joinFailure && !graphEdgeSelected(edge, source)) continue;
      seen.add(node.id);
      queue.push(node.id);
      // Routing and join nodes produce control data or copies of outputs shown by their original sources.
      if (!source.error && (source.output === undefined || ['join', 'condition', 'expansion'].includes(node.type))) continue;
      const attempt = source.attempts.at(-1);
      const sessionIds = attempt?.sessionIds ?? (attempt?.sessionId ? [attempt.sessionId] : []);
      const roleName = node.roleId ? roles.get(node.roleId) : undefined;
      evidence.push({ nodeId: node.id, name: node.name, ...(roleName === undefined ? {} : { roleName }),
        direct: id === approvalNodeId, output: source.output, ...(source.error ? { error: source.error } : {}), sessionIds });
    }
  }
  return evidence;
}
