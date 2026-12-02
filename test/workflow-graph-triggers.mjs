/** Native graph triggers use the production loader/runtime and isolated temporary fixtures. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-graph-triggers-'));
let runtime;
try {
  const compile = createSharedCompiler(repo, tmp);
  const { WorkflowRuntime } = await import(pathToFileURL(compile('main/workflow/runtime.ts')).href);
  const { loadWorkflow, listWorkflows, workflowsDir, readRunRecord, listRunRecords, workflowRunsDir } = await import(pathToFileURL(compile('main/workflow/store.ts')).href);
  const root = path.join(tmp, 'workspace');
  const write = (id, triggers, inputs = []) => {
    const definition = { version: 'graph.v1', id, name: id, architecture: 'single', inputs, triggers,
      nodes: [{ id: 'check', name: 'check', type: 'condition', config: { predicate: { path: 'input.event.kind', equals: 'phase' } } }], edges: [],
      budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60000, maxExpansions: 0 } };
    const dir = path.join(workflowsDir(root), id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(definition));
    return loadWorkflow(root, id);
  };
  let loaded = write('validation', { schedule: 'every 5m', on: { kind: 'phase' }, cooldownMinutes: 2.8 });
  assert.equal(loaded.def.schedule.intervalMinutes, 5);
  assert.deepEqual(loaded.def.on, { kind: 'phase' });
  assert.equal(loaded.def.cooldownMin, 2);
  assert.deepEqual(loaded.warnings, []);
  const firstFingerprint = loaded.fingerprint;
  const legacyDirectory = path.join(workflowsDir(root), 'legacy');
  fs.mkdirSync(legacyDirectory);
  fs.writeFileSync(path.join(legacyDirectory, 'WORKFLOW.md'), '---\nname: legacy\ndescription: old script\n---');
  fs.writeFileSync(path.join(legacyDirectory, 'run.mjs'), 'throw new Error("must never execute");');
  const legacyFiles = fs.readdirSync(legacyDirectory).map(file => fs.readFileSync(path.join(legacyDirectory, file), 'utf8'));
  assert.deepEqual(listWorkflows(root).map(workflow => workflow.name), ['validation']);
  assert.equal(loadWorkflow(root, 'legacy').graph, undefined);
  assert.match(loadWorkflow(root, 'legacy').errors[0], /graph.json/);
  fs.writeFileSync(path.join(legacyDirectory, 'graph.json'), '{invalid');
  assert.equal(loadWorkflow(root, 'legacy').def, undefined, 'an invalid graph never falls back to adjacent script files');
  fs.unlinkSync(path.join(legacyDirectory, 'graph.json'));
  assert.equal('docPath' in loaded || 'scriptPath' in loaded, false);
  assert.equal(loaded.graphPath, path.join(workflowsDir(root), 'validation', 'graph.json'));
  fs.mkdirSync(workflowRunsDir(root), { recursive: true });
  const legacyRecord = JSON.stringify({ version: 1, runId: 'legacy-run', name: 'legacy', workspaceId: 'ws', status: 'running' });
  const legacyRecordPath = path.join(workflowRunsDir(root), 'legacy-run.json');
  fs.writeFileSync(legacyRecordPath, legacyRecord);
  assert.equal(readRunRecord(root, 'legacy-run'), null);
  assert.deepEqual(listRunRecords(root), []);
  assert.equal(fs.readFileSync(legacyRecordPath, 'utf8'), legacyRecord, 'legacy records are ignored without rewriting');
  assert.deepEqual(fs.readdirSync(legacyDirectory).map(file => fs.readFileSync(path.join(legacyDirectory, file), 'utf8')), legacyFiles);
  assert.notEqual(write('validation', { schedule: 'every 10m' }).fingerprint, firstFingerprint, 'trigger changes require renewed fingerprint trust');
  loaded = write('validation', { schedule: 'every 1m', on: { kind: 'workflow' }, cooldownMinutes: 0 });
  assert.equal(loaded.def.schedule, undefined); assert.equal(loaded.def.on, undefined);
  assert.equal(loaded.def.cooldownMin, 10); assert.equal(loaded.warnings.length, 3);
  loaded = write('validation', { schedule: 'every 5m', on: { kind: 'phase' } }, [{ name: 'goal', type: 'string', required: true }]);
  assert.equal(loaded.def.schedule, undefined); assert.equal(loaded.def.on, undefined); assert.equal(loaded.warnings.length, 2);
  loaded = write('validation', { schedule: 'every 5m', on: { kind: 'phase' } }, [{ name: 'event', type: 'json', required: true }]);
  assert.equal(loaded.def.schedule, undefined); assert.deepEqual(loaded.def.on, { kind: 'phase' });
  loaded = write('validation', { schedule: 'every 5m' }, [{ name: 'goal', type: 'string', required: true, default: 'default' }]);
  assert.ok(loaded.def.schedule, 'defaulted inputs do not prevent schedule activation');
  fs.rmSync(path.join(workflowsDir(root), 'validation'), { recursive: true, force: true });

  write('scheduled', { schedule: 'every 5m' });
  write('evented', { on: { kind: 'phase', trigger: 'done' }, cooldownMinutes: 1 }, [{ name: 'event', type: 'json', required: true }]);
  let now = Date.now(), trust = 'never';
  const emitted = [];
  runtime = new WorkflowRuntime({ workspaceIds: () => ['ws'], workspaceRoot: () => root,
    emit: (_ws, event) => emitted.push(event), trustState: () => trust,
    ensureTrusted: async () => { throw new Error('automatic triggers must never request trust'); },
    now: () => now, setInterval: () => 0, clearInterval: () => {},
    delegate: async () => { throw new Error('condition-only fixture needs no Worker'); }, executeTool: async () => ({}) });
  const runs = name => runtime.overview('ws').recent.filter(run => run.name === name);
  assert.ok(runtime.list('ws').workflows.find(workflow => workflow.name === 'scheduled').schedule);
  const eventOverview = runtime.overview('ws').workflows.find(workflow => workflow.name === 'evented');
  assert.ok(eventOverview.on); assert.equal(eventOverview.cooldownMin, 1);
  const until = async predicate => {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
    throw new Error('trigger run did not settle');
  };
  runtime.checkTriggers();
  runtime.onEvent('ws', { kind: 'phase', trigger: 'done', sessionId: 'external' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(runs('scheduled').length + runs('evented').length, 0);
  trust = 'trusted'; runtime.checkTriggers();
  now += 5 * 60000; runtime.checkTriggers();
  await until(() => runs('scheduled').length === 1);
  assert.equal(runs('scheduled')[0].trigger, 'schedule');
  runtime.setTriggersEnabled('ws', 'scheduled', false);
  assert.equal(runtime.overview('ws').workflows.find(workflow => workflow.name === 'scheduled').triggersDisabled, true);
  now += 5 * 60000; runtime.checkTriggers();
  assert.equal(runs('scheduled').length, 1);
  const event = { kind: 'phase', trigger: 'done', sessionId: 'external' };
  runtime.onEvent('ws', event);
  await until(() => runs('evented').length === 1);
  const eventRun = runtime.runDetails('ws', runs('evented')[0].runId).run;
  assert.equal(eventRun.trigger, 'event'); assert.deepEqual(eventRun.graph.input.event, event);
  runtime.onEvent('ws', event);
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(runs('evented').length, 1);
  now += 60000; runtime.onEvent('ws', event);
  await until(() => runs('evented').length === 2);
  trust = 'changed'; now += 60000; runtime.onEvent('ws', event); runtime.onEvent('ws', event);
  assert.equal(emitted.filter(event => event.trigger === 'trigger_blocked').length, 1);
  console.log('workflow-graph-triggers: native parsing, trust, schedule, event payload, cooldown and disable passed');
} finally {
  await runtime?.shutdown();
  fs.rmSync(tmp, { recursive: true, force: true });
}
