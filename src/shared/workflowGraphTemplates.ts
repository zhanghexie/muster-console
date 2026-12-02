import type { WorkflowGraphArchitecture, WorkflowGraphDefinition, WorkflowGraphNode } from './workflowGraph';

export const WORKFLOW_GRAPH_TEMPLATES: WorkflowGraphArchitecture[] = ['single', 'sequential', 'parallel', 'team', 'graph', 'dynamic'];
const agent = (id: string, task: string, extra: Partial<WorkflowGraphNode> = {}): WorkflowGraphNode => ({ id, name: id, type: 'agent', task, isolate: true, ...extra });

/** Real executable definitions. Task text describes the contract; no sample outputs or fake sessions. */
export function createWorkflowGraphTemplate(architecture: WorkflowGraphArchitecture, id = 'new-workflow'): WorkflowGraphDefinition {
  const d: WorkflowGraphDefinition = {
    version: 'graph.v1', id, name: id, architecture, nodes: [], edges: [],
    inputs: [{ name: 'objective', type: 'string', required: true }],
    budget: { maxNodes: 24, maxConcurrency: 3, maxDurationMs: 3600000, maxExpansions: architecture === 'dynamic' ? 3 : 0, maxDepth: 3 }
  };
  if (architecture === 'single') d.nodes = [agent('execute', 'Complete input.objective. Return the result and evidence of validation.')];
  if (architecture === 'sequential') {
    d.nodes = [agent('plan', 'Analyze input.objective and produce a concrete plan.'), agent('implement', 'Implement the objective using the upstream plan. Return changed artifacts and checks.'), agent('review', 'Review the upstream implementation against input.objective. Return findings and evidence.')];
    d.edges = [{ from: 'plan', to: 'implement' }, { from: 'implement', to: 'review' }];
  }
  if (architecture === 'parallel') {
    d.nodes = [agent('research', 'Research requirements and constraints for input.objective.'), agent('risks', 'Independently analyze risks and edge cases for input.objective.'), agent('proposal', 'Propose an implementation approach for input.objective.'), { id: 'join', name: 'join', type: 'join', config: { policy: 'all-success', cancelRemaining: false } }, agent('synthesize', 'Synthesize all upstream findings into one actionable result for input.objective.')];
    d.edges = ['research', 'risks', 'proposal'].map(from => ({ from, to: 'join' })); d.edges.push({ from: 'join', to: 'synthesize' });
  }
  if (architecture === 'team') {
    d.roles = [{ id: 'coordinator', name: 'Coordinator', responsibility: 'Plan scope and accept final delivery', coordinator: true }, { id: 'builder', name: 'Builder', responsibility: 'Produce the implementation' }, { id: 'reviewer', name: 'Reviewer', responsibility: 'Independently verify the delivery' }];
    d.nodes = [agent('coordinate', 'Plan input.objective and define acceptance criteria.', { roleId: 'coordinator', groupId: 'team' }), agent('build', 'Implement the upstream plan with validation evidence.', { roleId: 'builder', groupId: 'team' }), agent('review', 'Independently review the upstream delivery against the acceptance criteria.', { roleId: 'reviewer', groupId: 'team' }), agent('accept', 'Assess the review and provide an honest final delivery summary.', { roleId: 'coordinator', groupId: 'team' })];
    d.edges = [{ from: 'coordinate', to: 'build' }, { from: 'build', to: 'review' }, { from: 'review', to: 'accept' }];
  }
  if (architecture === 'graph') {
    d.inputs!.push({ name: 'requiresApproval', type: 'boolean', default: true });
    d.nodes = [{ id: 'route', name: 'route', type: 'condition', config: { predicate: { path: 'input.requiresApproval', equals: true } } }, { id: 'approve', name: 'approve', type: 'approval', config: { question: 'Approve execution of this objective?', expiresAfterMs: 86400000 } }, agent('execute', 'Complete input.objective and provide verification evidence.'), agent('declined', 'Explain why the objective was declined. Do not execute the objective.')];
    d.edges = [{ from: 'route', to: 'approve', condition: { path: 'matched', equals: true } }, { from: 'route', to: 'execute', condition: { path: 'matched', equals: false } }, { from: 'approve', to: 'execute', when: 'success' }, { from: 'approve', to: 'declined', when: 'failure' }];
  }
  if (architecture === 'dynamic') {
    d.nodes = [agent('discover', 'Analyze input.objective. Return only a JSON expansion proposal {"key":"plan-1","nodes":[{"id":"task-1","name":"Task","type":"agent","task":"Concrete task","isolate":true}],"edges":[],"reason":"Why these tasks satisfy the objective"}. Use at most 12 agent nodes, no cycles. Do not dispatch work yourself.'), { id: 'expand', name: 'expand', type: 'expansion', config: { maxNodes: 12, maxDepth: 2 } }];
    d.edges = [{ from: 'discover', to: 'expand' }];
  }
  return d;
}
