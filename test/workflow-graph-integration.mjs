/** Production WorkflowRuntime graph paths with isolated fixture directories, no model/provider or private user data. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-graph-runtime-'));
const runtimes = [];
const until = async (predicate, label) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { const result = predicate(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error(`Timed out: ${label}`);
};
try {
  const compile = createSharedCompiler(repo, tmp);
  const { WorkflowRuntime } = await import(pathToFileURL(compile('main/workflow/runtime.ts')).href);
  const { loadWorkflow, readRunRecord, workflowRunsDir, workflowsDir, writeRunRecord } = await import(pathToFileURL(compile('main/workflow/store.ts')).href);
  const { createWorkflowGraphTemplate, WORKFLOW_GRAPH_TEMPLATES } = await import(pathToFileURL(compile('shared/workflowGraphTemplates.ts')).href);
  const roots = { ws: path.join(tmp, 'ws'), foreign: path.join(tmp, 'foreign') };
  Object.values(roots).forEach(root => fs.mkdirSync(root, { recursive: true }));
  const writeGraph = (definition) => {
    const directory = path.join(workflowsDir(roots.ws), definition.id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'graph.json'), JSON.stringify(definition));
    const loaded = loadWorkflow(roots.ws, definition.id);
    assert.deepEqual(loaded.graph?.definition, definition, 'host discovers the graph file written by an author');
    return loaded.fingerprint;
  };
  const proposal = { key: 'discovered-1', expectedRevision: 0, reason: 'Discovered one bounded child',
    nodes: [{ id: 'child', name: 'Child', type: 'agent', task: 'Perform bounded child task', isolate: true }], edges: [{ from: 'expand', to: 'child' }] };
  const state = { delegates: [], tools: [], stopped: [], events: [], sessions: new Map(), waits: new Map(), statusChecks: [], trust: [], hold: false, fail: false, holdTool: false, delivered: [] };
  const ownerOf = sessionId => state.sessions.get(sessionId)?.owner;
  const finishWorker = (sessionId, phase = 'done', assistantMessageId) => {
    const session = state.sessions.get(sessionId);
    session.phase = phase;
    if (assistantMessageId) session.turnOutcomes.set(assistantMessageId, phase === 'done' ? 'completed' : 'failed');
    runtime.onEvent(session.ws, { kind: 'phase', sessionId, trigger: phase, detail: 'Fixture Worker ended' });
  };
  const deps = {
    workspaceIds: () => Object.keys(roots), workspaceRoot: ws => roots[ws], emit: (ws, event) => state.events.push(event),
    delegate: async (ws, input) => {
      const previous = [...state.sessions].find(([, record]) => record.creationKey === input.creationKey);
      if (previous) return { sessionId: previous[0], taskId: input.creationKey };
      const sessionId = `session-${state.sessions.size + 1}`;
      const owner = { workspaceId: ws, sessionId, runId: input.runId, nodeId: input.nodeId, attemptId: input.attemptId, creationKey: input.creationKey };
      state.delegates.push({ ws, ...input });
      const session = { ws, owner, creationKey: input.creationKey, phase: 'working', turnOutcomes: new Map(), text: JSON.stringify({ decoy: true }) };
      state.sessions.set(sessionId, session);
      if (!state.hold && !state.fail) {
        await runtime.submitWorkerOutput(owner, { output: proposal, summary: 'Fixture Worker published a proposal' });
      }
      if (!state.hold) session.phase = state.fail ? 'error' : 'done';
      return { sessionId, taskId: input.creationKey };
    },
    sessionPhase: (ws, id) => { const session = state.sessions.get(id); return session?.ws === ws ? session.phase : undefined; },
    workerExecutionStatus: (ws, id, assistantMessageId) => {
      const session = state.sessions.get(id);
      if (session?.ws !== ws) return undefined;
      const status = assistantMessageId ? session.turnOutcomes.get(assistantMessageId) ?? 'running'
        : session.phase === 'done' ? 'completed' : session.phase === 'error' ? 'failed' : 'running';
      if (assistantMessageId) state.statusChecks.push({ assistantMessageId, status });
      return { status };
    },
    workerWaitState: (ws, id, waitId) => {
      const wait = state.waits.get(waitId);
      return wait?.ws === ws && wait.sessionId === id ? wait.state : undefined;
    },
    cancelWorkerWait: (ws, id, waitId) => {
      const wait = state.waits.get(waitId);
      if (wait?.ws === ws && wait.sessionId === id && wait.state !== 'consumed') wait.state = 'cancelled';
    },
    onWorkerDelivered: async info => {
      const saved = readRunRecord(roots[info.workspaceId], info.runId);
      assert.equal(saved.graph.nodes[info.nodeId].status, 'succeeded', 'notification follows the durable success checkpoint');
      state.delivered.push(info);
    },
    sessionResult: (ws, id) => { const session = state.sessions.get(id); return session?.ws === ws ? { text: session.text } : null; },
    stopGraphWorker: async (ws, id) => { assert.equal(state.sessions.get(id)?.ws, ws); state.stopped.push(id); },
    executeTool: async (ws, name, args, signal) => {
      state.tools.push({ ws, name, args });
      if (state.holdTool) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      return { ok: true, result: args };
    },
    ensureTrusted: async (ws, loaded) => { state.trust.push({ ws, fingerprint: loaded.fingerprint }); return { source: 'existing-trust', fingerprint: loaded.fingerprint }; },
    trustState: () => 'trusted', setInterval: () => 0, clearInterval: () => {}
  };
  let runtime = new WorkflowRuntime(deps);
  runtimes.push(runtime);
  const details = runId => runtime.runDetails('ws', runId)?.run;
  const ended = async runId => until(() => { const run = details(runId); return run && ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status) && run; }, `run ${runId} terminal`);
  let immutableRun, immutableDefinition, immutableVersion;
  for (const architecture of WORKFLOW_GRAPH_TEMPLATES) {
    const name = `graph-${architecture}`;
    const definition = createWorkflowGraphTemplate(architecture, name);
    const versionId = writeGraph(definition);
    const run = await runtime.startRun('ws', name, { objective: 'Verify runtime integration', requiresApproval: false, expansion: proposal });
    const result = await ended(run.runId);
    assert.equal(result.status, 'completed', `${architecture}: ${result.error ?? ''}`);
    assert.equal(result.graph.definition.architecture, architecture);
    assert.equal(result.graphVersionId, versionId);
    assert.ok(runtime.navigation('ws').runs.some(item => item.runId === run.runId));
    for (const sessionId of result.sessions ?? []) assert.equal(runtime.navigation('ws').sessionOwners[sessionId], run.runId);
    assert.ok(result.graph.events.length > 0);
    assert.equal(runtime.runDetails('foreign', run.runId), null);
    if (architecture === 'team') {
      const publicRun = runtime.get('ws', run.runId, 0);
      const worker = result.graph.nodes.coordinate.attempts[0];
      assert.equal(publicRun.graphId, name);
      assert.equal(publicRun.graphArchitecture, 'team');
      assert.deepEqual(publicRun.graphNodes.coordinate, { name: 'coordinate', type: 'agent', status: 'succeeded',
        sessionIds: [worker.sessionId], roleId: 'coordinator', roleName: 'Coordinator', coordinator: true, groupId: 'team' });
      assert.deepEqual(publicRun.result.coordinate, result.result.coordinate, 'role metadata is separate from existing node outputs');
      const focused = runtime.get('ws', run.runId, 0, 'coordinate');
      assert.deepEqual(Object.keys(focused.graphNodes), ['coordinate']);
      assert.deepEqual(Object.keys(focused.result), ['coordinate']);
      assert.throws(() => runtime.get('ws', run.runId, 0, 'missing'), /missing/);
      assert.deepEqual(runtime.workflowSessionOrigin('ws', run.runId, worker.sessionId),
        { graphId: name, nodeId: 'coordinate', roleId: 'coordinator', attemptId: worker.id });
      assert.equal(runtime.workflowSessionOrigin('foreign', run.runId, worker.sessionId), undefined);
      assert.equal(runtime.workflowSessionOrigin('ws', run.runId, 'unrelated'), undefined);
    }
    if (architecture === 'dynamic') assert.equal(result.graph.nodes.child.status, 'succeeded');
    if (architecture === 'single') { immutableRun = run.runId; immutableDefinition = definition; immutableVersion = versionId; }
  }
  // An AI author can replace a definition without mutating an already-bound run.
  const updated = JSON.parse(JSON.stringify(immutableDefinition)); updated.nodes[0].task = 'A changed task for future runs';
  assert.notEqual(writeGraph(updated), immutableVersion);
  assert.equal(details(immutableRun).graph.definition.nodes[0].task, immutableDefinition.nodes[0].task);

  const approvalDef = createWorkflowGraphTemplate('graph', 'graph-approval');
  approvalDef.nodes.find(node => node.type === 'approval').config.options = ['再想想', '批准'];
  writeGraph(approvalDef);
  const approvalRun = await runtime.startRun('ws', approvalDef.id, { objective: 'Requires a bound decision', requiresApproval: true });
  const waiting = await until(() => details(approvalRun.runId)?.pendingAsk && details(approvalRun.runId), 'approval ask');
  const askId = waiting.pendingAsk.askId;
  assert.throws(() => runtime.answerHuman('foreign', approvalRun.runId, askId, true));
  assert.throws(() => runtime.answerHuman('ws', approvalRun.runId, 'stale-ask', true));
  assert.throws(() => runtime.answerHuman('ws', approvalRun.runId, askId, 'unrecognized decision'), /批准|拒绝/);
  assert.throws(() => runtime.answerHuman('ws', approvalRun.runId, askId, '再想想'), /批准|拒绝/);
  assert.throws(() => runtime.answerHuman('ws', approvalRun.runId, askId, { approved: true }), /批准|拒绝/);
  assert.equal(details(approvalRun.runId).pendingAsk.askId, askId, 'invalid answers must leave the same decision pending');
  runtime.answerHuman('ws', approvalRun.runId, askId, waiting.pendingAsk.options.find(label => label === '批准' || label === 'Approve'));
  assert.equal((await ended(approvalRun.runId)).status, 'completed');
  assert.equal(details(approvalRun.runId).graph.nodes.approve.status, 'succeeded');

  const rejectionDefinition = { ...approvalDef, id: 'graph-rejection', architecture: 'single', inputs: [],
    nodes: [approvalDef.nodes.find(node => node.type === 'approval')], edges: [] };
  writeGraph(rejectionDefinition);
  const rejectedApproval = await runtime.startRun('ws', rejectionDefinition.id, {});
  const rejectedAsk = await until(() => details(rejectedApproval.runId)?.pendingAsk, 'approval to reject');
  runtime.answerHuman('ws', rejectedApproval.runId, rejectedAsk.askId, false);
  await ended(rejectedApproval.runId);
  assert.equal(details(rejectedApproval.runId).graph.nodes.approve.errorCode, 'approval_rejected');

  const handledRejection = await runtime.startRun('ws', approvalDef.id, { objective: 'Take the documented rejection path', requiresApproval: true });
  const handledAsk = await until(() => details(handledRejection.runId)?.pendingAsk, 'approval with a defined rejection path');
  runtime.answerHuman('ws', handledRejection.runId, handledAsk.askId, false);
  const rejectionOutcome = await ended(handledRejection.runId);
  assert.equal(rejectionOutcome.status, 'completed');
  assert.equal(rejectionOutcome.graph.nodes.execute.status, 'skipped');
  assert.equal(rejectionOutcome.graph.nodes.declined.status, 'succeeded');

  const legacyApproval = await runtime.startRun('ws', approvalDef.id, { objective: 'Interpret restored labels by intent', requiresApproval: true });
  const legacyAsk = await until(() => details(legacyApproval.runId)?.pendingAsk, 'legacy approval before checkpoint');
  await runtime.shutdown();
  const legacyApprovalRecord = readRunRecord(roots.ws, legacyApproval.runId);
  legacyApprovalRecord.pendingAsk.options = ['拒绝', '批准'];
  writeRunRecord(roots.ws, legacyApprovalRecord);
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  await until(() => state.events.filter(event => event.runId === legacyApproval.runId && event.trigger === 'ask_human').length === 2,
    'restored approval reattaches to the same ask');
  assert.equal(details(legacyApproval.runId).pendingAsk.askId, legacyAsk.askId);
  runtime.answerHuman('ws', legacyApproval.runId, legacyAsk.askId, '批准');
  assert.equal((await ended(legacyApproval.runId)).graph.nodes.approve.status, 'succeeded');

  // Pause/resume operates on the Run immediately and does not launch its dependency tail early.
  state.hold = true;
  const sequence = createWorkflowGraphTemplate('sequential', 'graph-pause');
  writeGraph(sequence);
  const pausedRun = await runtime.startRun('ws', sequence.id, { objective: 'Pause before downstream dispatch' });
  await until(() => details(pausedRun.runId)?.graph.nodes.plan.attempts[0]?.sessionId, 'first Worker binding');
  await runtime.graphControl('ws', pausedRun.runId, 'pause', {});
  assert.equal(details(pausedRun.runId).graph.status, 'paused');
  assert.equal(details(pausedRun.runId).graph.nodes.implement.status, 'pending');
  await assert.rejects(Promise.resolve().then(() => runtime.graphControl('foreign', pausedRun.runId, 'resume', {})));
  for (const [sessionId, session] of state.sessions) if (session.phase === 'working') {
    await runtime.submitWorkerOutput(session.owner, { output: proposal });
    finishWorker(sessionId);
  }
  await until(() => details(pausedRun.runId)?.graph.nodes.plan.status === 'succeeded', 'in-flight Worker publishes while paused');
  assert.equal(details(pausedRun.runId).graph.nodes.implement.status, 'pending');
  state.hold = false;
  await runtime.graphControl('ws', pausedRun.runId, 'resume', {});
  assert.equal((await ended(pausedRun.runId)).status, 'completed');

  // Graph cancellation stops work without asking the legacy archive/delete path to destroy evidence.
  state.hold = true;
  const cancelDef = createWorkflowGraphTemplate('single', 'graph-cancel');
  writeGraph(cancelDef);
  const cancelRun = await runtime.startRun('ws', cancelDef.id, { objective: 'Cancel and preserve Worker history' });
  const cancelledSession = await until(() => details(cancelRun.runId)?.graph.nodes.execute.attempts[0]?.sessionId, 'cancellation Worker');
  await runtime.submitWorkerOutput(ownerOf(cancelledSession), { output: { staged: true } });
  await runtime.graphControl('ws', cancelRun.runId, 'cancel', {});
  const cancelled = await ended(cancelRun.runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.graph.nodes.execute.output, undefined, 'a submitted output is not published after cancellation');
  await assert.rejects(async () => runtime.submitWorkerOutput(ownerOf(cancelledSession), { output: { late: true } }));
  assert.equal(state.tools.some(tool => ['sessions.delete', 'sessions.setArchived'].includes(tool.name)), false);
  assert.ok(state.stopped.length > 0);

  // A known failed Worker settles the first attempt; user retry gets a new stable creation key.
  state.hold = false; state.fail = true;
  const retryDef = createWorkflowGraphTemplate('single', 'graph-retry');
  writeGraph(retryDef);
  const retryRun = await runtime.startRun('ws', retryDef.id, { objective: 'Retry known-safe failed work' });
  const failed = await ended(retryRun.runId);
  assert.equal(failed.status, 'failed'); assert.equal(failed.graph.nodes.execute.attempts[0].status, 'failed');
  const firstKey = failed.graph.nodes.execute.attempts[0].creationKey;
  state.fail = false;
  await runtime.graphControl('ws', retryRun.runId, 'retry', { nodeId: 'execute', revision: failed.graph.revision });
  const retried = await until(() => { const run = details(retryRun.runId); return run?.status === 'completed' && run; }, 'retry completion');
  assert.equal(retried.graph.nodes.execute.attempts.length, 2);
  assert.notEqual(retried.graph.nodes.execute.attempts[1].creationKey, firstKey);
  assert.equal(retried.graph.nodes.execute.attempts[0].status, 'failed');

  state.fail = true;
  const exhaustedGraph = createWorkflowGraphTemplate('single', 'graph-retry-exhausted');
  exhaustedGraph.nodes[0].config = { maxAttempts: 1 };
  writeGraph(exhaustedGraph);
  const exhaustedRun = await runtime.startRun('ws', exhaustedGraph.id, { objective: 'Reject retry without changing history' });
  const exhausted = await ended(exhaustedRun.runId);
  const exhaustedFile = path.join(workflowRunsDir(roots.ws), `${exhaustedRun.runId}.json`);
  const preserved = fs.readFileSync(exhaustedFile, 'utf8');
  await assert.rejects(runtime.graphControl('ws', exhaustedRun.runId, 'retry', { nodeId: 'execute', revision: exhausted.graph.revision }),
    { code: 'retry_attempt_limit' });
  assert.equal(fs.readFileSync(exhaustedFile, 'utf8'), preserved);
  state.fail = false;

  // Restart preserves the committed dispatch and reconciles its session instead of creating another Worker.
  state.hold = true;
  const restartDef = createWorkflowGraphTemplate('sequential', 'graph-restart');
  writeGraph(restartDef);
  const restartRun = await runtime.startRun('ws', restartDef.id, { objective: 'Resume the exact in-flight attempt' });
  const before = await until(() => details(restartRun.runId)?.graph.nodes.plan.attempts[0]?.sessionId && details(restartRun.runId), 'restart Worker bound');
  const attemptBefore = before.graph.nodes.plan.attempts[0];
  const restartOwner = ownerOf(attemptBefore.sessionId);
  const restartSubmission = { output: { durable: true }, summary: 'Saved before shutdown' };
  const persistedReceipt = await runtime.submitWorkerOutput(restartOwner, restartSubmission);
  const delegatesBefore = state.delegates.length;
  await runtime.shutdown();
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  const resumed = await until(() => details(restartRun.runId)?.graph.nodes.plan.attempts[0]?.sessionId && details(restartRun.runId), 'restored Worker binding');
  assert.equal(resumed.graph.nodes.plan.attempts[0].creationKey, attemptBefore.creationKey);
  assert.equal(resumed.graph.nodes.plan.attempts[0].sessionId, attemptBefore.sessionId);
  assert.equal(state.delegates.length, delegatesBefore, 'restart cannot dispatch a duplicate in-flight Worker');
  assert.deepEqual(await runtime.submitWorkerOutput(restartOwner, restartSubmission), persistedReceipt, 'a lost acknowledgement is replayed from the durable record');
  state.hold = false;
  finishWorker(attemptBefore.sessionId);
  const restarted = await ended(restartRun.runId);
  assert.equal(restarted.status, 'completed'); assert.equal(restarted.graph.nodes.plan.attempts.length, 1);
  assert.deepEqual(restarted.graph.nodes.plan.output, restartSubmission.output);
  assert.equal(state.delegates.length, delegatesBefore + 2, 'only the two never-started downstream Workers are new');

  // Approval expiry revokes the decision; a late answer cannot revive the failed candidate.
  const expires = createWorkflowGraphTemplate('graph', 'graph-expiry');
  expires.nodes.find(node => node.type === 'approval').config.expiresAfterMs = 35;
  writeGraph(expires);
  const expiresRun = await runtime.startRun('ws', expires.id, { objective: 'Expire an unanswered candidate', requiresApproval: true });
  const expiringAsk = await until(() => details(expiresRun.runId)?.pendingAsk, 'expiring approval');
  await until(() => details(expiresRun.runId)?.graph.nodes.approve.status === 'failed', 'approval expiry');
  assert.equal(details(expiresRun.runId).graph.nodes.approve.errorCode, 'approval_expired');
  assert.throws(() => runtime.answerHuman('ws', expiresRun.runId, expiringAsk.askId, true));
  assert.notEqual(details(expiresRun.runId).graph.nodes.execute.status, 'succeeded');

  const nativeGraph = (id, nodes, edges = []) => ({
    version: 'graph.v1', id, name: id, architecture: 'graph', nodes, edges,
    budget: { maxNodes: 12, maxConcurrency: 2, maxDurationMs: 30000, maxExpansions: 0 }
  });
  const deliveryAgent = id => ({ id, name: id, task: `Execute ${id} with the assigned evidence`, type: 'agent', isolate: false });
  const deliveryGraph = nativeGraph('graph-explicit-delivery', ['producer', 'sibling', 'consumer'].map(deliveryAgent), [
    { from: 'producer', to: 'consumer', condition: { path: 'verdict', equals: 'proceed' } }
  ]);
  deliveryGraph.inputs = [{ name: 'objective', type: 'string' }];
  writeGraph(deliveryGraph);
  state.hold = true;
  const deliveryRun = await runtime.startRun('ws', deliveryGraph.id, { objective: 'Verify explicit delivery' });
  const nodeSession = (runId, nodeId) => until(() => details(runId)?.graph.nodes[nodeId].attempts[0]?.sessionId, `${nodeId} session binding`);
  const producerSession = await nodeSession(deliveryRun.runId, 'producer');
  const siblingSession = await nodeSession(deliveryRun.runId, 'sibling');
  const firstProducerTurn = 'fixture-producer-assistant';
  const producer = { ...ownerOf(producerSession), assistantMessageId: firstProducerTurn };
  const sibling = ownerOf(siblingSession);
  assert.equal(readRunRecord(roots.ws, deliveryRun.runId).workerOutputProtocol, 'explicit-v1');
  const producerOutput = { verdict: 'proceed', evidence: ''.padStart(29_000, '📘').concat('producer-only-sentinel') };
  const submission = { output: producerOutput, summary: 'Reviewed primary evidence' };
  await assert.rejects(async () => runtime.submitWorkerOutput({ ...producer, sessionId: siblingSession }, submission));
  await assert.rejects(async () => runtime.submitWorkerOutput({ ...producer, workspaceId: 'foreign' }, submission));
  await assert.rejects(async () => runtime.submitWorkerOutput({ ...producer, attemptId: 'producer:old-attempt' }, submission));
  const [firstReceipt, duplicateReceipt] = await Promise.all([runtime.submitWorkerOutput(producer, submission), runtime.submitWorkerOutput(producer, submission)]);
  assert.equal(firstReceipt.ok, true);
  assert.deepEqual(duplicateReceipt, firstReceipt);
  assert.deepEqual(await runtime.submitWorkerOutput(producer, {
    output: { evidence: producerOutput.evidence, verdict: producerOutput.verdict }, summary: 'Edited while retrying the same JSON'
  }), firstReceipt, 'summary changes do not replace the first durable publication or receipt');
  await assert.rejects(async () => runtime.submitWorkerOutput(producer, { output: { verdict: 'deny' } }));
  assert.equal(details(deliveryRun.runId).graph.nodes.producer.output, undefined, 'submitted data is staged while the Worker is still running');
  assert.equal(details(deliveryRun.runId).graph.nodes.consumer.status, 'pending');
  const checksBeforeUnrelatedTurn = state.statusChecks.length;
  finishWorker(producerSession);
  const unrelatedEnd = await until(() => state.statusChecks.length > checksBeforeUnrelatedTurn && state.statusChecks.at(-1), 'check the originating Worker turn');
  assert.deepEqual(unrelatedEnd, { assistantMessageId: firstProducerTurn, status: 'running' });
  assert.equal(details(deliveryRun.runId).graph.nodes.consumer.status, 'pending', 'another completed turn in the same session cannot release the producer dependency');
  await runtime.submitWorkerOutput(sibling, { output: { independent: true } });
  finishWorker(siblingSession);
  await until(() => details(deliveryRun.runId).graph.nodes.sibling.status === 'succeeded', 'sibling success');
  finishWorker(producerSession, 'done', firstProducerTurn);
  const consumerSession = await nodeSession(deliveryRun.runId, 'consumer');
  const consumer = ownerOf(consumerSession);
  const consumerTask = state.delegates.find(row => row.runId === deliveryRun.runId && row.nodeId === 'consumer').task;
  assert.match(consumerTask, /host\.workflow\.readOutput/);
  assert.match(consumerTask, /Reviewed primary evidence/);
  assert.doesNotMatch(consumerTask, /producer-only-sentinel/);
  assert.deepEqual((await runtime.readWorkerOutput(consumer, {})).value, { objective: 'Verify explicit delivery' });
  assert.equal((await runtime.readWorkerOutput(consumer, { list: true })).value.find(item => item.nodeId === 'producer').summary,
    'Reviewed primary evidence');
  await assert.rejects(async () => runtime.readWorkerOutput(consumer, { list: true, nodeId: 'producer' }), /请指定单个上游节点/);
  await assert.rejects(async () => runtime.readWorkerOutput(consumer, { nodeId: 'sibling' }));
  await assert.rejects(async () => runtime.readWorkerOutput(consumer, { nodeId: 'consumer' }));
  await assert.rejects(async () => runtime.readWorkerOutput({ ...consumer, runId: retryRun.runId }, { nodeId: 'producer' }));
  const chunks = [];
  let offset = 0;
  do {
    const page = await runtime.readWorkerOutput(consumer, { nodeId: 'producer', offset, maxChars: 4096 });
    assert.equal(page.offset, offset);
    assert.ok(page.json.length <= 4096);
    chunks.push(page.json);
    assert.ok(page.nextOffset === undefined || page.nextOffset > offset);
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.deepEqual(JSON.parse(chunks.join('')), producerOutput, 'the downstream Worker can read the full artifact');
  await runtime.submitWorkerOutput(consumer, { output: { stagedButFailed: true } });
  finishWorker(consumerSession, 'error');
  const deliveryFailed = await ended(deliveryRun.runId);
  assert.equal(deliveryFailed.status, 'failed');
  assert.deepEqual(deliveryFailed.graph.nodes.producer.output, producerOutput, 'only the submitted result controls the condition edge');
  assert.equal(deliveryFailed.graph.nodes.consumer.output, undefined, 'a Worker error after submission cannot publish the output');

  const noSubmit = nativeGraph('graph-without-delivery', [deliveryAgent('sole')]);
  writeGraph(noSubmit);
  const noSubmitRun = await runtime.startRun('ws', noSubmit.id, {});
  finishWorker(await nodeSession(noSubmitRun.runId, 'sole'));
  const noSubmitOutcome = await ended(noSubmitRun.runId);
  assert.equal(noSubmitOutcome.status, 'failed', 'a successful turn with a JSON-looking final reply is not a delivery');
  assert.match(noSubmitOutcome.graph.nodes.sole.error, /submitOutput|提交.*产物|产物.*提交/);

  // Two Workers may park between normal turns; only their own durable waits
  // keep the attempt alive, and only the submitted terminating turn releases it.
  const mailGraph = nativeGraph('graph-mail-continuation', ['left', 'right', 'report'].map(id =>
    ({ ...deliveryAgent(id), ...(id === 'report' ? { notifyOnCompletion: true } : {}) })),
    [{ from: 'left', to: 'report' }, { from: 'right', to: 'report' }]);
  writeGraph(mailGraph);
  state.hold = true;
  const mailRun = await runtime.startRun('ws', mailGraph.id, {});
  const mailSessions = await Promise.all(['left', 'right'].map(id => nodeSession(mailRun.runId, id)));
  const waitIds = mailSessions.map((sessionId, index) => {
    const id = `fixture-mail-wait-${index}`;
    state.waits.set(id, { ws: 'ws', sessionId, state: 'armed' });
    runtime.registerWorkerWait(ownerOf(sessionId), id);
    return id;
  });
  for (const sessionId of mailSessions) finishWorker(sessionId);
  await until(() => details(mailRun.runId).graph.events.filter(event => event.type === 'node.waiting-continuation').length === 2,
    'each parked Worker appears in the run timeline');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(['left', 'right'].map(id => details(mailRun.runId).graph.nodes[id].status), ['running', 'running']);
  assert.equal(details(mailRun.runId).graph.nodes.report.status, 'pending');
  await runtime.shutdown();
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  await until(() => {
    try { mailSessions.forEach((sessionId, index) => runtime.registerWorkerWait(ownerOf(sessionId), waitIds[index])); return true; }
    catch { return false; }
  }, 'restore parked attempts');
  assert.equal(details(mailRun.runId).graph.nodes.left.status, 'running', 'a done phase snapshot must still pass the completion predicate');
  assert.throws(() => runtime.registerWorkerWait({ ...ownerOf(mailSessions[0]), attemptId: 'foreign' }, waitIds[1]));
  for (let index = 0; index < mailSessions.length; index++) {
    const sessionId = mailSessions[index], assistantMessageId = `mail-resume-${index}`;
    const session = state.sessions.get(sessionId);
    state.waits.get(waitIds[index]).state = 'consumed';
    session.phase = 'working'; session.turnOutcomes.set(assistantMessageId, 'running');
    runtime.resumeWorkerWait('ws', sessionId, [waitIds[index]], assistantMessageId);
    assert.equal(runtime.isWorkerContinuationTurn(ownerOf(sessionId), assistantMessageId), true);
    assert.equal(runtime.isWorkerContinuationTurn(ownerOf(sessionId), 'unrelated-user-turn'), false);
    const owner = { ...ownerOf(sessionId), assistantMessageId };
    const submission = { output: { source: index, reviewed: true } };
    const receipt = runtime.submitWorkerOutput(owner, submission);
    assert.deepEqual(runtime.submitWorkerOutput(owner, submission), receipt);
    finishWorker(sessionId); // Prior/other turn completion is insufficient.
    assert.equal(details(mailRun.runId).graph.nodes.report.status, 'pending');
    finishWorker(sessionId, 'done', assistantMessageId);
  }
  const reportSession = await nodeSession(mailRun.runId, 'report');
  runtime.submitWorkerOutput(ownerOf(reportSession), { output: { report: 'both peer results' }, summary: 'Peer discussion complete' });
  finishWorker(reportSession);
  assert.equal((await ended(mailRun.runId)).status, 'completed');
  assert.equal(state.delegates.filter(row => row.runId === mailRun.runId && row.nodeId === 'report').length, 1);
  assert.equal(state.delivered.filter(info => info.runId === mailRun.runId).length, 1);
  assert.equal(state.delivered.at(-1).summary, 'Peer discussion complete');

  for (const endKind of ['error', 'cancel', 'timeout', 'no-submit']) {
    const waitGraph = nativeGraph(`graph-wait-${endKind}`, [deliveryAgent('sole')]);
    if (endKind === 'timeout') waitGraph.budget.maxDurationMs = 100;
    writeGraph(waitGraph);
    const waitingRun = await runtime.startRun('ws', waitGraph.id, {});
    const sessionId = await nodeSession(waitingRun.runId, 'sole');
    const waitId = `fixture-${endKind}`;
    state.waits.set(waitId, { ws: 'ws', sessionId, state: 'armed' });
    runtime.registerWorkerWait(ownerOf(sessionId), waitId);
    if (endKind === 'cancel') await runtime.cancel('ws', waitingRun.runId, 'cancel parked test');
    else if (endKind === 'error') finishWorker(sessionId, 'error');
    else if (endKind === 'no-submit') {
      state.waits.get(waitId).state = 'consumed';
      runtime.resumeWorkerWait('ws', sessionId, [waitId], 'resumed-without-output');
      finishWorker(sessionId, 'done', 'resumed-without-output');
    } else finishWorker(sessionId);
    const outcome = await ended(waitingRun.runId);
    assert.equal(outcome.status, endKind === 'cancel' ? 'cancelled' : 'failed', endKind);
    if (endKind !== 'no-submit') assert.equal(state.waits.get(waitId).state, 'cancelled', endKind);
    assert.throws(() => runtime.submitWorkerOutput(ownerOf(sessionId), { output: 'too late' }), /status=.*runStatus=.*endedAt=/);
    assert.throws(() => runtime.readWorkerOutput(ownerOf(sessionId), {}), /status=.*runStatus=.*endedAt=/);
    assert.throws(() => runtime.readWorkerOutput({ ...ownerOf(sessionId), sessionId: 'foreign' }, {}), /不存在或已结束/);
  }

  // Restore both sides of the approval-success checkpoint. A saved answer is
  // replayed without another user prompt, and the condition tail runs once.
  state.hold = false;
  for (const checkpoint of ['answer', 'node-success']) {
    const graph = nativeGraph(`graph-approval-replay-${checkpoint}`, [
      { id: 'approve', name: 'Approve', type: 'approval', config: { question: 'Continue?' } },
      { id: 'route', name: 'Route', type: 'condition', config: { predicate: { path: 'outputs.approve', equals: true } } },
      deliveryAgent('report')
    ], [{ from: 'approve', to: 'route' }, { from: 'route', to: 'report', condition: { path: 'matched', equals: true } }]);
    writeGraph(graph);
    const run = await runtime.startRun('ws', graph.id, {});
    const ask = await until(() => details(run.runId)?.pendingAsk, 'approval checkpoint');
    await runtime.shutdown();
    const saved = readRunRecord(roots.ws, run.runId);
    saved.memo[saved.pendingAsk.key] = true; delete saved.pendingAsk;
    if (checkpoint === 'node-success') {
      const approved = saved.graph.nodes.approve;
      approved.status = 'succeeded'; approved.output = true; approved.endedAt = saved.updatedAt;
      Object.assign(approved.attempts[0], { status: 'succeeded', output: true, endedAt: saved.updatedAt });
    }
    writeRunRecord(roots.ws, saved);
    const prompts = state.events.filter(event => event.runId === run.runId && event.trigger === 'ask_human').length;
    runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
    const outcome = await ended(run.runId);
    assert.equal(outcome.status, 'completed');
    assert.deepEqual(outcome.graph.nodes.route.output, { matched: true });
    assert.equal(outcome.graph.nodes.route.attempts.length, 1);
    assert.equal(outcome.graph.events.filter(event => event.nodeId === 'route' && event.type === 'node.ready').length, 1);
    assert.equal(state.delegates.filter(row => row.runId === run.runId && row.nodeId === 'report').length, 1);
    assert.equal(state.events.filter(event => event.runId === run.runId && event.trigger === 'ask_human').length, prompts);
  }
  state.hold = true;

  const storageRun = await runtime.startRun('ws', noSubmit.id, {});
  const storageOwner = ownerOf(await nodeSession(storageRun.runId, 'sole'));
  const failingWrite = { output: { neverCommitted: true } };
  const renameSync = fs.renameSync;
  fs.renameSync = function (from, to, ...args) {
    if (String(to).startsWith(`${roots.ws}${path.sep}`) && path.basename(to) === `${storageRun.runId}.json`) {
      throw Object.assign(new Error('fixture output checkpoint unavailable'), { code: 'EIO' });
    }
    return renameSync.call(this, from, to, ...args);
  };
  try {
    await assert.rejects(async () => runtime.submitWorkerOutput(storageOwner, failingWrite), /保存|落盘/);
    await assert.rejects(async () => runtime.submitWorkerOutput(storageOwner, failingWrite), 'an unsuccessful checkpoint does not leave a replayable receipt');
  } finally { fs.renameSync = renameSync; }
  assert.equal((await ended(storageRun.runId)).graph.nodes.sole.output, undefined);

  const legacyRun = await runtime.startRun('ws', noSubmit.id, {});
  const legacySession = await nodeSession(legacyRun.runId, 'sole');
  await runtime.shutdown();
  const legacyRecord = readRunRecord(roots.ws, legacyRun.runId);
  delete legacyRecord.workerOutputProtocol;
  writeRunRecord(roots.ws, legacyRecord);
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  await until(() => details(legacyRun.runId)?.graph.nodes.sole.attempts[0]?.sessionId, 'legacy active attempt recovery');
  finishWorker(legacySession);
  const legacyOutcome = await ended(legacyRun.runId);
  assert.equal(legacyOutcome.status, 'completed');
  assert.deepEqual(legacyOutcome.graph.nodes.sole.output, { decoy: true }, 'an in-flight record without a protocol marker retains legacy final-reply delivery');
  state.hold = false;

  const child = nativeGraph('graph-native-child', [{ id: 'read', name: 'Read', type: 'read', config: { path: 'evidence.txt' } }]);
  writeGraph(child);
  fs.writeFileSync(path.join(roots.ws, 'evidence.txt'), 'fixture evidence');
  fs.writeFileSync(path.join(roots.ws, '.muster/runtime.json'), 'private fixture only');
  fs.writeFileSync(path.join(roots.ws, '.muster/public-fixture.json'), '{}');
  const literal = 'data & echo shell %PATH%';
  const operations = [
    { id: 'command', name: 'Command', type: 'command', config: {
      command: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', literal]
    } },
    { id: 'glob', name: 'Glob', type: 'glob', config: { pattern: '*.txt' } },
    { id: 'visible-metadata', name: 'Match files', type: 'glob', config: { pattern: '.muster/*.json' } },
    { id: 'read', name: 'Read', type: 'read', config: { bindings: { path: 'input.file' } } },
    { id: 'tool', name: 'Tool', type: 'tool', config: { tool: 'fixture.report', bindings: { 'params.evidence': 'outputs.read' } } },
    { id: 'wait', name: 'Wait', type: 'wait', config: { match: { kind: 'fact', trigger: 'done' }, timeoutMs: 15000 } },
    { id: 'child', name: 'Child', type: 'workflow', config: { workflow: child.id } },
    { id: 'choose', name: 'Decide', type: 'decision', config: { question: 'Check the recorded evidence', options: ['accept', 'reject'] } }
  ];
  const native = nativeGraph('graph-native-operations', operations, operations.slice(1).map((node, index) => ({ from: operations[index].id, to: node.id })));
  native.inputs = [{ name: 'file', type: 'string', default: 'evidence.txt' }];
  writeGraph(native);
  const nativeRun = await runtime.startRun('ws', native.id, {});
  await until(() => details(nativeRun.runId)?.waiting?.includes('等事件'), 'native event waiter registered');
  runtime.onEvent('foreign', { kind: 'fact', trigger: 'done' });
  assert.equal(details(nativeRun.runId).graph.nodes.wait.status, 'running');
  runtime.onEvent('ws', { kind: 'fact', trigger: 'done' });
  const decision = await until(() => details(nativeRun.runId)?.pendingAsk, 'native scheduler decision');
  assert.equal(decision.to, 'scheduler');
  assert.deepEqual(runtime.get('ws', nativeRun.runId).graphOutputs.child, { read: 'fixture evidence' });
  assert.throws(() => runtime.reply('ws', nativeRun.runId, decision.askId, 'not-an-option'), /选项/);
  runtime.reply('ws', nativeRun.runId, decision.askId, 'accept');
  const nativeDone = await ended(nativeRun.runId);
  assert.equal(nativeDone.status, 'completed');
  assert.equal(nativeDone.graph.nodes.command.output.code, 0);
  assert.equal(nativeDone.graph.nodes.command.output.stdout, literal);
  assert.deepEqual(nativeDone.graph.nodes.glob.output, ['evidence.txt']);
  assert.deepEqual(nativeDone.graph.nodes['visible-metadata'].output, ['.muster/public-fixture.json']);
  assert.deepEqual(nativeDone.graph.nodes.tool.output, { evidence: 'fixture evidence' });
  assert.equal(nativeDone.graph.nodes.wait.output.kind, 'fact');
  assert.equal(nativeDone.graph.nodes.choose.output, 'accept');
  const children = runtime.runDetails('ws', nativeRun.runId).descendants;
  assert.deepEqual(children.map(run => [run.name, run.status]), [[child.id, 'completed']]);

  const resumableChild = nativeGraph('graph-resumable-child', [
    { id: 'choose', name: 'Child decision', type: 'decision', config: { question: 'Continue child?' } }
  ]);
  const resumableParent = nativeGraph('graph-resumable-parent', [
    { id: 'child', name: 'Await child', type: 'workflow', config: { workflow: resumableChild.id } }
  ]);
  writeGraph(resumableChild); writeGraph(resumableParent);
  const parentRun = await runtime.startRun('ws', resumableParent.id, {});
  const childBefore = await until(() => runtime.runDetails('ws', parentRun.runId)?.descendants.find(run => run.pendingAsk), 'child waiting before restart');
  await runtime.shutdown();
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  await until(() => state.events.filter(event => event.runId === childBefore.runId && event.trigger === 'ask').length === 2, 'same child asking again after restart');
  const resumedChildren = runtime.runDetails('ws', parentRun.runId).descendants;
  assert.deepEqual(resumedChildren.map(run => run.runId), [childBefore.runId]);
  assert.equal(resumedChildren[0].pendingAsk.askId, childBefore.pendingAsk.askId);
  runtime.reply('ws', childBefore.runId, childBefore.pendingAsk.askId, 'continue');
  assert.equal((await ended(parentRun.runId)).status, 'completed');

  const damagedParent = await runtime.startRun('ws', resumableParent.id, {});
  const damagedChild = await until(() => runtime.runDetails('ws', damagedParent.runId)?.descendants.find(run => run.pendingAsk), 'child before damaged checkpoint');
  await runtime.shutdown();
  const damagedFile = path.join(workflowRunsDir(roots.ws), `${damagedChild.runId}.json`);
  fs.writeFileSync(damagedFile, '{');
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  const damaged = await ended(damagedParent.runId);
  assert.match(damaged.graph.nodes.child.error, /子工作流运行记录.*停止续跑/);
  assert.deepEqual(runtime.runDetails('ws', damagedParent.runId).unavailableDescendants, [
    { runId: damagedChild.runId, parentRunId: damagedParent.runId, reason: 'corrupt' },
  ]);
  assert.equal(fs.readFileSync(damagedFile, 'utf8'), '{', 'restart does not overwrite a corrupt child and repeat its operations');

  state.holdTool = true;
  const risky = nativeGraph('graph-interrupted-tool', [
    { id: 'tool', name: 'Tool', type: 'tool', config: { tool: 'fixture.interrupted' } }
  ]);
  writeGraph(risky);
  const interrupted = await runtime.startRun('ws', risky.id, {});
  const toolCalls = () => state.tools.filter(tool => tool.name === 'fixture.interrupted').length;
  await until(() => toolCalls() === 1, 'tool was dispatched');
  await runtime.shutdown();
  state.holdTool = false;
  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  const outcome = await ended(interrupted.runId);
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.graph.nodes.tool.error, /记录结果前中断/);
  assert.equal(toolCalls(), 1, 'resuming an uncertain tool attempt cannot repeat its side effects');
  await runtime.graphControl('ws', interrupted.runId, 'retry', { nodeId: 'tool', revision: outcome.graph.revision });
  await until(() => details(interrupted.runId)?.status === 'completed', 'explicit tool retry');
  assert.equal(toolCalls(), 2);

  console.log('ok: six graph architectures, explicit Worker output and old-run recovery, native operations and children, uncertain side effects and explicit retry');
} finally {
  await Promise.allSettled(runtimes.map(runtime => runtime.shutdown()));
  fs.rmSync(tmp, { recursive: true, force: true });
}
