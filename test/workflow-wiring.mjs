/** Real graph workflow assembly: version trust, creation keys and cancellation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), ts = require('typescript'), Module = require('node:module');
const oldLoad = Module._load, oldTs = require.extensions['.ts'];
const root = process.cwd(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-wiring-'));
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: file
}).outputText, file);
let state;
let nextSessionId = 0;
const { planCloseBatch } = require(path.join(root, 'src/shared/sessionCloseBatch.ts'));
Module._load = function(name, parent) {
  if (name === 'electron') return { app: { getPath: () => dir }, shell: { trashItem: async () => {} } };
  if (parent?.filename === path.join(root, 'src/main/tasks/delegate.ts') && name === '../capabilities/hosts/chat') return {
    buildBriefWithNamedSkills: async (_ctx, _sid, task, opts) => ({brief:task,vocab:opts.statusVocabulary ?? []})
  };
  if (parent?.filename === path.join(root, 'src/main/workflow/wiring.ts')) {
    if (name === '../tasks/delegate') return { delegateTask: async (_ctx, input) => {
      state.delegateInputs.push(input);
      if (state.realDelegate) {
        return oldLoad.call(this, path.join(root, 'src/main/tasks/delegate.ts'), parent).delegateTask(_ctx, input);
      }
      const session = { id: `session-${nextSessionId++}`, name: input.name || 'Worker', type: 'terminal',
        runtime:'pi',cwd:dir,workspaceId: 'ws', archived: false, phase: { value: 'working' }, meta: { ...input.extensionMeta, creationKey: input.creationKey } };
      state.sessions.push(session);
      if (state.pause) await state.pause;
      return { session, notified: false, status: 'started' };
    } };
    if (name === '../capabilities/executor') return { executeTool: async (_ctx, tool, json) => {
      const args = JSON.parse(json); state.calls.push({ tool, args });
      if (tool === 'sessions.setArchived') {
        if (state.archiveFails) return { ok: true, result: { updated: [], failed: [{ id: args.sessionIds[0], error: 'operation busy' }] } };
        for (const id of args.sessionIds) state.sessions.find(row => row.id === id).archived = args.archived;
        return { ok: true, result: { updated: args.sessionIds, failed: [] } };
      }
      assert.equal(tool, 'sessions.delete');
      const plan = planCloseBatch(state.sessions, args.sessionIds);
      const closed = plan.failed.length ? [] : plan.targets.map(row => ({ id: row.id }));
      return { ok: true, result: { closed, failed: plan.failed, aborted: !!plan.failed.length } };
    } };
  }
  return oldLoad.apply(this, arguments);
};
const { createWorkflowRuntime } = require(path.join(root, 'src/main/workflow/wiring.ts'));
const { reuseScheduledWorkflowWorker } = require(path.join(root, 'src/main/workflow/scheduledWorker.ts'));
const { applyLocaleSetting } = require(path.join(root, 'src/shared/i18n/index.ts'));
const { readRunRecord } = require(path.join(root, 'src/main/workflow/store.ts'));
const { workflowDelegateTaskId } = require(path.join(root, 'src/shared/workflow.ts'));
const { parseWorkflowGraphSnapshot, validateWorkflowGraph } = require(path.join(root, 'src/shared/workflowGraph.ts'));
const { workerRouteReceipt, mintWorkerReference } = require(path.join(root, 'src/main/tasks/workerRouting.ts'));
const { resolveSessionTarget } = require(path.join(root, 'src/main/sessions/targets.ts'));
const { runAsAgentWorkspace, runAsSchedulerTool } = require(path.join(root, 'src/main/agent/agentScope.ts'));
const { workflowHost } = require(path.join(root, 'src/main/capabilities/hosts/workflow.ts'));
const { bindWorkflowRuntime } = require(path.join(root, 'src/main/workflow/runtimeRef.ts'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, label) {
  for (let i = 0; i < 500; i++) { if (test()) return; await delay(10); }
  throw Error(`Timeout: ${label}`);
}
const wfDir = path.join(dir, '.muster/workflows/probe');
fs.mkdirSync(wfDir, { recursive: true });
const definition = { version: 'graph.v1', id: 'probe', name: 'contract regression', architecture: 'single',
  nodes: [{ id: 'worker', name: 'Worker', type: 'agent', task: 'work', isolate: false }], edges: [],
  budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60000, maxExpansions: 0 } };
const graphFile = path.join(wfDir, 'graph.json');
fs.writeFileSync(graphFile, JSON.stringify(definition));
const active = [];
function setup() {
  state = { sessions: [], calls: [], confirms: 0, delegateInputs: [] };
  const config = { workspaces: [{ id: 'ws', path: dir }], extensionTrust: {}, defaultRuntime: 'pi' };
  const ctx = { config: { get: () => config, update: patch => Object.assign(config, patch) }, sessions: {
    isChatRuntime: id => id === 'pi', listByWorkspace: () => state.sessions, get: id => state.sessions.find(s => s.id === id),
    setArchived: (id, archived) => { if (state.archiveFails) throw new Error('operation busy'); state.sessions.find(s => s.id === id).archived = archived; },
    deletePermanently: async (ids, origin) => { assert.equal(origin, 'human'); for (const id of ids) { assert.equal(state.sessions.find(s => s.id === id).archived, true); state.calls.push({ tool: 'human.delete', id }); } }
  }, pty: { isRunning: () => false, write: () => true, getBufferTail: () => "" },
    agentSessions: { observeTurnOutcome: () => ({ status: 'running' }), abort: async () => {}, isBusy: () => false },
    extensions: { setActionTrust: (key, fingerprint) => config.extensionTrust.ws = { [key]: fingerprint } },
    ui: { confirm: async () => { state.confirms++; return { confirmed: true }; },
      async confirmWithReceipt(...args) {
        const decision = await this.confirm(...args);
        return { decision, ...(decision.confirmed ? { approvalId: 'fixture-approval' } : {}) };
      }, notify() {} }, getWindow: () => null };
  state.ctx = ctx;
  const item = createWorkflowRuntime(ctx, { enqueueWorkflow() {}, addTap: () => () => {} });
  active.push(item); return item.runtime;
}
try {
  const confirmRuntime = setup();
  let shown;
  state.ctx.ui.confirm = async (...args) => { shown = args; return { confirmed: false }; };
  try {
    applyLocaleSetting('en');
    assert.equal(await confirmRuntime.trust('ws', 'probe'), false);
    assert.match(shown[1], /Definition:/); assert.match(shown[1], /Version:/);
    assert.ok(shown[1].includes('contract regression'));
    assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  } finally { applyLocaleSetting('zh-CN'); await active.pop().dispose(); }
  const trustRuntime = setup();
  assert.equal(await trustRuntime.trust('ws', 'probe'), true);
  assert.equal(state.confirms, 1, 'agent trust must ask the user directly without a model service');
  assert.equal(await trustRuntime.trust('ws', 'probe'), true);
  assert.equal(state.confirms, 1, 'the unchanged trusted fingerprint reuses the user decision');
  await active.pop().dispose();
  const humanTrust = setup();
  const approvedFingerprint = humanTrust.definitionDetails('ws', 'probe').definition.fingerprint;
  await assert.rejects(humanTrust.trust('ws', 'probe', 'human'), /定义已变化/);
  fs.writeFileSync(graphFile, JSON.stringify({ ...definition, name: 'Changed after the client confirmation opened' }));
  await assert.rejects(humanTrust.trust('ws', 'probe', 'human', approvedFingerprint), /定义已变化/);
  assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  fs.writeFileSync(graphFile, JSON.stringify(definition));
  assert.equal(await humanTrust.trust('ws', 'probe', 'human', approvedFingerprint), true);
  assert.equal(state.confirms, 0, 'the version-confirmed definition page needs no second confirmation');
  assert.ok(state.ctx.config.get().extensionTrust.ws);
  await active.pop().dispose();

  fs.writeFileSync(graphFile, JSON.stringify({ ...definition, triggers: { schedule: 'every 10m' }, nodes: [
    { id: 'show', name: 'Review command', type: 'command', config: { command: 'fixture-check', args: ['demo argument'] } },
    { id: 'lookup', name: 'Review tool', type: 'tool', config: { tool: 'fixture.lookup' } },
  ], budget: { ...definition.budget, maxNodes: 2 } }));
  const showOperations = setup();
  const details = showOperations.definitionDetails('ws', 'probe');
  let desktopTrustDetails;
  state.ctx.ui.confirm = async (_title, detail) => { desktopTrustDetails = detail; return { confirmed: false }; };
  assert.equal(await showOperations.startDefinition('ws', 'probe', {}, details.definition.fingerprint), null);
  assert.match(desktopTrustDetails, /fixture-check.*demo argument/);
  assert.match(desktopTrustDetails, /fixture\.lookup/);
  assert.match(desktopTrustDetails, /自动启动/);
  assert.equal(details.trustOperations.length, 2);
  assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  await active.pop().dispose();
  fs.writeFileSync(graphFile, JSON.stringify(definition));
  const missingBridge = setup();
  delete state.ctx.agentSessions;
  await assert.rejects(missingBridge.startRun('ws', 'probe', {}), /Harness.*pi.*产物/);
  assert.equal(state.delegateInputs.length, 0, 'a graph selecting an unsupported output bridge must not launch a Worker');
  await active.pop().dispose();
  const humanStart = setup();
  const exact = humanStart.definitionDetails('ws', 'probe').definition.fingerprint;
  state.ctx.ui.confirm = async () => { state.confirms++; return { confirmed: false }; };
  assert.equal(await humanStart.startDefinition('ws', 'probe', {}, exact), null);
  assert.equal(state.confirms, 1);
  assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  assert.equal(state.delegateInputs.length, 0);
  state.ctx.ui.confirm = async () => {
    fs.writeFileSync(graphFile, JSON.stringify({ ...definition, name: 'changed during desktop confirmation' }));
    return { confirmed: true };
  };
  await assert.rejects(humanStart.startDefinition('ws', 'probe', {}, exact), /定义已变化/);
  assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  fs.writeFileSync(graphFile, JSON.stringify(definition));
  state.ctx.ui.confirm = async () => { state.confirms++; return { confirmed: true }; };
  const desktopRunId = await humanStart.startDefinition('ws', 'probe', {}, exact);
  assert.equal(humanStart.runDetails('ws', desktopRunId).run.trigger, 'manual');
  assert.ok(state.ctx.config.get().extensionTrust.ws);
  assert.equal(state.confirms, 2);
  await active.pop().dispose();

  const schedulerStart = setup();
  bindWorkflowRuntime(schedulerStart);
  const startFromTool = signal => runAsAgentWorkspace('ws', () => runAsSchedulerTool(() =>
    workflowHost['workflow.start'](state.ctx, { name: 'probe' }, { signal })));
  try {
    const originalFingerprint = schedulerStart.definitionDetails('ws', 'probe').definition.fingerprint;
    const realReceipt = state.ctx.ui.confirmWithReceipt;
    state.ctx.ui.confirmWithReceipt = async () => ({ decision: { confirmed: true } });
    await assert.rejects(startFromTool(), /未确认/);
    assert.deepEqual(state.ctx.config.get().extensionTrust, {});
    assert.equal(state.delegateInputs.length, 0, 'consent without a confirmation request receipt cannot launch');
    state.ctx.ui.confirmWithReceipt = realReceipt;
    let release, confirmation;
    state.ctx.ui.confirm = (...args) => { confirmation = args; return new Promise(resolve => { release = resolve; }); };
    const controller = new AbortController();
    const stopped = startFromTool(controller.signal);
    await until(() => release, 'scheduler start requests trust');
    assert.match(confirmation[0], /首次运行/);
    assert.ok(confirmation[1].includes(originalFingerprint));
    assert.equal(state.delegateInputs.length, 0);
    controller.abort();
    assert.equal(confirmation[2].signal.aborted, true);
    release({ confirmed: true });
    await assert.rejects(stopped, /aborted/i);
    assert.deepEqual(state.ctx.config.get().extensionTrust, {});
    assert.equal(state.delegateInputs.length, 0);

    state.ctx.ui.confirm = async () => ({ confirmed: true });
    const run = await startFromTool();
    assert.ok(run.runId);
    assert.deepEqual(run.authorization, { source: 'user-confirmed', fingerprint: originalFingerprint, approvalId: 'fixture-approval' });
    assert.deepEqual(readRunRecord(dir, run.runId).authorization, run.authorization);
    const reuse = await startFromTool();
    assert.deepEqual(reuse.authorization, { source: 'existing-trust', fingerprint: originalFingerprint });
    assert.equal(state.ctx.config.get().extensionTrust.ws['workflow:probe'], originalFingerprint);

    fs.writeFileSync(graphFile, JSON.stringify({ ...definition, name: 'new definition' }));
    const changedFingerprint = schedulerStart.definitionDetails('ws', 'probe').definition.fingerprint;
    state.ctx.ui.confirm = async (title, detail) => {
      assert.match(title, /已修改/);
      assert.ok(detail.includes(changedFingerprint));
      fs.writeFileSync(graphFile, JSON.stringify({ ...definition, name: 'edited while awaiting approval' }));
      return { confirmed: true };
    };
    await assert.rejects(startFromTool(), /定义已变化/);
    assert.equal(state.ctx.config.get().extensionTrust.ws['workflow:probe'], originalFingerprint);
  } finally {
    bindWorkflowRuntime(null);
    fs.writeFileSync(graphFile, JSON.stringify(definition));
    await active.pop().dispose();
  }
  const changed = setup();
  state.ctx.ui.confirm = async () => {
    fs.writeFileSync(graphFile, JSON.stringify({ ...definition, name: 'changed during review' }));
    return { confirmed: true };
  };
  assert.equal(await changed.trust('ws', 'probe'), false);
  assert.deepEqual(state.ctx.config.get().extensionTrust, {});
  fs.writeFileSync(graphFile, JSON.stringify(definition));
  await active.pop().dispose();
  for (const isolate of [false, true]) {
    fs.writeFileSync(graphFile, JSON.stringify({ ...definition, nodes: [{ ...definition.nodes[0], isolate }] }));
    const runtime = setup(), run = await runtime.startRun('ws', 'probe', {});
    await until(() => readRunRecord(dir, run.runId)?.graph.nodes.worker.attempts[0]?.sessionId, 'durable Worker binding');
    const record = readRunRecord(dir, run.runId), worker = state.sessions[0];
    assert.equal(state.delegateInputs[0].isolate, isolate);
    const attemptKey = record.graph.nodes.worker.attempts[0].creationKey;
    assert.equal(worker.meta.creationKey, workflowDelegateTaskId(run.runId, `graph:delegate:${attemptKey}`));
    assert.ok(record.sessions.includes(worker.id));
    assert.equal(planCloseBatch(state.sessions, [worker.id]).failed[0].reason, 'unarchived');
    await runtime.cancel('ws', run.runId, 'test');
    assert.equal(state.sessions.length, 1, 'default graph cancellation preserves Worker evidence');
    assert.deepEqual(state.calls, []);
    await active.pop().dispose();
  }
  const routingRuntime = setup();
  state.realDelegate = true;
  const routingContext = state.ctx;
  const config = routingContext.config.get();
  const models = ['default', 'strong', 'economy', 'review'];
  const model = modelId => ({ providerId: 'fixture', modelId });
  const core = { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui' };
  const pi = { id: 'pi', enabled: true, surface: 'chat' };
  config.defaultRuntime = 'pi';
  config.llm = { providers: [{ id: 'fixture', name: 'Fixture', apiKey: 'offline-test', baseUrl: 'http://127.0.0.1:1/v1',
    models: models.map(id => ({ id, name: id })) }], activeProviderId: 'fixture', activeModelId: 'default' };
  config.modelParameterProfiles = [{ runtimeId: 'pi', providerId: 'fixture', modelId: 'strong', parameters: {
    reasoning: { options: [{ value: 'focused', label: 'Focused', mappedValue: 'high' }] }
  } }];
  config.workerRoutingDefault = { revision: 1, tiers: [{ id: 'economy', name: 'Economy', description: '', fallbackTierIds: [],
    members: [{ id: 'economy-core', enabled: true, config: { ...core, model: model('economy') } }] }] };
  routingContext.runtimes = { get: id => id === pi.id ? pi : undefined, list: () => [pi] };
  const launched = [];
  const submitted = [];
  const replies = new Map();
  Object.assign(routingContext.sessions, {
    isChatRuntime: id => id === 'pi',
    ensureStatusToken() {}, clearDonePhase() {}, setOrchestrated() {},
    createTerminal: async input => {
      input.assertRoutingCurrent?.();
      launched.push(input);
      const session = { ...input, id: input.reservedSessionId ?? `session-${nextSessionId++}`, type: 'terminal',
        launchKind: 'agent', lifecycle: 'working', phase: { value: 'working' }, sourceRoot: input.capturedSource };
      state.sessions.push(session);
      return session;
    }
  });
  routingContext.agentSessions = {
    getDriver: () => undefined, isOpen: () => true, isBusy: () => false,
    validateLaunchModel: async () => {},
    describeModelParameters: async ({ runtimeId, providerId, modelId }) => ({ runtimeId, providerId, modelId, parameters: modelId === 'strong'
      ? [{ id: 'reasoning', semantic: 'reasoning', label: 'Reasoning', apply: 'next-turn', supportsDefault: true, options: [{ value: 'high', label: 'High' }] }] : [] }),
    observeTurnOutcome: id => ({ status: replies.has(id) ? 'completed' : 'running' }),
    send: async (sessionId, task) => {
      submitted.push({ sessionId, task });
      const session = routingContext.sessions.get(sessionId);
      const meta = session.meta;
      await routingRuntime.submitWorkerOutput({ workspaceId: session.workspaceId, sessionId, runId: meta.workflowRunId,
        nodeId: meta.workflowNodeId, attemptId: meta.workflowAttemptId, creationKey: meta.creationKey }, { output: { finished: true } });
      replies.set(sessionId, { status: 'completed', text: 'Finished fixture task' });
      session.phase.value = 'done';
      return { ok: true };
    }
  };
  const reviewSource = path.join(dir, 'review');
  fs.mkdirSync(reviewSource);
  const source = await resolveSessionTarget(config, { workspaceId: 'ws', cwd: reviewSource });
  const { targetRef } = await mintWorkerReference(routingContext, source, { ...core, model: model('review') });
  const routed = { ...definition, architecture: 'team', budget: { ...definition.budget, maxNodes: 4 },
    roles: [{ id: 'lead', name: 'Lead', responsibility: 'Decide how to proceed.', routing: {
      target: { ...core, model: model('strong'), modelParameters: { reasoning: 'focused' } }
    } },
      { id: 'builder', name: 'Builder', responsibility: 'Deliver the work.', routing: { tier: 'economy' } }],
    nodes: [{ ...definition.nodes[0], id: 'plan', roleId: 'lead' },
      { ...definition.nodes[0], id: 'build', roleId: 'builder' },
      { ...definition.nodes[0], id: 'review', type: 'repeat', roleId: 'builder', routing: { targetRef }, config: { maxIterations: 2 } },
      { ...definition.nodes[0], id: 'wrap' }],
    edges: [{ from: 'plan', to: 'build' }, { from: 'build', to: 'review' }, { from: 'review', to: 'wrap' }] };
  assert.deepEqual(validateWorkflowGraph(routed), { valid: true, errors: [] });
  for (const routing of [{}, { tier: ' contains spaces ' }, { targetRef: 'wrong-reference' }, { tier: 'economy', targetRef },
    { model: { ...model('review'), apiKey: 'not-an-accepted-choice' } }, { model: model(' ') },
    { target: { ...core, model: model('review'), cliLaunchOptions: { model: 'review' } } },
    { target: { harnessId: 'codex', runtimeId: 'codex', surface: 'cli', cliLaunchOptions: { model: 'gpt', permission: 'never' } } },
    { target: core }]) {
    assert.match(validateWorkflowGraph({ ...routed, nodes: [{ ...routed.nodes[0], routing }, ...routed.nodes.slice(1)] }).errors[0], /Invalid node routing/);
    assert.match(validateWorkflowGraph({ ...routed, roles: [{ ...routed.roles[0], routing }, routed.roles[1]] }).errors[0], /Invalid role routing/);
  }
  const nativeRoute = { ...routed.nodes[0], type: 'command', config: { command: 'fixture' }, routing: { tier: 'economy' } };
  assert.match(validateWorkflowGraph({ ...routed, nodes: [nativeRoute, ...routed.nodes.slice(1)] }).errors[0], /requires an agent or repeat/);
  const boundRoute = { ...routed.nodes[0], config: { bindings: { 'routing.tier': 'input.workerTier' } } };
  assert.match(validateWorkflowGraph({ ...routed, nodes: [boundRoute, ...routed.nodes.slice(1)] }).errors[0], /unsafe config bindings/);
  const badTeam = structuredClone(routed);
  badTeam.roles[0].coordinator = 'true';
  badTeam.nodes[0].groupId = {};
  badTeam.nodes[1].groupId = ' ';
  assert.deepEqual(validateWorkflowGraph(badTeam).errors, ['Invalid role coordinator: lead', 'Invalid node group: plan', 'Invalid node group: build']);
  fs.writeFileSync(graphFile, JSON.stringify(routed));
  const routingRun = await routingRuntime.startRun('ws', 'probe', {});
  await until(() => readRunRecord(dir, routingRun.runId)?.endedAt, 'team routing completes');
  const routingRecord = readRunRecord(dir, routingRun.runId);
  assert.equal(routingRecord.status, 'completed', JSON.stringify(routingRecord.graph.events));
  assert.deepEqual(launched.map(input => input.inheritMeta?.modelOverride?.modelId), ['strong', 'economy', 'review', 'review', undefined]);
  assert.deepEqual(launched.map(input => input.cwd), [dir, dir, reviewSource, reviewSource, dir]);
  assert.deepEqual(submitted.map(item => item.sessionId), state.sessions.map(item => item.id));
  const receipts = state.sessions.map(row => row.workerRouting && workerRouteReceipt(row.workerRouting));
  assert.deepEqual(receipts.map(receipt => receipt?.requested), [{ exact: true }, { tierId: 'economy' }, { exact: true }, { exact: true }, undefined]);
  assert.deepEqual(receipts.map(receipt => receipt?.resolved?.config.model.modelId), ['strong', 'economy', 'review', 'review', undefined]);
  assert.deepEqual(receipts[0].resolved.config.modelParameters, { reasoning: 'high' },
    'a durable workflow choice restores the picker parameter and resolves it to the native setting');
  const ownership = state.sessions.map(row => {
    assert.equal(row.meta.workflowRunId, routingRun.runId);
    assert.equal(row.meta.workflowGraphRunId, routingRun.runId);
    assert.equal(row.meta.workflowGraphId, 'probe');
    assert.equal(row.meta.workflowOutputProtocol, 'explicit-v1');
    return [row.meta.workflowNodeId, row.meta.workflowRoleId, row.meta.workflowAttemptId];
  });
  const nodeAttempts = routingRecord.graph.nodes;
  assert.deepEqual(ownership, [['plan', 'lead', nodeAttempts.plan.attempts[0].id], ['build', 'builder', nodeAttempts.build.attempts[0].id],
    ['review', 'builder', `${nodeAttempts.review.attempts[0].id}:iteration:1`], ['review', 'builder', `${nodeAttempts.review.attempts[0].id}:iteration:2`],
    ['wrap', undefined, nodeAttempts.wrap.attempts[0].id]]);
  assert.deepEqual(nodeAttempts.review.output, [{ finished: true }, { finished: true }], 'each repeat iteration delivered through a separate attempt binding');
  const legacy = structuredClone(routingRecord.graph);
  legacy.definition.roles[0].coordinator = 'true';
  legacy.definition.roles[1].coordinator = false;
  legacy.definition.nodes[0].groupId = { imported: true };
  legacy.definition.nodes[1].groupId = 'Implementation';
  legacy.definition.nodes[3].roleId = '';
  const restored = parseWorkflowGraphSnapshot(legacy, routingRun.runId);
  assert.equal(restored.definition.roles[0].coordinator, undefined, 'old malformed metadata cannot grant priority');
  assert.equal(restored.definition.roles[1].coordinator, false);
  assert.equal(restored.definition.nodes[0].groupId, undefined);
  assert.equal(restored.definition.nodes[1].groupId, 'Implementation');
  assert.equal(restored.definition.nodes[3].roleId, undefined);
  assert.deepEqual(restored.nodes, routingRecord.graph.nodes, 'historical guesses do not rewrite observed execution');

  const singleRoute = { ...routed, nodes: [routed.nodes[0]], edges: [] };
  const unavailable = { ...singleRoute, nodes: [{ ...singleRoute.nodes[0], routing: { model: model('unavailable') } }] };
  fs.writeFileSync(graphFile, JSON.stringify(unavailable));
  const invalidRun = await routingRuntime.startRun('ws', 'probe', {});
  await until(() => readRunRecord(dir, invalidRun.runId)?.endedAt, 'unavailable model fails explicitly');
  const invalidRecord = readRunRecord(dir, invalidRun.runId);
  assert.equal(invalidRecord.status, 'failed');
  assert.match(invalidRecord.graph.nodes.plan.error, /missing.*catalog|disabled/);
  assert.equal(launched.length, 5, 'unavailable exact model never falls back to the default');

  fs.writeFileSync(graphFile, JSON.stringify(singleRoute));
  let enteredValidation, resumeValidation;
  const validating = new Promise(resolve => { enteredValidation = resolve; });
  const continueValidation = new Promise(resolve => { resumeValidation = resolve; });
  routingContext.agentSessions.validateLaunchModel = async () => { enteredValidation(); await continueValidation; };
  const cancellingRun = await routingRuntime.startRun('ws', 'probe', {});
  await validating;
  try { await routingRuntime.cancel('ws', cancellingRun.runId, 'cancel before model resolution'); }
  finally { resumeValidation(); }
  await until(() => readRunRecord(dir, cancellingRun.runId)?.log.some(item => item.text.includes('派活迟到失败')), 'cancelled route finishes preflight');
  assert.equal(launched.length, 5, 'cancelling during model preflight creates no Worker');
  await active.pop().dispose();
  fs.writeFileSync(graphFile, JSON.stringify(definition));
  setup();
  const continuationContext = state.ctx;
  continuationContext.workspaces = { list: () => continuationContext.config.get().workspaces };
  const continuationSource = await resolveSessionTarget(continuationContext.config.get(), { workspaceId: 'ws' });
  const previousWorker = { id: 'scheduled-worker-keep', name: '定时 Worker', type: 'terminal', workspaceId: 'ws', runtime: 'pi',
    cwd: dir, sourceRoot: continuationSource.sourceRoot, lifecycle: 'idle', runtimeResumeToken: 'prior-native-thread', phase: { value: 'done' },
    meta: { workflowGraphId: 'probe', workflowNodeId: 'worker', workflowOutputProtocol: 'explicit-v1',
      workflowRunId: 'previous-run', workflowAttemptId: 'previous-attempt', creationKey: 'previous-task', unrelated: 'preserved' } };
  state.sessions.push(previousWorker);
  let opened = false;
  let sentCount = 0;
  let returnBusy = false;
  Object.assign(continuationContext.sessions, {
    respawn: async id => { assert.equal(id, previousWorker.id); opened = true; },
    bindWorkflowWorkerAssignment: async (id, expectedKey, fields, validate) => {
      assert.equal(id, previousWorker.id);
      assert.equal(previousWorker.meta.creationKey, expectedKey);
      validate();
      for (const [name, value] of Object.entries(fields)) {
        if (value === undefined) delete previousWorker.meta[name]; else previousWorker.meta[name] = value;
      }
    }
  });
  Object.assign(continuationContext.agentSessions, {
    isOpen: id => id === previousWorker.id && opened,
    send: async (id, task, _images, options) => {
      ++sentCount;
      const key = previousWorker.meta.creationKey;
      assert.equal(id, previousWorker.id);
      assert.equal(previousWorker.runtimeResumeToken, 'prior-native-thread');
      assert.equal(previousWorker.meta.workflowRunId, 'next-run');
      assert.equal(previousWorker.meta.workflowAttemptId, 'next-attempt');
      assert.equal(previousWorker.meta.unrelated, 'preserved');
      assert.equal(previousWorker.meta.workflowAssistantMessageId, `workflow-assistant-${key}`);
      assert.equal(options.messageId, `workflow-task-${key}`);
      assert.equal(options.workflowAssistantMessageId, previousWorker.meta.workflowAssistantMessageId);
      assert.equal(options.requireIdle, true);
      assert.equal(options.steerOnBusy, false);
      assert.match(task, /Use the previous observations/);
      return returnBusy ? { ok: false, error: 'busy' } : { ok: true };
    }
  });
  const followUp = { task: 'Use the previous observations.', isolate: false, creationKey: 'next-task', runId: 'next-run',
    graphId: 'probe', nodeId: 'worker', attemptId: 'next-attempt', workerOutputProtocol: 'explicit-v1', reuseSessionId: previousWorker.id };
  const advance = input => reuseScheduledWorkflowWorker(continuationContext, 'ws', input, { workspaceId: 'ws' }, undefined);
  assert.equal((await advance(followUp)).sessionId, previousWorker.id);
  assert.equal(opened, true);
  assert.equal((await advance(followUp)).sessionId, previousWorker.id);
  assert.equal(sentCount, 1, 'a replayed operation returns its durable receipt without another follow-up');
  returnBusy = true;
  await assert.rejects(advance({ ...followUp, creationKey: 'busy-task' }), /会话正在执行/);
  assert.equal(previousWorker.meta.creationKey, 'next-task', 'a definite admission failure restores the previously committed assignment');
  previousWorker.archived = true;
  await assert.rejects(advance({ ...followUp, creationKey: 'archived-task' }), /已关闭、归档或删除/);
  assert.equal(sentCount, 2, 'an archived continuation never sends or creates a replacement');
  await active.pop().dispose();
  for (const origin of ['agent', 'human', 'archive-failure']) {
    const runtime = setup(), run = await runtime.startRun('ws', 'probe', {});
    await until(() => readRunRecord(dir, run.runId)?.graph.nodes.worker.attempts[0]?.sessionId, 'close fixture binding');
    state.archiveFails = origin === 'archive-failure';
    const result = await runtime.cancel('ws', run.runId, 'test', { closeSessions: true, ...(origin === 'human' ? { initiatedBy: 'human' } : {}) });
    if (state.archiveFails) {
      assert.deepEqual(result.closed, []); assert.match(result.failed[0].error, /operation busy/);
      assert.deepEqual(state.calls.map(call => call.tool), ['sessions.setArchived']);
    } else {
      assert.deepEqual(result.closed, [state.sessions[0].id]);
      assert.deepEqual(state.calls.map(call => call.tool), origin === 'human' ? ['human.delete'] : ['sessions.setArchived', 'sessions.delete']);
    }
    await active.pop().dispose();
  }
  console.log('workflow-wiring: graph trust, isolation, creation keys, routing, session ownership and cancellation passed');
} finally {
  for (const item of active) await item.dispose();
  Module._load = oldLoad;
  if (oldTs) require.extensions['.ts'] = oldTs; else delete require.extensions['.ts'];
  fs.rmSync(dir, { recursive: true, force: true });
}
