/** Declarative workflow contract. Renderer safe; no executable expressions in definitions. */
import { parseWorkerTargetConfig } from './workerTargetConfig';
import type { WorkerTargetConfig } from './workerRouting';
import { jsonEqual } from './guiWorker';
import { isWorkflowGraphErrorCode, legacyWorkflowGraphErrorCode, type WorkflowGraphErrorCode } from './workflowRunErrors';

export type WorkflowGraphArchitecture = 'single' | 'sequential' | 'parallel' | 'team' | 'graph' | 'dynamic';
export type WorkflowGraphNodeType = 'agent' | 'condition' | 'join' | 'approval' | 'expansion' | 'repeat' | 'command' | 'tool' | 'read' | 'glob' | 'wait' | 'workflow' | 'decision';
export type WorkflowGraphNodeStatus = 'pending' | 'running' | 'waiting-input' | 'blocked' | 'succeeded' | 'failed' | 'cancelled' | 'skipped';
export type WorkflowScheduleSessionMode = 'new' | 'reuse';
export type WorkflowGraphWorkerRouting = { tier: string } | { targetRef: string } | { target: WorkerTargetConfig } | { model: { providerId: string; modelId: string } };
export interface WorkflowGraphRole { id: string; name: string; responsibility: string; coordinator?: boolean; routing?: WorkflowGraphWorkerRouting }
export interface WorkflowGraphPredicate { path: string; equals: unknown }
export interface WorkflowGraphNodeConfig {
    predicate?: WorkflowGraphPredicate;
    policy?: 'all-success' | 'all-settled' | 'quorum' | 'first-success'; quorum?: number;
    cancelRemaining?: boolean; question?: string; expiresAfterMs?: number;
    maxNodes?: number; maxIterations?: number; maxDepth?: number;
    maxAttempts?: number;
    /** Structured proposal source in {input, outputs}; defaults to the upstream proposal or input.expansion. */
    sourcePath?: string;
    /** Repeat executes this bounded agent task with independent durable attempt identities. */
    until?: WorkflowGraphPredicate;
    command?: string; args?: string[]; cwd?: string; timeoutMs?: number;
    tool?: string; params?: Record<string, unknown>; path?: string; pattern?: string;
    match?: Record<string, unknown>; workflow?: string; options?: string[]; multi?: boolean;
    /** Config destination → input/output path. Dispatch names remain fixed in the trusted definition. */
    bindings?: Record<string, string>;
}
export interface WorkflowGraphNode {
  id: string; type: WorkflowGraphNodeType; name: string; task?: string; roleId?: string; groupId?: string; isolate?: boolean;
  notifyOnCompletion?: boolean;
  routing?: WorkflowGraphWorkerRouting;
  config?: WorkflowGraphNodeConfig;
}
export interface WorkflowGraphEdge { from: string; to: string; when?: 'success' | 'failure' | 'always'; condition?: WorkflowGraphPredicate }
export interface WorkflowGraphDefinition {
  version: 'graph.v1'; id: string; name: string; architecture: WorkflowGraphArchitecture;
  nodes: WorkflowGraphNode[]; edges: WorkflowGraphEdge[]; roles?: WorkflowGraphRole[];
  inputs?: { name: string; type: 'string' | 'number' | 'boolean' | 'json'; required?: boolean; default?: unknown }[];
  triggers?: { schedule?: string; scheduleSessionMode?: WorkflowScheduleSessionMode; on?: Record<string, unknown>; cooldownMinutes?: number };
  budget: { maxNodes: number; maxConcurrency: number; maxDurationMs: number; maxExpansions: number; maxDepth?: number };
}
export interface WorkflowGraphExpansion { key: string; expectedRevision: number; nodes: WorkflowGraphNode[]; edges: WorkflowGraphEdge[]; reason: string }
export interface WorkflowGraphAttempt {
  id: string; creationKey: string; startedAt: number; endedAt?: number; output?: unknown; error?: string;
  errorCode?: WorkflowGraphErrorCode;
  sessionId?: string; sessionIds?: string[]; status: 'running' | 'succeeded' | 'failed' | 'cancelled';
}
export interface WorkflowGraphNodeInstance {
  id: string; status: WorkflowGraphNodeStatus; attempts: WorkflowGraphAttempt[]; output?: unknown; error?: string;
  errorCode?: WorkflowGraphErrorCode;
  /** A previously failed path must be checked again, without replaying its attempt implicitly. */
  retryRequired?: true;
  startedAt?: number; endedAt?: number; expansionDepth?: number;
}
export interface WorkflowGraphEvent { seq: number; at: number; type: string; nodeId?: string; detail?: string; errorCode?: WorkflowGraphErrorCode }
export interface WorkflowGraphSnapshot {
  version: 'graph.v1'; runId: string; definition: WorkflowGraphDefinition; revision: number; input: unknown;
  status: 'running' | 'paused' | 'waiting-input' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';
  startedAt: number; updatedAt: number; nodes: Record<string, WorkflowGraphNodeInstance>;
  expansions: Record<string, { fingerprint: string; revision: number }>; events: WorkflowGraphEvent[];
}
export function workflowGraphWorkerRouting(snapshot: WorkflowGraphSnapshot, node: WorkflowGraphNode): WorkflowGraphWorkerRouting | undefined {
  if (node.type !== 'agent' && node.type !== 'repeat') return undefined;
  const role = snapshot.definition.roles?.find(role => role.id === node.roleId);
  // Older expansion snapshots could have ignored, untrusted extra attributes.
  return (snapshot.nodes[node.id]?.expansionDepth ? undefined : node.routing) ?? role?.routing;
}
export function graphValueAt(value: unknown, path: string): unknown {
  if (!path || path === '$') return value;
  return path.replace(/^\$\./, '').split('.').reduce<unknown>((current, key) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    return current && typeof current === 'object' && Object.prototype.hasOwnProperty.call(current, key)
      ? (current as Record<string, unknown>)[key] : undefined;
  }, value);
}
export function graphPredicateMatches(value: unknown, predicate: WorkflowGraphPredicate): boolean {
  const actual = graphValueAt(value, predicate.path);
  if (actual === undefined) return false;
  // Match the JSON that is retained in the snapshot, including for values from native adapters.
  const received = JSON.stringify(actual);
  const expected = JSON.stringify(predicate.equals);
  return received !== undefined && expected !== undefined &&
    (received === expected || jsonEqual(JSON.parse(received), JSON.parse(expected)));
}
export function graphEdgeSelected(edge: WorkflowGraphEdge, source: WorkflowGraphNodeInstance): boolean {
  if (source.status === 'skipped') return false;
  const selected = edge.when === 'always' || (edge.when === 'failure' ? source.status === 'failed' : source.status === 'succeeded');
  return selected && (!edge.condition || graphPredicateMatches(source.output, edge.condition));
}
export function isGraphNodeTerminal(status: WorkflowGraphNodeStatus): boolean {
  return ['succeeded', 'failed', 'cancelled', 'skipped'].includes(status);
}

export function workflowGraphDependents(graph: WorkflowGraphSnapshot, nodeId: string, selectedOnly = false): Set<string> {
  const outgoing = new Map<string, WorkflowGraphEdge[]>();
  for (const edge of graph.definition.edges) {
    if (selectedOnly && !graphEdgeSelected(edge, graph.nodes[edge.from])) continue;
    const group = outgoing.get(edge.from);
    if (group) group.push(edge);
    else outgoing.set(edge.from, [edge]);
  }
  const nodes = new Set<string>([nodeId]);
  for (const id of nodes) for (const edge of outgoing.get(id) ?? []) nodes.add(edge.to);
  nodes.delete(nodeId);
  return nodes;
}

export function workflowGraphRetryBlocker(graph: WorkflowGraphSnapshot, nodeId: string): WorkflowGraphErrorCode | undefined {
  const node = graph.nodes[nodeId];
  const definition = graph.definition.nodes.find(item => item.id === nodeId);
  if (!definition || node?.status !== 'failed' || graph.status === 'cancelled') return 'retry_node_unavailable';
  if (node.errorCode === 'condition_input_missing' || node.errorCode === 'condition_no_match') return node.errorCode;
  if (graph.status === 'running' || graph.status === 'waiting-input' ||
      Object.values(graph.nodes).some(item => item.status === 'running' || item.status === 'waiting-input')) return 'retry_running';
  if (node.attempts.length >= (definition.config?.maxAttempts ?? 3)) return 'retry_attempt_limit';
  for (const id of workflowGraphDependents(graph, nodeId)) {
    if (graph.nodes[id].status === 'succeeded') return 'retry_delivered_downstream';
  }
  if (graph.status === 'succeeded') return 'retry_node_unavailable';
}

export function workflowGraphFailedPrerequisites(graph: WorkflowGraphSnapshot, nodeId: string): string[] {
  const candidates = new Set<string>();
  const unsettled = new Set<string>([nodeId]);
  for (const id of unsettled) for (const edge of graph.definition.edges) {
    if (edge.to !== id) continue;
    const parent = graph.nodes[edge.from];
    if (parent.status === 'blocked' || parent.status === 'pending') unsettled.add(parent.id);
    else if (parent.status === 'failed' && edge.when !== 'failure' && !workflowGraphRetryBlocker(graph, parent.id)) candidates.add(parent.id);
  }
  return [...candidates];
}
const operationTypes = new Set<WorkflowGraphNodeType>(['command', 'tool', 'read', 'glob', 'wait', 'workflow', 'decision']);
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
const bindingTargets = new Set(['args', 'cwd', 'timeoutMs', 'params', 'path', 'pattern', 'match', 'question', 'options', 'multi']);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const validNodeGroup = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
function validWorkerRouting(value: unknown): boolean {
  if (!record(value) || Object.keys(value).length !== 1) return false;
  if ('tier' in value) return typeof value.tier === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value.tier);
  if ('targetRef' in value) return typeof value.targetRef === 'string' && /^wr1\.[A-Za-z0-9_-]{32}$/.test(value.targetRef);
  if ('target' in value) {
    try {
      const config = parseWorkerTargetConfig(value.target);
      return config.surface === 'gui' ? !!config.model && !config.cliLaunchOptions
        : !!config.cliLaunchOptions?.model && !config.model && !config.modelParameters && !config.acpPresetId;
    } catch { return false; }
  }
  const model = value.model;
  const id = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
  return record(model) && Object.keys(model).length === 2 && id(model.providerId, 512) && id(model.modelId, 2048);
}
function safePath(path: unknown): path is string {
  return typeof path === 'string' && !!path && path.split('.').every(part => /^[a-zA-Z0-9_-]+$/.test(part) && !forbiddenKeys.has(part));
}
function bindingTarget(path: string): boolean {
  if (!safePath(path)) return false;
  const [head, ...tail] = path.split('.');
  return bindingTargets.has(head) && (!tail.length || head === 'params' || head === 'match');
}
function configErrors(node: WorkflowGraphNode, resolved = false): string[] {
  const errors: string[] = [], config = node.config ?? {};
  const bindings = config.bindings;
  if (bindings !== undefined && (!record(bindings) || Object.entries(bindings).some(([target, source]) => !bindingTarget(target) || !safePath(source) || !['input', 'outputs'].includes(source.split('.')[0])))) errors.push('Invalid or unsafe config bindings');
  if (node.type === 'decision' && record(bindings) && Object.keys(bindings).some(target => target === 'question' || target === 'options')) errors.push('Decision question and options must remain fixed in the trusted definition');
  const bound = (key: string) => !resolved && record(bindings) && Object.keys(bindings).some(target => target === key || target.startsWith(`${key}.`));
  const required = (key: keyof WorkflowGraphNodeConfig, valid: (value: unknown) => boolean) => { if (!bound(key) && !valid(config[key])) errors.push(`Invalid ${node.type} config.${key}`); };
  const optional = (key: keyof WorkflowGraphNodeConfig, valid: (value: unknown) => boolean) => { if (config[key] !== undefined && !bound(key) && !valid(config[key])) errors.push(`Invalid ${node.type} config.${key}`); };
  const text = (value: unknown) => typeof value === 'string' && !!value.trim();
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
  optional('timeoutMs', value => Number.isFinite(value) && (value as number) > 0 && (value as number) <= 72 * 3600000);
  if (node.type === 'command') { required('command', text); optional('args', strings); optional('cwd', text); }
  if (node.type === 'tool') { required('tool', text); optional('params', record); }
  if (node.type === 'read') required('path', text);
  if (node.type === 'glob') required('pattern', text);
  if (node.type === 'wait') required('match', value => record(value) &&
    (bound('match') || text(value.kind) || (Array.isArray(value.kind) && value.kind.length > 0 && value.kind.every(text))));
  if (node.type === 'workflow') { required('workflow', value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value)); optional('params', record); }
  if (node.type === 'decision' || node.type === 'approval') { required('question', text); optional('options', value => strings(value) && value.length > 0 && value.every(item => item.trim()) && new Set(value).size === value.length); optional('multi', value => typeof value === 'boolean'); }
  return errors;
}
/** Resolve declarative references without evaluating code or changing a trusted dispatch name. */
export function resolveWorkflowGraphNode(node: WorkflowGraphNode, source: { input: unknown; outputs: Record<string, unknown> }): WorkflowGraphNode {
  const initialErrors = configErrors(node);
  if (initialErrors.length) throw new Error(initialErrors.join('; '));
  const config: WorkflowGraphNodeConfig = JSON.parse(JSON.stringify(node.config ?? {}));
  for (const [target, path] of Object.entries(config.bindings ?? {})) {
    const value = graphValueAt(source, path);
    if (value === undefined) throw new Error(`Binding source is missing: ${path}`);
    const parts = target.split('.'); let current = config as Record<string, unknown>;
    for (const part of parts.slice(0, -1)) {
      if (current[part] === undefined) current[part] = {};
      if (!record(current[part])) throw new Error(`Binding destination is not an object: ${target}`);
      current = current[part];
    }
    current[parts.at(-1)!] = JSON.parse(JSON.stringify(value));
  }
  delete config.bindings;
  const result = { ...node, config };
  const errors = configErrors(result, true);
  if (errors.length) throw new Error(errors.join('; '));
  return result;
}
function validateWorkflowGraphUnchecked(value: unknown, previousExpansionNodes?: Record<string, WorkflowGraphNodeInstance>): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!value || typeof value !== 'object') return { valid: false, errors: ['Graph must be an object'] };
  const d = value as WorkflowGraphDefinition;
  if (d.version !== 'graph.v1') errors.push('Unsupported graph version');
  if (typeof d.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(d.id) || typeof d.name !== 'string' || !d.name.trim()) errors.push('Graph id and name are required');
  if (!['single', 'sequential', 'parallel', 'team', 'graph', 'dynamic'].includes(d.architecture)) errors.push('Invalid architecture');
  if (!Array.isArray(d.nodes) || !Array.isArray(d.edges)) return { valid: false, errors: [...errors, 'Nodes and edges must be arrays'] };
  if (d.triggers !== undefined && (!record(d.triggers) || (d.triggers.schedule !== undefined && (typeof d.triggers.schedule !== 'string' || !d.triggers.schedule.trim())) ||
      (d.triggers.scheduleSessionMode !== undefined && (!d.triggers.schedule || (d.triggers.scheduleSessionMode !== 'new' && d.triggers.scheduleSessionMode !== 'reuse'))) ||
      (d.triggers.on !== undefined && !record(d.triggers.on)) || (d.triggers.cooldownMinutes !== undefined && !Number.isFinite(d.triggers.cooldownMinutes)))) errors.push('Invalid graph triggers');
  if (!d.budget || !Number.isInteger(d.budget.maxNodes) || d.budget.maxNodes < 1 || d.budget.maxNodes > 1000 ||
      !Number.isInteger(d.budget.maxConcurrency) || d.budget.maxConcurrency < 1 || d.budget.maxConcurrency > 30 ||
      !Number.isFinite(d.budget.maxDurationMs) || d.budget.maxDurationMs <= 0 || d.budget.maxDurationMs > 72 * 3600000 ||
      !Number.isInteger(d.budget.maxExpansions) || d.budget.maxExpansions < 0 || d.budget.maxExpansions > 100 ||
      (d.budget.maxDepth !== undefined && (!Number.isInteger(d.budget.maxDepth) || d.budget.maxDepth < 1 || d.budget.maxDepth > 32))) errors.push('Invalid graph budget');
  if (!d.nodes.length || d.nodes.length > (d.budget?.maxNodes ?? 0)) errors.push('Graph node budget exceeded');
  const ids = new Set<string>();
  const inputNames = new Set<string>();
  for (const input of d.inputs ?? []) {
    if (!input.name || inputNames.has(input.name) || ['__proto__', 'constructor', 'prototype'].includes(input.name) || !['string', 'number', 'boolean', 'json'].includes(input.type)) errors.push('Invalid or duplicate input');
    inputNames.add(input.name);
  }
  const roles = new Set((d.roles ?? []).map(r => r.id));
  if (roles.size !== (d.roles ?? []).length || (d.roles ?? []).some(r => typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !r.name || typeof r.responsibility !== 'string' || !r.responsibility)) errors.push('Invalid or duplicate role contract');
  for (const role of d.roles ?? []) {
    if (role.coordinator !== undefined && typeof role.coordinator !== 'boolean') errors.push(`Invalid role coordinator: ${role.id}`);
    if (role.routing !== undefined && !validWorkerRouting(role.routing)) errors.push(`Invalid role routing: ${role.id}`);
  }
  for (const node of d.nodes) {
    if (!node || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(node.id) || ['__proto__', 'constructor', 'prototype'].includes(node.id) || ids.has(node.id)) { errors.push('Invalid or duplicate node id'); continue; }
    ids.add(node.id);
    if (!['agent', 'condition', 'join', 'approval', 'expansion', 'repeat'].includes(node.type) && !operationTypes.has(node.type)) errors.push(`Invalid node type: ${node.id}`);
    errors.push(...configErrors(node).map(error => `${node.id}: ${error}`));
    if (typeof node.name !== 'string' || !node.name.trim()) errors.push(`Node name required: ${node.id}`);
    if (node.config !== undefined && (!node.config || typeof node.config !== 'object' || Array.isArray(node.config))) errors.push(`Invalid node config: ${node.id}`);
    if (node.type === 'approval' && !node.config?.bindings?.question && (typeof node.config?.question !== 'string' || !node.config.question.trim())) errors.push(`Approval question required: ${node.id}`);
    if (node.config?.expiresAfterMs !== undefined && (!Number.isFinite(node.config.expiresAfterMs) || node.config.expiresAfterMs <= 0)) errors.push(`Invalid approval expiry: ${node.id}`);
    if (node.config?.maxAttempts !== undefined && (!Number.isInteger(node.config.maxAttempts) || node.config.maxAttempts < 1 || node.config.maxAttempts > 10)) errors.push(`Invalid attempt limit: ${node.id}`);
    if (node.roleId !== undefined && (typeof node.roleId !== 'string' || !roles.has(node.roleId))) errors.push(`Unknown role: ${node.roleId}`);
    if (node.groupId !== undefined && !validNodeGroup(node.groupId)) errors.push(`Invalid node group: ${node.id}`);
    if (node.notifyOnCompletion !== undefined &&
      (typeof node.notifyOnCompletion !== 'boolean' || (node.type !== 'agent' && node.type !== 'repeat'))) {
      errors.push(`Invalid node notifyOnCompletion: ${node.id}`);
    }
    if (node.routing !== undefined && !previousExpansionNodes?.[node.id]?.expansionDepth) {
      if (node.type !== 'agent' && node.type !== 'repeat') errors.push(`Worker routing requires an agent or repeat node: ${node.id}`);
      else if (!validWorkerRouting(node.routing)) errors.push(`Invalid node routing: ${node.id}`);
    }
    if (['agent', 'repeat'].includes(node.type) && (typeof node.task !== 'string' || !node.task.trim() || typeof node.isolate !== 'boolean')) errors.push(`Agent requires task and explicit isolate: ${node.id}`);
    if (node.type === 'condition' && (!node.config?.predicate || typeof node.config.predicate.path !== 'string' || !Object.prototype.hasOwnProperty.call(node.config.predicate, 'equals'))) errors.push(`Condition predicate required: ${node.id}`);
    if (node.type === 'join' && !['all-success', 'all-settled', 'quorum', 'first-success'].includes(node.config?.policy ?? '')) errors.push(`Join policy required: ${node.id}`);
    if (node.type === 'join' && node.config?.policy === 'quorum' && (!Number.isInteger(node.config.quorum) || node.config.quorum! < 1 || node.config.quorum! > new Set(d.edges.filter(e => e.to === node.id).map(e => e.from)).size)) errors.push(`Invalid quorum: ${node.id}`);
    if (node.type === 'repeat' && (!Number.isInteger(node.config?.maxIterations) || node.config!.maxIterations! < 1 || node.config!.maxIterations! > 100)) errors.push(`Bounded repeat required: ${node.id}`);
    if (node.type === 'expansion' && (!Number.isInteger(node.config?.maxNodes) || node.config!.maxNodes! < 1 ||
      (node.config?.maxDepth !== undefined && (!Number.isInteger(node.config.maxDepth) || node.config.maxDepth < 1 || node.config.maxDepth > 32)) ||
      (node.config?.sourcePath !== undefined && typeof node.config.sourcePath !== 'string'))) errors.push(`Invalid expansion limits or source: ${node.id}`);
  }
  const outgoing = new Map<string, string[]>();
  for (const edge of d.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) errors.push(`Invalid edge: ${edge.from} → ${edge.to}`);
    if (edge.when && !['success', 'failure', 'always'].includes(edge.when)) errors.push('Invalid edge outcome');
    if (edge.condition && (typeof edge.condition.path !== 'string' || !Object.prototype.hasOwnProperty.call(edge.condition, 'equals'))) errors.push('Invalid edge condition');
    outgoing.set(edge.from, [...outgoing.get(edge.from) ?? [], edge.to]);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  const walk = (id: string) => { if (visiting.has(id)) { errors.push('Cycles require an explicit bounded repeat node'); return; } if (visited.has(id)) return; visiting.add(id); for (const next of outgoing.get(id) ?? []) walk(next); visiting.delete(id); visited.add(id); };
  for (const id of ids) walk(id);
  return { valid: errors.length === 0, errors };
}
export function validateWorkflowGraph(value: unknown, existingNodes?: Record<string, WorkflowGraphNodeInstance>): { valid: boolean; errors: string[] } {
  try { return validateWorkflowGraphUnchecked(value, existingNodes); }
  catch { return { valid: false, errors: ['Malformed graph structure'] }; }
}
export function assertWorkflowGraph(value: unknown, existingNodes?: Record<string, WorkflowGraphNodeInstance>): asserts value is WorkflowGraphDefinition {
  const result = validateWorkflowGraph(value, existingNodes);
  if (!result.valid) throw new Error(result.errors.join('; '));
}
export function workflowGraphInputs(definition: WorkflowGraphDefinition, value: unknown): Record<string, unknown> {
  return parseWorkflowGraphInputs(definition, value, false);
}
function parseWorkflowGraphInputs(definition: WorkflowGraphDefinition, value: unknown, historical: boolean): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Graph inputs must be an object');
  const result: Record<string, unknown> = { ...value };
  for (const input of definition.inputs ?? []) {
    if (result[input.name] === undefined && input.default !== undefined) result[input.name] = input.default;
    const actual = result[input.name];
    // Older runs with a default could save null or a blank string. Read those histories as written.
    if (input.required && (!historical || input.default === undefined) && (actual == null || (typeof actual === 'string' && !actual.trim()))) {
      throw new Error(`Missing required input: ${input.name}`);
    }
    if (actual === undefined) continue;
    if (input.type !== 'json' && typeof actual !== input.type) throw new Error(`Invalid input type: ${input.name}`);
    if (input.type === 'number' && !Number.isFinite(actual)) throw new Error(`Invalid number input: ${input.name}`);
  }
  return result;
}
/** Older validators accepted malformed presentation/role hints which carried no execution meaning. */
function restoreWorkflowGraphDefinition(definition: WorkflowGraphDefinition): WorkflowGraphDefinition {
  const nodes = definition.nodes.map(node => {
    if (!node) return node;
    const dropGroup = node.groupId !== undefined && !validNodeGroup(node.groupId);
    const dropRole = node.roleId !== undefined && !node.roleId;
    if (!dropGroup && !dropRole) return node;
    const restored = { ...node };
    if (dropGroup) delete restored.groupId;
    if (dropRole) delete restored.roleId;
    return restored;
  });
  const roles = definition.roles?.map(role => {
    if (role?.coordinator === undefined || typeof role.coordinator === 'boolean') return role;
    const { coordinator, ...restored } = role;
    return restored;
  });
  return { ...definition, nodes, ...(roles ? { roles } : {}) };
}

/** Reject corrupted or cross-run records. Never synthesize missing execution facts. */
export function parseWorkflowGraphSnapshot(value: unknown, runId?: string): WorkflowGraphSnapshot | null {
  try {
    if (!value || typeof value !== 'object') return null;
    const raw = value as WorkflowGraphSnapshot;
    if (!Array.isArray(raw.definition?.nodes) || (raw.definition.roles !== undefined && !Array.isArray(raw.definition.roles))) return null;
    const s = { ...raw, definition: restoreWorkflowGraphDefinition(raw.definition) };
    if (s.version !== 'graph.v1' || !s.runId || (runId && s.runId !== runId) || !validateWorkflowGraphUnchecked(s.definition, s.nodes).valid ||
        !Number.isInteger(s.revision) || s.revision < 0 || !Number.isFinite(s.startedAt) || !Number.isFinite(s.updatedAt) ||
        !['running', 'paused', 'waiting-input', 'blocked', 'succeeded', 'failed', 'cancelled'].includes(s.status) ||
        !s.nodes || typeof s.nodes !== 'object' || !s.expansions || typeof s.expansions !== 'object' || !Array.isArray(s.events)) return null;
    if (Object.keys(s.nodes).length !== s.definition.nodes.length) return null;
    const keys = new Set<string>();
    for (const node of s.definition.nodes) {
      const instance = s.nodes[node.id];
      if (!instance || instance.id !== node.id || !['pending', 'running', 'waiting-input', 'blocked', 'succeeded', 'failed', 'cancelled', 'skipped'].includes(instance.status) || !Array.isArray(instance.attempts)) return null;
      if (instance.error !== undefined && typeof instance.error !== 'string') return null;
      for (const attempt of instance.attempts) {
        if (!attempt || !attempt.id || !attempt.creationKey || keys.has(attempt.creationKey) || !Number.isFinite(attempt.startedAt) || !['running', 'succeeded', 'failed', 'cancelled'].includes(attempt.status)) return null;
        if (attempt.error !== undefined && typeof attempt.error !== 'string') return null;
        if (attempt.sessionIds !== undefined && (!Array.isArray(attempt.sessionIds) || attempt.sessionIds.some(id => typeof id !== 'string' || !id))) return null;
        keys.add(attempt.creationKey);
      }
      if (instance.retryRequired !== undefined && (instance.retryRequired !== true || instance.attempts.at(-1)?.status !== 'failed')) return null;
      if (['running', 'waiting-input'].includes(instance.status) && instance.attempts.at(-1)?.status !== 'running') return null;
    }
    let seq = 0;
    for (const event of s.events) {
      if (!event || !Number.isInteger(event.seq) || event.seq <= seq || !Number.isFinite(event.at) || Math.abs(event.at) > 8.64e15 ||
          typeof event.type !== 'string' || (event.nodeId !== undefined && typeof event.nodeId !== 'string') ||
          (event.detail !== undefined && typeof event.detail !== 'string')) return null;
      seq = event.seq;
    }
    for (const expansion of Object.values(s.expansions)) if (!expansion || typeof expansion.fingerprint !== 'string' || !Number.isInteger(expansion.revision) || expansion.revision < 1 || expansion.revision > s.revision) return null;
    parseWorkflowGraphInputs(s.definition, s.input, true);
    const snapshot = JSON.parse(JSON.stringify(s)) as WorkflowGraphSnapshot;
    for (const node of Object.values(snapshot.nodes)) {
      restoreWorkflowErrorCode(node, node.error);
      for (const attempt of node.attempts) restoreWorkflowErrorCode(attempt, attempt.error);
    }
    for (const event of snapshot.events) restoreWorkflowErrorCode(event, event.detail);
    return snapshot;
  } catch { return null; }
}

function restoreWorkflowErrorCode(target: { errorCode?: WorkflowGraphErrorCode }, message?: string): void {
  if (isWorkflowGraphErrorCode(target.errorCode)) return;
  delete target.errorCode;
  const code = legacyWorkflowGraphErrorCode(message);
  if (code) target.errorCode = code;
}
