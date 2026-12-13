import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-details-'));
try {
  const compile = createSharedCompiler(repo, tmp);
  const { WorkflowRuntime } = await import(pathToFileURL(compile('main/workflow/runtime.ts')).href);
  const { WorkflowGraphEngine } = await import(pathToFileURL(compile('main/workflow/graphEngine.ts')).href);
  const { workflowRunView, workflowDelegateTaskId } = await import(pathToFileURL(compile('shared/workflow.ts')).href);
  const { pendingWorkflowApprovalNodeId, workflowApprovalEvidence } = await import(pathToFileURL(compile('shared/workflowApprovalReview.ts')).href);
  const { workflowRunsDir, writeRunRecord } = await import(pathToFileURL(compile('main/workflow/store.ts')).href);
  const root = path.join(tmp, 'fixture');
  fs.mkdirSync(root);
  const rt = new WorkflowRuntime({ workspaceRoot: ws => ws === 'w1' ? root : undefined, now: () => 1000 });
  const put = (runId, extra = {}, target = root) => writeRunRecord(target, {
    graph: new WorkflowGraphEngine({ version: 'graph.v1', id: 'fixture', name: 'Fixture', architecture: 'single',
      nodes: [{ id: 'done', type: 'condition', name: 'done', config: { predicate: { path: 'input.ok', equals: true } } }], edges: [],
      budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60000, maxExpansions: 0 } }, { runId, persist: async () => {}, executeAgent: async () => ({}) }).snapshot,
    version: 1, runId, name: 'fixture', workspaceId: 'w1', depth: 0, status: 'completed',
    args: {}, state: { secret: 'not projected' }, fingerprint: 'fixture', maxDelegates: 10, maxHours: 1,
    startedAt: 1, updatedAt: 2, endedAt: 2, memo: { private: true }, delegates: 0,
    humanWaitMs: 0, resumes: 0, log: Array.from({ length: 45 }, (_, ts) => ({ ts, text: String(ts) })), ...extra
  });
  put('old', { memo: {
    'graph:workflow:opaque': { __child: 'opaque-child', __done: true },
    'graph:workflow:missing': { __child: 'missing-child', __done: true },
  } });
  put('legacy', { graph: undefined });
  put('invalid-graph', { graph: { version: 'graph.v1', runId: 'invalid-graph' } });
  assert.equal(rt.runDetails('w1', 'legacy'), null, 'script-only retained runs are hidden');
  assert.deepEqual(rt.runDetails('w1', 'invalid-graph'), { status: 'corrupt' });
  fs.writeFileSync(path.join(workflowRunsDir(root), 'opaque-child.json'), '{');
  assert.deepEqual(rt.runDetails('w1', 'opaque-child'), { status: 'corrupt' });
  assert.throws(() => rt.get('w1', 'opaque-child'), /无法读取或已损坏/);
  for (let i = 0; i < 12; i++) put(`recent-${i}`, { startedAt: 100 + i });
  put('child', { parentRunId: 'old', status: 'waiting', waiting: 'human', sessions: ['s1'],
    pendingAsk: { askId: 'ask-1', key: 'child-ask', to: 'human', question: 'Continue?', since: 2 } });
  put('grandchild', { parentRunId: 'child', sessions: ['s2'] });
  put('invalid-child', { parentRunId: 'child', graph: { version: 'graph.v1', runId: 'invalid-child' } });
  put('foreign-invalid-child', { parentRunId: 'old', workspaceId: 'w2', graph: {} });
  put('foreign', { parentRunId: 'old', workspaceId: 'w2', sessions: ['s-foreign'] });
  put('orphan', { parentRunId: 'missing' });
  const before = fs.readdirSync(path.join(root, '.muster/scheduler/workflow-runs')).map(n => fs.readFileSync(path.join(root, '.muster/scheduler/workflow-runs', n), 'utf8'));
  const details = rt.runDetails('w1', 'old');
  assert.equal(details.run.runId, 'old');
  assert.equal(details.run.log.length, 30);
  assert.equal(details.run.log[0].ts, 15);
  assert.equal('memo' in details.run, false);
  assert.equal('state' in details.run, false);
  assert.deepEqual(details.descendants.map(r => r.runId).sort(), ['child', 'grandchild']);
  assert.deepEqual(details.unavailableDescendants.sort((a, b) => a.runId.localeCompare(b.runId)), [
    { runId: 'invalid-child', parentRunId: 'child', reason: 'corrupt' },
    { runId: 'missing-child', parentRunId: 'old', reason: 'missing' },
    { runId: 'opaque-child', parentRunId: 'old', reason: 'corrupt' },
  ]);
  assert.deepEqual(rt.runDetails('w1', 'child').descendants.map(r => r.runId), ['grandchild']);
  assert.deepEqual(rt.runDetails('w1', 'child').run.sessions, ['s1']);
  assert.equal(rt.runDetails('w1', 'missing'), null);
  assert.equal(rt.runDetails('w1', 'foreign'), null);
  assert.equal(rt.runDetails('w1', 'foreign-invalid-child'), null);
  assert.throws(() => rt.runDetails('w2', 'old'), /w2/);
  const navigation = rt.navigation('w1');
  assert.equal(navigation.runs.length, 13, 'sidebar uses retained history beyond the composer panel cap');
  assert.equal(navigation.runs[0].runId, 'recent-11');
  assert.equal(navigation.runs.find(r => r.runId === 'old')?.needsInput, true);
  assert.deepEqual(navigation.sessionOwners, { s1: 'old', s2: 'old' });
  assert.ok(navigation.runs.every(run => !Object.hasOwn(run, 'log') && !Object.hasOwn(run, 'pendingAsk')));
  assert.throws(() => rt.navigation('w2'), /w2/);
  assert.deepEqual(fs.readdirSync(path.join(root, '.muster/scheduler/workflow-runs')).map(n => fs.readFileSync(path.join(root, '.muster/scheduler/workflow-runs', n), 'utf8')), before);

  const turnReads = [];
  const reportRoot = path.join(tmp, 'report-fixture');
  fs.mkdirSync(reportRoot);
  const reporting = new WorkflowRuntime({ workspaceRoot: () => reportRoot, now: () => 1000,
    workerTurnEvidence: (workspaceId, sessionId, messageId) => {
      turnReads.push({ workspaceId, sessionId, messageId });
      return { sessionId, messageId, reply: 'Validated the generated report.', finished: true };
    } });
  for (const runId of ['reused-first', 'reused-second']) {
    const graph = new WorkflowGraphEngine({ version: 'graph.v1', id: 'fixture', name: 'Fixture', architecture: 'single',
      nodes: [{ id: 'agent', type: 'agent', name: 'Report agent', task: 'Generate report', isolate: false }], edges: [],
      budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60000, maxExpansions: 0 } },
    { runId, persist: async () => {}, executeAgent: async () => ({}) }).snapshot;
    const output = { summary: `Report for ${runId}` };
    graph.status = 'succeeded';
    graph.nodes.agent = { id: 'agent', status: 'succeeded', output,
      attempts: [{ id: `${runId}:attempt`, creationKey: `${runId}:agent:1`, startedAt: 1, endedAt: 2,
        status: 'succeeded', sessionId: 'same-session', output }] };
    put(runId, { graph, workerOutputProtocol: 'explicit-v1' }, reportRoot);
    const view = reporting.runDetails('w1', runId).run;
    const turn = view.report.turns[`${runId}:attempt`][0];
    assert.equal(turn.messageId, `workflow-assistant-${workflowDelegateTaskId(runId, `graph:delegate:${runId}:agent:1`)}`);
  }
  assert.equal(new Set(turnReads.map(read => read.sessionId)).size, 1);
  assert.equal(new Set(turnReads.map(read => read.messageId)).size, 2);
  assert.equal(reporting.definitionDetails('w1', 'fixture').runs.find(run => run.runId === 'reused-first').preview.text, 'Report for reused-first');

  const completed = (id, output, { status = 'succeeded', endedAt = 2, sessionId, error } = {}) => ({ id, status, output, error, endedAt,
    attempts: [{ id: `${id}:1`, creationKey: `review:${id}:1`, status, startedAt: 1, endedAt, sessionId }] });
  const waiting = (id, startedAt) => ({ id, status: 'waiting-input', attempts: [
    { id: `${id}:1`, creationKey: `review:${id}:1`, status: 'failed', startedAt: 3, endedAt: 4 },
    { id: `${id}:2`, creationKey: `review:${id}:2`, status: 'running', startedAt },
  ] });
  const review = {
    version: 'graph.v1', runId: 'review', status: 'waiting-input', revision: 0,
    definition: {
      nodes: [
        { id: 'audit', name: 'Reviewer', type: 'agent', roleId: 'reviewer' },
        { id: 'older', name: 'Other review', type: 'agent' },
        { id: 'bad', name: 'Failed check', type: 'tool' },
        { id: 'chair', name: 'Chair verdict', type: 'agent' },
        { id: 'switch', name: 'Path', type: 'condition' },
        { id: 'late', name: 'Late reviewer', type: 'agent' },
        { id: 'gate', name: 'Decide', type: 'approval' },
        { id: 'other-gate', name: 'Decide', type: 'approval' },
        { id: 'unrelated', name: 'Unrelated evaluation', type: 'agent' },
      ], roles: [{ id: 'reviewer', name: 'Review role' }], edges: [
        { from: 'audit', to: 'chair' },
        { from: 'older', to: 'switch' },
        { from: 'switch', to: 'chair', condition: { path: 'matched', equals: false } },
        { from: 'bad', to: 'chair', when: 'failure' },
        { from: 'chair', to: 'gate' },
        { from: 'late', to: 'gate', when: 'always' },
      ],
    }, nodes: {
      audit: completed('audit', { text: 'Review evidence' }, { sessionId: 'audit-worker' }),
      older: completed('older', 'Filtered branch'), bad: completed('bad', undefined, { status: 'failed', error: 'Check failed' }),
      chair: { ...completed('chair', { verdict: 'Hold' }, { endedAt: 4 }), startedAt: 2, attempts: [] },
      switch: completed('switch', { matched: true }), late: completed('late', 'Arrived later', { endedAt: 7 }),
      gate: waiting('gate', 5), 'other-gate': waiting('other-gate', 6), unrelated: completed('unrelated', 'Excluded'),
    },
  };
  const record = { runId: 'review', name: 'fixture', status: 'waiting', delegates: 0, maxDelegates: 10,
    startedAt: 1, updatedAt: 5, humanWaitMs: 0, log: [], graph: review,
    pendingAsk: { askId: 'exact-ask', key: 'graph:ask:review:gate:2', to: 'human', question: 'Continue?' } };
  const view = workflowRunView(record, 5, 0, true);
  assert.deepEqual(view.pendingAsk, { askId: 'exact-ask', to: 'human', question: 'Continue?', nodeId: 'gate', attemptId: 'gate:2' });
  assert.equal(pendingWorkflowApprovalNodeId(view), 'gate');
  assert.equal(pendingWorkflowApprovalNodeId({ ...view, pendingAsk: { ...view.pendingAsk, attemptId: 'gate:1' } }), undefined);
  const oldView = { ...view, pendingAsk: { askId: 'old-ask', to: 'human', question: 'Continue?' } };
  assert.equal(pendingWorkflowApprovalNodeId(oldView), undefined, 'an ambiguous old ask is never attached by its display text');
  const oldGraph = { ...review, nodes: { ...review.nodes, 'other-gate': { ...review.nodes['other-gate'], status: 'pending' } } };
  assert.equal(pendingWorkflowApprovalNodeId({ ...oldView, graph: oldGraph }), 'gate');
  assert.deepEqual(workflowApprovalEvidence(review, 'gate'), [
    { nodeId: 'chair', name: 'Chair verdict', direct: true, output: { verdict: 'Hold' }, sessionIds: [] },
    { nodeId: 'audit', name: 'Reviewer', roleName: 'Review role', direct: false, output: { text: 'Review evidence' }, sessionIds: ['audit-worker'] },
    { nodeId: 'bad', name: 'Failed check', direct: false, output: undefined, error: 'Check failed', sessionIds: [] },
  ]);
  assert.deepEqual(workflowApprovalEvidence(review, 'other-gate'), []);
  // Corrupt retained parent relationships must not make the read loop forever.
  put('old', { parentRunId: 'grandchild' });
  assert.equal(rt.runDetails('w1', 'old').descendants.length, 2);
  assert.equal(rt.navigation('w1').runs.length, 12);
  console.log('ok: retained run details, descendants, bounded projection, scope and read-only behavior');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
