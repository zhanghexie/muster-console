import {
  assertWorkflowGraph, graphEdgeSelected, graphPredicateMatches, graphValueAt, isGraphNodeTerminal, workflowGraphInputs, parseWorkflowGraphSnapshot, resolveWorkflowGraphNode,
  workflowGraphDependents, workflowGraphRetryBlocker,
  type WorkflowGraphDefinition, type WorkflowGraphNode, type WorkflowGraphSnapshot,
  type WorkflowGraphExpansion, type WorkflowGraphNodeInstance, type WorkflowGraphNodeStatus,
} from '../../shared/workflowGraph';
import { WorkflowGraphError, type WorkflowGraphErrorCode } from '../../shared/workflowRunErrors';

export interface WorkflowGraphExecutionContext {
  runId: string; nodeId: string; attemptId: string; creationKey: string; input: unknown; revision: number;
  outputs: Record<string, unknown>; signal: AbortSignal; resuming: boolean;
  associateSession(sessionId: string): Promise<void>;
}
export interface WorkflowGraphEngineDependencies {
  runId: string; input?: unknown; initialSnapshot?: WorkflowGraphSnapshot;
  /** Must atomically commit the whole snapshot; failure stops all new side effects. */
  persist(snapshot: WorkflowGraphSnapshot): Promise<void>;
  /** Adapter must reconcile creationKey before creating a Worker on resume. */
  executeAgent(node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<unknown>;
  ask(node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<unknown>;
  /** Executes version-bound native operations. Host preserves the stable creationKey across restart. */
  executeOperation?(node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<unknown>;
  expand?(node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<WorkflowGraphExpansion>;
  cancelAgent?(node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<void>;
  /** Called only after durable success; the receiver must deduplicate replay by attempt. */
  onNodeSucceeded?(node: WorkflowGraphNode, state: WorkflowGraphNodeInstance): Promise<void>;
  now?(): number;
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const isWorker = (node: WorkflowGraphNode): boolean => node.type === 'agent' || node.type === 'repeat';

export class WorkflowGraphEngine {
  private state: WorkflowGraphSnapshot;
  private deps: WorkflowGraphEngineDependencies;
  private active = new Map<string, { promise: Promise<void>; controller: AbortController; context: WorkflowGraphExecutionContext }>();
  private commitChain: Promise<void> = Promise.resolve();
  private storageError?: Error;
  private running?: Promise<WorkflowGraphSnapshot>;
  private detached = false;
  private wake?: () => void;
  private now: () => number;
  constructor(definition: WorkflowGraphDefinition, deps: WorkflowGraphEngineDependencies) {
    this.deps = deps; this.now = deps.now ?? Date.now;
    if (deps.initialSnapshot) {
      if (deps.initialSnapshot.runId !== deps.runId || JSON.stringify(deps.initialSnapshot.definition) !== JSON.stringify(definition)) throw new WorkflowGraphError('resume_identity_mismatch');
      const parsed = parseWorkflowGraphSnapshot(deps.initialSnapshot, deps.runId);
      if (!parsed) throw new WorkflowGraphError('resume_snapshot_invalid');
      this.state = parsed;
      if (Object.keys(this.state.nodes).some(id => !definition.nodes.some(n => n.id === id))) throw new WorkflowGraphError('resume_node_mismatch');
    } else {
      assertWorkflowGraph(definition);
      this.state = { version: 'graph.v1', runId: deps.runId, definition: copy(definition), revision: 0,
        input: workflowGraphInputs(definition, deps.input ?? {}), status: 'running', startedAt: this.now(), updatedAt: this.now(),
        nodes: Object.fromEntries(definition.nodes.map(n => [n.id, { id: n.id, status: 'pending', attempts: [] }])), expansions: {}, events: [] };
    }
  }
  get snapshot(): WorkflowGraphSnapshot { return copy(this.state); }
  workerAttempt(nodeId: string, attemptId: string): WorkflowGraphExecutionContext | undefined {
    const context = this.active.get(nodeId)?.context;
    if (this.detached || this.cancelled() || this.state.nodes[nodeId]?.status !== 'running' ||
        context?.attemptId !== attemptId || context.signal.aborted) return undefined;
    return context;
  }
  async recordWorkerWaiting(nodeId: string): Promise<void> {
    if (this.detached || this.state.nodes[nodeId]?.status !== 'running') return;
    this.event('node.waiting-continuation', nodeId);
    await this.checkpoint();
  }
  private dispatchStopped(): boolean { return this.detached || ['paused', 'cancelled'].includes(this.state.status); }
  private cancelled(): boolean { return this.state.status === 'cancelled'; }
  private event(type: string, nodeId?: string, detail?: string, errorCode?: WorkflowGraphErrorCode) {
    this.state.updatedAt = this.now();
    this.state.events.push({ seq: (this.state.events.at(-1)?.seq ?? 0) + 1, at: this.now(), type,
      ...(nodeId ? { nodeId } : {}), ...(detail ? { detail } : {}), ...(errorCode ? { errorCode } : {}) });
  }
  private async checkpoint(): Promise<void> {
    if (this.storageError) throw this.storageError;
    const snapshot = this.snapshot;
    const promise = this.commitChain.then(() => this.deps.persist(snapshot));
    this.commitChain = promise.catch(error => {
      this.storageError = error instanceof Error ? error : new Error(String(error));
      for (const active of this.active.values()) active.controller.abort();
    });
    await promise;
    if (this.storageError) throw this.storageError;
  }
  private setNode(id: string, status: WorkflowGraphNodeStatus, error?: string, errorCode?: WorkflowGraphErrorCode) {
    const state = this.state.nodes[id]; state.status = status;
    if (error) state.error = error;
    else delete state.error;
    if (errorCode) state.errorCode = errorCode;
    else delete state.errorCode;
    if (isGraphNodeTerminal(status)) state.endedAt = this.now();
    this.event(`node.${status}`, id, error, errorCode);
  }
  async pause(): Promise<void> {
    if (this.state.status !== 'running' && this.state.status !== 'waiting-input') throw new WorkflowGraphError('pause_unavailable');
    this.state.status = 'paused'; this.wake?.(); this.event('run.paused'); await this.checkpoint();
  }
  async resume(): Promise<void> {
    if (this.state.status === 'paused' && this.running) await this.running;
    if (this.state.status !== 'paused') throw new WorkflowGraphError('resume_unavailable');
    this.state.status = 'running'; await this.checkpoint();
  }
  /** Stop this executor during host shutdown, retaining durable running intents for reconciliation. */
  detach(): void { this.detached = true; this.wake?.(); for (const active of this.active.values()) active.controller.abort(); }
  async retry(nodeId: string): Promise<void> {
    const blocker = this.active.size ? 'retry_running' : workflowGraphRetryBlocker(this.state, nodeId);
    if (blocker) throw new WorkflowGraphError(blocker);
    const affected = workflowGraphDependents(this.state, nodeId);
    const failedPath = workflowGraphDependents(this.state, nodeId, true);
    for (const id of affected) {
      const downstream = this.state.nodes[id];
      if (downstream.status === 'failed' && failedPath.has(id)) downstream.retryRequired = true;
      else if (downstream.status !== 'blocked' && downstream.status !== 'skipped') continue;
      this.resetNode(downstream);
    }
    const node = this.state.nodes[nodeId];
    delete node.retryRequired;
    this.resetNode(node);
    this.state.status = 'running'; this.event('node.retry-requested', nodeId); await this.checkpoint();
  }
  private resetNode(node: WorkflowGraphNodeInstance): void {
    node.status = 'pending'; delete node.error; delete node.errorCode; delete node.endedAt;
  }
  async cancel(): Promise<void> {
    if (['succeeded', 'failed', 'cancelled'].includes(this.state.status) && !this.active.size) return;
    // Persist cancellation intent before asking external resources to stop.
    this.state.status = 'cancelled'; this.event('run.cancel-requested'); await this.checkpoint();
    this.wake?.();
    const results = await Promise.allSettled([...this.active].map(async ([id, active]) => {
      active.controller.abort();
      await this.deps.cancelAgent?.(this.state.definition.nodes.find(n => n.id === id)!, active.context);
    }));
    for (const state of Object.values(this.state.nodes)) if (!isGraphNodeTerminal(state.status)) {
      this.setNode(state.id, 'cancelled');
      const attempt = state.attempts.at(-1); if (attempt?.status === 'running') { attempt.status = 'cancelled'; attempt.endedAt = this.now(); }
    }
    for (const result of results) if (result.status === 'rejected') this.event('cancel.failed', undefined, String(result.reason));
    this.event('run.cancelled'); await this.checkpoint();
  }
  async expire(): Promise<void> {
    if (this.cancelled() || ['failed', 'succeeded'].includes(this.state.status)) return;
    await this.cancel();
    this.state.status = 'failed'; this.event('run.budget-exceeded'); await this.checkpoint();
  }
  run(): Promise<WorkflowGraphSnapshot> {
    if (this.running) return this.running;
    this.running = this.drive().finally(() => { this.running = undefined; }); return this.running;
  }
  private edgeSelected(edge: WorkflowGraphDefinition['edges'][number]): boolean {
    return graphEdgeSelected(edge, this.state.nodes[edge.from]);
  }
  private approvalExcludesSuccessEdge(edge: WorkflowGraphDefinition['edges'][number]): boolean {
    const source = this.state.nodes[edge.from];
    return (edge.when ?? 'success') === 'success' && source.status === 'failed' && source.errorCode === 'approval_rejected' &&
      this.state.definition.nodes.some(node => node.id === edge.from && node.type === 'approval') &&
      this.state.definition.edges.some(branch => branch.from === edge.from && branch.when === 'failure' && this.edgeSelected(branch));
  }
  private failureHandled(nodeId: string): boolean {
    return this.state.definition.edges.some(edge => {
      if (edge.from !== nodeId || this.state.nodes[edge.to].status !== 'succeeded') return false;
      if ((edge.when === 'failure' || edge.when === 'always') && this.edgeSelected(edge)) return true;
      const target = this.state.definition.nodes.find(node => node.id === edge.to);
      return target?.type === 'join' && target.config?.policy !== 'all-success' && !this.approvalExcludesSuccessEdge(edge);
    });
  }
  private readiness(node: WorkflowGraphNode): 'ready' | 'wait' | 'skip' | 'blocked' {
    const incoming = this.state.definition.edges.filter(edge => edge.to === node.id);
    if (!incoming.length) return 'ready';
    // With an explicit rejection route, declining is a branch choice. Expiry,
    // execution errors and cancellation still count as missing deliveries.
    const edges = incoming.filter(edge => !this.approvalExcludesSuccessEdge(edge));
    if (!edges.length) return 'skip';
    if (node.type === 'join') {
      const parents = [...new Set(edges.map(edge => edge.from))].filter(id => this.state.nodes[id].status !== 'skipped');
      const pending = parents.filter(id => !isGraphNodeTerminal(this.state.nodes[id].status));
      const included = parents.filter(id => pending.includes(id) || edges.some(edge => edge.from === id &&
        (this.edgeSelected(edge) || (!edge.condition && (edge.when === 'success' || !edge.when) &&
        ['failed', 'cancelled'].includes(this.state.nodes[id].status)))));
      const successes = included.filter(id => this.state.nodes[id].status === 'succeeded').length;
      const policy = node.config!.policy;
      // Only deliberate branch exclusions lower a quorum. A failed or cancelled
      // lane with an unavailable payload cannot prove that it was excluded.
      const candidates = policy === 'quorum' ? parents.filter(id => included.includes(id) ||
        ['failed', 'cancelled'].includes(this.state.nodes[id].status)).length : included.length;
      if (!candidates) return 'skip';
      const required = policy === 'first-success' ? 1 : policy === 'quorum' ? Math.min(node.config!.quorum!, candidates) : included.length;
      if (policy === 'all-settled') return pending.length === 0 ? 'ready' : 'wait';
      if (successes >= required) return 'ready';
      if (successes + pending.length < required) return 'blocked';
      return 'wait';
    }
    if (edges.some(e => !isGraphNodeTerminal(this.state.nodes[e.from].status))) return 'wait';
    // Non-join merges include only selected branches; unselected branches are skipped.
    if (edges.some(e => this.edgeSelected(e)) && edges.every(e => this.edgeSelected(e) || this.state.nodes[e.from].status === 'skipped' || !!e.condition || this.state.definition.nodes.find(n => n.id === e.from)?.type === 'condition')) return 'ready';
    if (edges.some(e => ['failed', 'cancelled'].includes(this.state.nodes[e.from].status) && e.when !== 'failure' && e.when !== 'always')) return 'blocked';
    return 'skip';
  }
  private prioritizeReadyWorkers(ready: WorkflowGraphNode[]): WorkflowGraphNode[] {
    const coordinators = new Set(this.state.definition.roles?.filter(role => role.coordinator === true).map(role => role.id));
    if (!coordinators.size) return ready;
    const priority = (node: WorkflowGraphNode) => Number(node.roleId !== undefined && coordinators.has(node.roleId));
    const workers = ready.filter(isWorker).sort((a, b) => priority(b) - priority(a));
    let worker = 0;
    // Preserve the positions of ready native nodes and definition order within each Worker priority.
    return ready.map(node => isWorker(node) ? workers[worker++] : node);
  }
  private async drive(): Promise<WorkflowGraphSnapshot> {
    for (const node of this.state.definition.nodes) {
      if (this.state.nodes[node.id].status === 'succeeded') await this.deliverSucceeded(node, this.state.nodes[node.id]);
    }
    if (['succeeded', 'failed', 'cancelled', 'paused'].includes(this.state.status)) return this.snapshot;
    this.state.status = 'running'; await this.checkpoint();
    while (!this.detached && (this.state.status === 'running' || this.state.status === 'waiting-input')) {
      if (this.now() - this.state.startedAt > this.state.definition.budget.maxDurationMs) { await this.expire(); break; }
      let changed = false;
      const resumed: WorkflowGraphNode[] = [];
      const ready: WorkflowGraphNode[] = [];
      for (const node of this.state.definition.nodes) {
        const state = this.state.nodes[node.id];
        if (this.active.has(node.id) || isGraphNodeTerminal(state.status) || state.status === 'blocked') continue;
        if (state.status === 'running' || state.status === 'waiting-input') { resumed.push(node); continue; }
        const readiness = this.readiness(node);
        if (readiness === 'skip' || readiness === 'blocked') {
          const error = readiness === 'blocked' ? new WorkflowGraphError('dependency_unsatisfied') : undefined;
          this.setNode(node.id, readiness === 'skip' ? 'skipped' : 'blocked', error?.message, error?.code);
          if (readiness === 'blocked') this.event('node.dependency-blocked', node.id,
            this.state.definition.edges.filter(edge => edge.to === node.id).map(edge => `${edge.from}=${this.state.nodes[edge.from].status}`).join(', '));
          changed = true; continue;
        }
        if (readiness === 'ready') {
          if (state.retryRequired) {
            // A failed descendant may now be skipped. If still selected, a
            // prior attempt (including possible side effects) must be retried explicitly.
            const attempt = state.attempts.at(-1);
            this.setNode(node.id, 'failed', attempt?.error, attempt?.errorCode);
            changed = true;
          } else ready.push(node);
        }
      }
      // Reconcile durable in-flight attempts before choosing between new Workers.
      for (const node of [...resumed, ...this.prioritizeReadyWorkers(ready)]) {
        if (this.active.size >= this.state.definition.budget.maxConcurrency) break;
        if (['approval', 'decision'].includes(node.type) && [...this.active.keys()].some(id => ['approval', 'decision'].includes(this.state.definition.nodes.find(n => n.id === id)!.type))) continue;
        const state = this.state.nodes[node.id];
        const controller = new AbortController();
        const last = state.attempts.at(-1);
        const resuming = last?.status === 'running';
        const attempt = resuming ? last : { id: `${node.id}:${state.attempts.length + 1}`, creationKey: `${this.state.runId}:${node.id}:${state.attempts.length + 1}`, startedAt: this.now(), status: 'running' as const };
        if (!resuming) { this.event('node.ready', node.id); state.attempts.push(attempt); }
        state.startedAt ??= this.now(); this.setNode(node.id, ['approval', 'decision'].includes(node.type) ? 'waiting-input' : 'running');
        const context: WorkflowGraphExecutionContext = { runId: this.state.runId, nodeId: node.id, attemptId: attempt.id, creationKey: attempt.creationKey, input: this.state.input, revision: this.state.revision,
          outputs: Object.fromEntries(Object.values(this.state.nodes).filter(s => s.status === 'succeeded').map(s => [s.id, s.output])), signal: controller.signal, resuming,
          associateSession: async sessionId => {
            if (controller.signal.aborted || this.detached) throw new WorkflowGraphError('execution_inactive');
            if (attempt.sessionIds?.includes(sessionId)) return;
            attempt.sessionId = sessionId;
            attempt.sessionIds = [...attempt.sessionIds ?? [], sessionId];
            this.event('node.session-associated', node.id);
            await this.checkpoint();
          } };
        // Put the promise in active synchronously; dispatch waits for its durable intent.
        const promise = this.execute(node, state, context).finally(() => this.active.delete(node.id));
        // A persistence failure can reject while drive is itself checkpointing.
        // Observe immediately; drive still propagates the same storage failure.
        void promise.catch(() => {});
        this.active.set(node.id, { promise, controller, context }); changed = true;
      }
      if (changed) await this.checkpoint();
      if (this.dispatchStopped()) break;
      if (this.active.size) {
        const pending = [...this.active.values()].map(a => a.promise);
        if (!this.dispatchStopped()) this.state.status = [...this.active.keys()].every(id => this.state.nodes[id].status === 'waiting-input') ? 'waiting-input' : 'running';
        await this.checkpoint();
        if (this.dispatchStopped()) break;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const remaining = Math.max(1, this.state.definition.budget.maxDurationMs - (this.now() - this.state.startedAt) + 1);
          await Promise.race([...pending, new Promise<void>(resolve => { timer = setTimeout(resolve, remaining); }), new Promise<void>(resolve => { this.wake = resolve; })]);
        } finally { if (timer) clearTimeout(timer); this.wake = undefined; }
        continue;
      }
      if (this.dispatchStopped()) break;
      if (changed) continue;
      const states = Object.values(this.state.nodes);
      const unhandledFailure = states.some(state => state.status === 'failed' && !this.failureHandled(state.id));
      this.state.status = states.some(s => s.status === 'blocked') ? 'blocked' : unhandledFailure ? 'failed'
        : states.every(s => isGraphNodeTerminal(s.status)) ? 'succeeded' : 'blocked';
      this.event(`run.${this.state.status}`, undefined, this.state.status === 'blocked'
        ? states.filter(state => !isGraphNodeTerminal(state.status) || state.status === 'blocked').map(state => `${state.id}=${state.status}`).join(', ')
        : undefined); await this.checkpoint(); break;
    }
    return this.snapshot;
  }
  private async execute(node: WorkflowGraphNode, state: WorkflowGraphNodeInstance, context: WorkflowGraphExecutionContext): Promise<void> {
    try {
      await this.checkpoint();
      if (context.signal.aborted || this.state.status === 'cancelled') return;
      node = resolveWorkflowGraphNode(node, { input: context.input, outputs: context.outputs });
      let output: unknown;
      if (node.type === 'agent') output = await this.deps.executeAgent(node, context);
      else if (node.type === 'condition') {
        const source = { input: context.input, outputs: context.outputs };
        if (graphValueAt(source, node.config!.predicate!.path) === undefined) throw new WorkflowGraphError('condition_input_missing');
        output = { matched: graphPredicateMatches(source, node.config!.predicate!) };
        const branches = this.state.definition.edges.filter(edge => edge.from === node.id);
        if (branches.length && !branches.some(edge => edge.when !== 'failure' && (!edge.condition || graphPredicateMatches(output, edge.condition)))) {
          state.output = output;
          throw new WorkflowGraphError('condition_no_match');
        }
      }
      else if (node.type === 'approval') {
        const answer = await this.deps.ask(node, context);
        this.event('approval.answered', node.id, answer === true ? 'approved' : answer === false ? 'rejected' : 'answered');
        if (node.config?.expiresAfterMs && this.now() - state.attempts.at(-1)!.startedAt >= node.config.expiresAfterMs) throw new WorkflowGraphError('approval_expired');
        output = answer;
        if (answer === false || (answer && typeof answer === 'object' && (answer as { approved?: boolean }).approved === false)) {
          state.output = answer;
          state.attempts.at(-1)!.output = answer;
          throw new WorkflowGraphError('approval_rejected');
        }
      } else if (node.type === 'join') {
        output = Object.fromEntries(this.state.definition.edges.filter(e => e.to === node.id).map(e => [e.from, this.state.nodes[e.from].output ?? null]));
        if (node.config?.cancelRemaining) {
          for (const edge of this.state.definition.edges.filter(e => e.to === node.id)) {
            const sibling = this.state.nodes[edge.from];
            if (!isGraphNodeTerminal(sibling.status)) {
              const active = this.active.get(edge.from); active?.controller.abort();
              if (active) await this.deps.cancelAgent?.(this.state.definition.nodes.find(n => n.id === edge.from)!, active.context);
              this.active.delete(edge.from);
              const attempt = sibling.attempts.at(-1); if (attempt?.status === 'running') { attempt.status = 'cancelled'; attempt.endedAt = this.now(); }
              this.setNode(edge.from, 'cancelled');
            }
          }
        }
      } else if (node.type === 'expansion') {
        if (!this.deps.expand) throw new WorkflowGraphError('expansion_adapter_unavailable');
        const expansion = await this.deps.expand(node, context); await this.commitExpansion(node, expansion); output = { key: expansion.key, revision: this.state.revision };
      } else if (node.type === 'repeat') {
        const outputs: unknown[] = Array.isArray(state.output) ? [...state.output] : [];
        for (let i = outputs.length; i < node.config!.maxIterations!; i++) {
          if (context.signal.aborted) return;
          const round = { ...context, attemptId: `${context.attemptId}:iteration:${i + 1}`, creationKey: `${context.creationKey}:iteration:${i + 1}` };
          const active = this.active.get(node.id);
          if (active) active.context = round;
          const result = await this.deps.executeAgent(node, round);
          outputs.push(result); state.output = outputs; this.event('repeat.iteration', node.id, String(i + 1)); await this.checkpoint();
          if (node.config?.until && graphPredicateMatches(result, node.config.until)) break;
        }
        output = outputs;
      } else {
        if (!this.deps.executeOperation) throw new WorkflowGraphError('operation_adapter_unavailable');
        output = await this.deps.executeOperation(node, context);
      }
      if (context.signal.aborted || this.cancelled() || state.status === 'cancelled') return;
      state.output = output; const attempt = state.attempts.at(-1)!; attempt.output = output; attempt.status = 'succeeded'; attempt.endedAt = this.now();
      this.setNode(node.id, 'succeeded'); await this.checkpoint();
      await this.deliverSucceeded(node, state);
    } catch (error) {
      if (this.storageError) throw this.storageError;
      if (context.signal.aborted || this.state.status === 'cancelled' || state.status === 'cancelled') return;
      const message = error instanceof Error ? error.message : String(error);
      const errorCode = error instanceof WorkflowGraphError ? error.code : undefined;
      const attempt = state.attempts.at(-1)!; attempt.status = 'failed'; attempt.error = message; attempt.endedAt = this.now();
      if (errorCode) attempt.errorCode = errorCode;
      this.setNode(node.id, 'failed', message, errorCode); await this.checkpoint();
    }
  }
  private async deliverSucceeded(node: WorkflowGraphNode, state: WorkflowGraphNodeInstance): Promise<void> {
    if (!isWorker(node) || node.notifyOnCompletion !== true || !this.deps.onNodeSucceeded || this.detached) return;
    try { await this.deps.onNodeSucceeded(node, copy(state)); }
    catch (error) {
      // Delivery failure cannot undo an already committed graph result.
      this.event('node.notification-failed', node.id, error instanceof Error ? error.message : String(error));
      await this.checkpoint();
    }
  }
  async commitExpansion(parent: WorkflowGraphNode, expansion: WorkflowGraphExpansion): Promise<void> {
    const registered = this.state.definition.nodes.find(n => n.id === parent.id);
    if (!registered || registered.type !== 'expansion') throw new WorkflowGraphError('expansion_invalid_node');
    parent = registered;
    if (expansion.nodes.some(node => !['agent', 'condition', 'join', 'approval', 'expansion', 'repeat'].includes(node.type))) throw new WorkflowGraphError('expansion_native_operation');
    const fingerprint = JSON.stringify({ nodes: expansion.nodes, edges: expansion.edges, reason: expansion.reason });
    if (!expansion.key || ['__proto__', 'constructor', 'prototype'].includes(expansion.key)) throw new WorkflowGraphError('expansion_key_required');
    const existing = Object.prototype.hasOwnProperty.call(this.state.expansions, expansion.key) ? this.state.expansions[expansion.key] : undefined;
    if (existing) { if (existing.fingerprint !== fingerprint) throw new WorkflowGraphError('expansion_key_conflict'); return; }
    if (expansion.nodes.some(node => node.routing !== undefined)) throw new WorkflowGraphError('expansion_routing_override');
    if (expansion.nodes.some(node => node.notifyOnCompletion !== undefined)) throw new WorkflowGraphError('expansion_invalid_definition', 'Untrusted expansion cannot introduce completion notification overrides');
    if (expansion.expectedRevision !== this.state.revision) throw new WorkflowGraphError('expansion_revision_conflict');
    if (Object.keys(this.state.expansions).length >= this.state.definition.budget.maxExpansions || expansion.nodes.length > (parent.config?.maxNodes ?? 0)) throw new WorkflowGraphError('expansion_budget_exceeded');
    const depth = (this.state.nodes[parent.id]?.expansionDepth ?? 0) + 1;
    if (depth > Math.min(this.state.definition.budget.maxDepth ?? 3, parent.config?.maxDepth ?? 3)) throw new WorkflowGraphError('expansion_depth_exceeded');
    const newIds = new Set(expansion.nodes.map(n => n.id));
    if (expansion.edges.some(e => !newIds.has(e.to))) throw new WorkflowGraphError('expansion_existing_dependencies');
    const entries = expansion.nodes.filter(node => !expansion.edges.some(edge => edge.to === node.id))
      .map(node => ({ from: parent.id, to: node.id }));
    const definition = { ...this.state.definition, nodes: [...this.state.definition.nodes, ...expansion.nodes],
      edges: [...this.state.definition.edges, ...expansion.edges, ...entries] };
    try { assertWorkflowGraph(definition, this.state.nodes); }
    catch (error) { throw new WorkflowGraphError('expansion_invalid_definition', error instanceof Error ? error.message : String(error)); }
    this.state.definition = definition; this.state.revision++;
    for (const node of expansion.nodes) this.state.nodes[node.id] = { id: node.id, status: 'pending', attempts: [], expansionDepth: depth };
    this.state.expansions[expansion.key] = { fingerprint, revision: this.state.revision };
    this.event('graph.expanded', parent.id, expansion.reason); await this.checkpoint();
  }
}
