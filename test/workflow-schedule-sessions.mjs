import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-schedule-sessions-'));
const root = path.join(temp, 'workspace');
let runtime;
try {
  const compile = createSharedCompiler(repo, temp);
  const load = file => import(pathToFileURL(compile(file)).href);
  const { WorkflowRuntime } = await load('main/workflow/runtime.ts');
  const { readRunRecord, readTriggerState, workflowFingerprint, workflowsDir, writeTriggerState } = await load('main/workflow/store.ts');
  const write = definition => {
    const directory = path.join(workflowsDir(root), definition.id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'graph.json'), JSON.stringify(definition));
  };
  const worker = { type: 'agent', id: 'work', name: 'Worker', task: 'Check current scheduled state', isolate: false };
  const budget = { maxNodes: 4, maxConcurrency: 3, maxDurationMs: 60_000, maxExpansions: 0 };
  const child = { version: 'graph.v1', id: 'child', name: 'Child', architecture: 'graph', edges: [], budget,
    nodes: [{ ...worker, type: 'repeat', config: { maxIterations: 2 } }] };
  const main = { version: 'graph.v1', id: 'main', name: 'Main', architecture: 'graph', edges: [], budget,
    triggers: { schedule: 'every 5m' }, nodes: [worker, ...['left', 'right'].map(id => ({
      id, name: id, type: 'workflow', config: { workflow: 'child' }
    }))] };
  const single = { ...main, id: 'single', nodes: [worker], triggers: { schedule: 'every 5m', scheduleSessionMode: 'reuse' } };
  write(main); write(child);
  let now = Date.now(), next = 0, outcome = 'completed', loseDispatch = false;
  const statuses = new Map(), receipts = [], checks = [], deleted = [];
  const deps = {
    workspaceIds: () => ['ws'], workspaceRoot: () => root,
    trustState: () => 'trusted', ensureTrusted: async (_ws, wf) => ({ source: 'existing-trust', fingerprint: wf.fingerprint }), emit() {}, now: () => now,
    preflightWorkerOutput: async (_ws, definition, _signal, reuse) => checks.push({ id: definition.id, reuse }),
    workerExecutionStatus: (_ws, id) => ({ status: statuses.get(id) }),
    stopGraphWorker: async () => {}, deleteSessionAsHuman: async (_ws, id) => deleted.push(id),
    executeTool: async () => ({ ok: true }),
    delegate: async (ws, input) => {
      const sessionId = input.reuseSessionId ?? `worker-${++next}`;
      receipts.push({ ...input, sessionId });
      if (loseDispatch) return new Promise(() => {});
      statuses.set(sessionId, outcome);
      runtime.submitWorkerOutput({ workspaceId: ws, sessionId, runId: input.runId, nodeId: input.nodeId,
        attemptId: input.attemptId, creationKey: input.creationKey }, { output: { submitted: input.runId } });
      return { sessionId, taskId: input.creationKey };
    }
  };
  const until = async (fn, label) => {
    const timeout = Date.now() + 4000;
    while (Date.now() < timeout) { const value = fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 5)); }
    throw new Error(`Waiting for ${label}`);
  };
  const record = id => readRunRecord(root, id);
  const ended = id => until(() => record(id)?.endedAt !== undefined && record(id), `run ${id}`);
  const allSessions = run => {
    const [left, right] = ['left', 'right'].map(id => {
      const call = run.graph.nodes[id].attempts[0];
      const childId = `wf-${workflowFingerprint(run.runId, `graph:workflow:${call.creationKey}`)}`;
      return record(childId).graph.nodes.work.attempts[0].sessionIds;
    });
    return [run.graph.nodes.work.attempts[0].sessionId, ...left, ...right];
  };
  const start = (name, trigger = 'schedule') => {
    now += 5 * 60_000;
    return runtime.startRun('ws', name, {}, { trigger });
  };
  runtime = new WorkflowRuntime(deps);
  const first = await ended((await start('main')).runId);
  const original = allSessions(first);
  assert.equal(new Set(original).size, 5, 'each call site and repeat round gets its own initial session');
  assert.ok(receipts.every(item => !item.reuseSessionId && !item.reuseScheduledSessions));
  main.triggers.scheduleSessionMode = 'reuse';
  write(main);
  const second = await ended((await start('main')).runId);
  assert.equal(second.status, 'completed', second.error);
  assert.deepEqual(allSessions(second), original);
  assert.equal(checks.filter(item => item.reuse).length, 3, 'parent and both child starts use continuation preflight');
  assert.equal(receipts.filter(item => item.reuseScheduledSessions && item.reuseSessionId).length, 5);
  assert.notDeepEqual(first.graph.nodes.work.output, second.graph.nodes.work.output, 'only chat context is reused');
  const manual = await ended((await start('main', 'manual')).runId);
  assert.ok(allSessions(manual).every(id => !original.includes(id)));
  assert.equal(Object.keys(readTriggerState(root).main.workerSessions).length, 5);
  assert.equal(runtime.clearRuns('ws'), 3);
  await runtime.shutdown();
  runtime = new WorkflowRuntime(deps);
  const restored = await ended((await start('main')).runId);
  assert.deepEqual(allSessions(restored), original, 'clearing run history and reconnecting the runtime preserves continuation');

  write(single);
  const patrol = await ended((await start('single')).runId);
  const sessionId = patrol.graph.nodes.work.attempts[0].sessionId;
  outcome = 'failed';
  const failure = await ended((await start('single')).runId);
  assert.equal(failure.status, 'failed');
  assert.equal(failure.graph.nodes.work.attempts[0].sessionId, sessionId);
  outcome = 'completed';
  await runtime.graphControl('ws', failure.runId, 'retry', { nodeId: 'work', revision: failure.graph.revision });
  const retried = await ended(failure.runId);
  assert.equal(retried.status, 'completed', retried.error);
  assert.equal(retried.graph.nodes.work.attempts[1].sessionId, sessionId, 'a settled failed attempt does not reserve its session');

  loseDispatch = true;
  const interrupted = await start('single');
  await until(() => receipts.some(item => item.runId === interrupted.runId), 'dispatch pending with original candidate');
  const pending = Object.values(record(interrupted.runId).memo).find(value => value?.__pending);
  assert.equal(pending?.reuseSessionId, sessionId);
  await runtime.shutdown();
  const cached = readTriggerState(root);
  Object.values(cached.single.workerSessions)[0].sessionId = 'a-different-session';
  writeTriggerState(root, cached);
  loseDispatch = false;
  runtime = new WorkflowRuntime(deps);
  runtime.resumeAll();
  const resumed = await ended(interrupted.runId);
  assert.equal(resumed.status, 'completed', resumed.error);
  assert.equal(resumed.graph.nodes.work.attempts[0].sessionId, sessionId, 'recovery reuses the recorded dispatch decision');

  outcome = 'running';
  const cancelled = await start('single');
  await until(() => record(cancelled.runId)?.graph.nodes.work.attempts[0]?.sessionId === sessionId, 'reused session is associated');
  const cleanup = await runtime.cancel('ws', cancelled.runId, 'fixture', { closeSessions: true, initiatedBy: 'human' });
  assert.deepEqual(cleanup.preservedSessions, [sessionId]);
  assert.deepEqual(deleted, []);
  console.log('workflow-schedule-sessions: scheduled affinity, nested and repeated workers, history cleanup, restart, retry and cancellation');
} finally {
  await runtime?.shutdown();
  fs.rmSync(temp, { recursive: true, force: true });
}
