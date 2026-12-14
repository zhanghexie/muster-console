import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-catalog-'));
const runtimes = [];
try {
  const compile = createSharedCompiler(repo, tmp);
  const { WorkflowRuntime } = await import(pathToFileURL(compile('main/workflow/runtime.ts')).href);
  const { loadWorkflow, workflowsDir } = await import(pathToFileURL(compile('main/workflow/store.ts')).href);
  const root = path.join(tmp, 'workspace');
  const changed = [];
  const workspaceRoots = new Map([['ws', root]]);
  const trust = new Map();
  const runtime = new WorkflowRuntime({
    workspaceIds: () => [...workspaceRoots.keys()], workspaceRoot: ws => workspaceRoots.get(ws),
    emit() {}, delegate: async () => { throw Error('fixture uses no Worker'); }, executeTool: async () => ({}),
    ensureTrusted: async (_ws, wf) => { trust.set(wf.name, wf.fingerprint); return { source: 'user-confirmed', fingerprint: wf.fingerprint, approvalId: 'fixture-trust' }; },
    trustState: (_ws, name, fingerprint) => trust.get(name) === fingerprint ? 'trusted' : trust.has(name) ? 'changed' : 'never',
    onChange: ws => changed.push(ws),
  });
  runtimes.push(runtime);
  const definition = {
    version: 'graph.v1', id: 'inspection', name: 'Initial display name', architecture: 'single',
    inputs: [{ name: 'flag', type: 'boolean', required: true, default: true },
      { name: 'text', type: 'string', default: 'preset' }, { name: 'payload', type: 'json' },
      { name: 'count', type: 'number', default: 3 }],
    triggers: { schedule: 'every 5m', on: { kind: 'phase' }, cooldownMinutes: 3 },
    nodes: [{ id: 'check', name: 'Check', type: 'condition', config: { predicate: { path: 'input.flag', equals: true } } }], edges: [],
    budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60_000, maxExpansions: 0 },
  };
  const write = (directory, data) => {
    const dir = path.join(workflowsDir(directory), data.id);
    fs.mkdirSync(dir, { recursive: true });
    const graph = path.join(dir, 'graph.json');
    fs.writeFileSync(graph, JSON.stringify(data));
    return graph;
  };
  const details = () => runtime.definitionDetails('ws', definition.id);
  assert.deepEqual(runtime.navigation('ws'), { definitions: [], runs: [], sessionOwners: {} });
  assert.equal(details(), null);

  const graph = write(root, definition);
  const initial = details();
  assert.deepEqual(runtime.navigation('ws').definitions, [{ workflowId: 'inspection', name: 'Initial display name', available: true, activeCount: 0, needsInput: false }]);
  assert.deepEqual(initial.inputs, definition.inputs);
  assert.deepEqual(initial.topology.nodes[0].predicate, { path: 'input.flag', equals: true });
  assert.equal(initial.topology.nodes[0].config, undefined);
  assert.equal(initial.nodes.length, 0, 'displaying a predicate must not make the condition editable');
  assert.equal(initial.schedule, 'every 5m');
  assert.equal(initial.scheduleSessionMode, 'new', 'legacy schedules keep creating fresh Workers');
  assert.equal(initial.definition.name, definition.id);
  assert.equal(initial.definition.description, definition.name);
  trust.set('inspection', initial.definition.fingerprint);

  const edit = { fingerprint: initial.definition.fingerprint, displayName: '  Edited title ', schedule: ' daily 09:00 ',
    inputDefaults: { flag: { value: false }, text: { value: '' }, payload: { value: null }, count: { remove: true } } };
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, schedule: 'tomorrow' }), /无法识别/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, scheduleSessionMode: 'unknown' }), /配置不合法/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, inputDefaults: { flag: { value: 'false' } } }), /Invalid input type/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, inputDefaults: { flag: { remove: true } } }), /必填输入/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, inputDefaults: { payload: { value: new Date() } } }), /有效 JSON/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, inputDefaults: { missing: { value: 2 } } }), /找不到工作流输入/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...edit, nodes: [] }), /配置不合法/);
  assert.equal(fs.readFileSync(graph, 'utf8'), JSON.stringify(definition));

  assert.equal(runtime.updateDefinition('ws', 'inspection', edit), true);
  assert.deepEqual(changed, ['ws']);
  const updated = details();
  assert.equal(updated.definition.trust, 'changed');
  assert.equal(updated.definition.description, 'Edited title');
  assert.equal(updated.schedule, 'daily 09:00');
  assert.deepEqual(updated.inputs.map(input => input.default), [false, '', null, undefined]);
  assert.equal(Object.hasOwn(updated.inputs[3], 'default'), false);
  const saved = JSON.parse(fs.readFileSync(graph, 'utf8'));
  assert.deepEqual(saved.triggers, { ...definition.triggers, schedule: 'daily 09:00' });
  assert.deepEqual(saved.nodes, definition.nodes);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', edit), /定义已变化/);
  const currentEdit = { ...edit, fingerprint: updated.definition.fingerprint };
  assert.equal(runtime.updateDefinition('ws', 'inspection', currentEdit), false);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...currentEdit, inputDefaults: { flag: { remove: true } } }), /定时触发/);
  assert.throws(() => runtime.updateDefinition('ws', 'inspection', { ...currentEdit, schedule: '', inputDefaults: { flag: { remove: true } } }), /事件触发/);
  assert.equal(runtime.updateDefinition('ws', 'inspection', { ...currentEdit, scheduleSessionMode: 'reuse' }), true);
  assert.equal(details().scheduleSessionMode, 'reuse');
  assert.equal(runtime.list('ws').workflows[0].scheduleSessionMode, 'reuse');
  assert.deepEqual(JSON.parse(fs.readFileSync(graph, 'utf8')).triggers, { ...saved.triggers, scheduleSessionMode: 'reuse' });
  const reuseEdit = { ...currentEdit, fingerprint: details().definition.fingerprint, inputDefaults: {} };
  assert.equal(runtime.updateDefinition('ws', 'inspection', reuseEdit), false, 'older clients can omit the mode without resetting it');
  assert.equal(runtime.updateDefinition('ws', 'inspection', { ...reuseEdit, schedule: '' }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(graph, 'utf8')).triggers, { on: { kind: 'phase' }, cooldownMinutes: 3 });

  const outside = path.join(tmp, 'external');
  const outsideGraph = write(outside, { ...definition, id: 'outside' });
  const linked = path.join(workflowsDir(root), 'outside');
  fs.symlinkSync(path.dirname(outsideGraph), linked, process.platform === 'win32' ? 'junction' : 'dir');
  const outsideFingerprint = loadWorkflow(outside, 'outside').fingerprint;
  assert.throws(() => runtime.updateDefinition('ws', 'outside', { ...edit, fingerprint: outsideFingerprint }), /当前工作区目录/);
  assert.equal(loadWorkflow(outside, 'outside').fingerprint, outsideFingerprint);

  const raceDefinition = { ...definition, id: 'conflict' };
  const racing = write(root, raceDefinition);
  const racingFingerprint = loadWorkflow(root, 'conflict').fingerprint;
  const originalRename = fs.renameSync;
  let attemptedRename = false;
  fs.renameSync = (from, to) => {
    if (to === racing && !attemptedRename) {
      attemptedRename = true;
      write(root, { ...raceDefinition, name: 'External edit during retry' });
      throw Object.assign(new Error('synthetic rename lock'), { code: 'EBUSY' });
    }
    return originalRename(from, to);
  };
  try {
    assert.throws(() => runtime.updateDefinition('ws', 'conflict', { ...edit, fingerprint: racingFingerprint }), /定义已变化/);
  } finally { fs.renameSync = originalRename; }
  assert.equal(attemptedRename, true);
  assert.equal(loadWorkflow(root, 'conflict').def.description, 'External edit during retry');
  assert.deepEqual(fs.readdirSync(path.dirname(racing)), ['graph.json']);

  await assert.rejects(runtime.startDefinition('ws', 'inspection', {}, updated.definition.fingerprint), /定义已变化/);
  const runId = await runtime.startDefinition('ws', 'inspection', { flag: true }, details().definition.fingerprint);
  assert.ok(runId);
  assert.equal(details().runs.find(run => run.runId === runId)?.trigger, 'manual');
  fs.writeFileSync(graph, '{invalid');
  assert.ok(details().definition.errors.length);
  assert.equal(runtime.navigation('ws').definitions.find(row => row.workflowId === 'inspection').available, true);
  fs.unlinkSync(graph);
  assert.equal(details().definition, null);
  const removed = runtime.navigation('ws').definitions.find(row => row.workflowId === 'inspection');
  assert.equal(removed.name, 'Edited title');
  assert.equal(removed.available, false);

  const reference = `wr1.${'a'.repeat(32)}`;
  const team = {
    version: 'graph.v1', id: 'editable-team', name: 'Editable team', architecture: 'team',
    inputs: [{ name: 'approval', type: 'string', default: 'Dynamic approval' }],
    roles: [{ id: 'lead', name: 'Lead', responsibility: 'Original role', coordinator: true, routing: { tier: 'standard' } }],
    nodes: [
      { id: 'gate', name: 'Gate', type: 'approval', config: { question: 'Approve?', expiresAfterMs: 50_000 } },
      { id: 'agent', name: 'Agent', type: 'agent', task: 'Original task', isolate: true, roleId: 'lead', groupId: 'work', routing: { targetRef: reference } },
      { id: 'repeat', name: 'Repeat', type: 'repeat', task: 'Original repeat', isolate: false, roleId: 'lead', config: { maxIterations: 2 } },
      { id: 'decision', name: 'Decision', type: 'decision', config: { question: 'Which result?', options: ['accept', 'reject'], multi: false } },
      { id: 'bound', name: 'Dynamic gate', type: 'approval', config: { bindings: { question: 'input.approval' } } },
    ],
    edges: [{ from: 'gate', to: 'agent' }, { from: 'agent', to: 'repeat' }, { from: 'repeat', to: 'decision' },
      { from: 'decision', to: 'bound', condition: { path: '$', equals: 'accept' } }],
    budget: { maxNodes: 5, maxConcurrency: 1, maxDurationMs: 60_000, maxExpansions: 0 },
  };
  const teamFile = write(root, team);
  const teamDetails = () => runtime.definitionDetails('ws', team.id);
  const teamBefore = teamDetails();
  const expectedReference = { targetRef: reference };
  const durableTarget = { target: { harnessId: 'claude', surface: 'gui', runtimeId: 'claude',
    model: { providerId: 'native', modelId: 'example' } } };
  assert.deepEqual(teamBefore.roles, team.roles);
  assert.deepEqual(teamBefore.topology, {
    nodes: [
      { id: 'gate', name: 'Gate', type: 'approval' },
      { id: 'agent', name: 'Agent', type: 'agent', roleId: 'lead', groupId: 'work' },
      { id: 'repeat', name: 'Repeat', type: 'repeat', roleId: 'lead' },
      { id: 'decision', name: 'Decision', type: 'decision' },
      { id: 'bound', name: 'Dynamic gate', type: 'approval' },
    ],
    edges: team.edges,
    roles: [{ id: 'lead', name: 'Lead' }],
  });
  assert.deepEqual(teamBefore.nodes, [
    { id: 'gate', name: 'Gate', type: 'approval', question: 'Approve?' },
    { id: 'agent', name: 'Agent', type: 'agent', task: 'Original task', isolate: true, roleId: 'lead', routing: expectedReference },
    { id: 'repeat', name: 'Repeat', type: 'repeat', task: 'Original repeat', isolate: false, roleId: 'lead' },
    { id: 'decision', name: 'Decision', type: 'decision', question: 'Which result?' },
  ]);
  const oldTeamRun = await runtime.startDefinition('ws', team.id, {}, teamBefore.definition.fingerprint);
  const teamEdit = { fingerprint: teamBefore.definition.fingerprint, displayName: team.name, schedule: '', inputDefaults: {} };
  for (const [invalid, error] of [
    [{ nodeEdits: { missing: { task: 'Fake' } } }, /找不到工作流节点/],
    [{ roleEdits: { missing: { responsibility: 'Fake' } } }, /找不到工作流角色/],
    [{ nodeEdits: { agent: { type: 'approval' } } }, /节点配置不合法/],
    [{ nodeEdits: { repeat: { config: { maxIterations: 50 } } } }, /节点配置不合法/],
    [{ nodeEdits: { agent: { roleId: 'other' } } }, /节点配置不合法/],
    [{ nodeEdits: { gate: { routing: { tier: 'x' } } } }, /节点配置不合法/],
    [{ nodeEdits: { agent: { task: '  ' } } }, /提示词不能为空/],
    [{ nodeEdits: { agent: { isolate: 'true' } } }, /隔离配置不合法/],
    [{ nodeEdits: { bound: { question: 'Overwrite binding?' } } }, /不支持编辑/],
    [{ nodeEdits: { decision: { question: 'x'.repeat(2001) } } }, /超过 2000/],
    [{ roleEdits: { lead: { coordinator: false } } }, /角色配置不合法/],
    [{ roleEdits: { lead: { routing: { tier: 'standard', targetRef: reference } } } }, /Invalid role routing/],
    [{ nodeEdits: { agent: { routing: { target: { ...durableTarget.target, permission: 'arbitrary' } } } } }, /Invalid node routing/],
  ]) {
    assert.throws(() => runtime.updateDefinition('ws', team.id, { ...teamEdit, ...invalid }), error);
    assert.equal(fs.readFileSync(teamFile, 'utf8'), JSON.stringify(team));
  }
  const prompt = 'Audit these outputs.\n  Preserve the indentation.';
  const patch = { ...teamEdit, nodeEdits: {
    gate: { question: 'Can we proceed?' }, agent: { task: prompt, routing: null, isolate: false },
    repeat: { task: 'Repeat the new work', routing: durableTarget }, decision: { question: 'Which evidence is stronger?' },
  }, roleEdits: { lead: { responsibility: 'Resolve disputes in the evidence.', routing: { tier: 'expert' } } } };
  assert.equal(runtime.updateDefinition('ws', team.id, patch), true);
  const editedTeam = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
  const { routing: oldRoute, ...oldAgent } = team.nodes[1];
  assert.deepEqual(oldRoute, expectedReference);
  assert.deepEqual(editedTeam, { ...team,
    roles: [{ ...team.roles[0], responsibility: 'Resolve disputes in the evidence.', routing: { tier: 'expert' } }],
    nodes: [
      { ...team.nodes[0], config: { ...team.nodes[0].config, question: 'Can we proceed?' } },
      { ...oldAgent, task: prompt, isolate: false },
      { ...team.nodes[2], task: 'Repeat the new work', routing: durableTarget },
      { ...team.nodes[3], config: { ...team.nodes[3].config, question: 'Which evidence is stronger?' } },
      team.nodes[4],
    ],
  });
  assert.equal(teamDetails().definition.trust, 'changed');
  assert.equal(teamDetails().nodes.find(node => node.id === 'agent').task, prompt);
  assert.deepEqual(teamDetails().topology, teamBefore.topology, 'editing tasks and routing preserves the configuration map');
  assert.throws(() => runtime.updateDefinition('ws', team.id, patch), /定义已变化/);
  assert.deepEqual(runtime.runDetails('ws', oldTeamRun).run.graph.definition, team, 'an active run retains the original prompt and routing');

  const timersWithWarnings = [
    { id: 'malformed-timer', schedule: ' tomorrow ', inputs: team.inputs, replacement: 'next month', error: /无法识别/ },
    { id: 'dormant-timer', schedule: ' every 10m ', inputs: [{ name: 'approval', type: 'string', required: true }],
      replacement: 'every 15m', error: /定时触发/ },
  ];
  for (const { id, schedule, inputs, replacement, error } of timersWithWarnings) {
    const dormant = { ...team, id, inputs, triggers: { schedule } };
    const dormantFile = write(root, dormant);
    const before = runtime.definitionDetails('ws', id);
    assert.match(before.definition.warnings[0], /schedule 未生效/);
    assert.equal(before.definition.schedule, undefined);
    const patch = { ...teamEdit, fingerprint: before.definition.fingerprint, schedule: before.schedule.trim(),
      nodeEdits: { agent: { task: prompt } }, roleEdits: { lead: { routing: durableTarget } } };
    assert.throws(() => runtime.updateDefinition('ws', id, { ...patch, schedule: replacement }), error);
    assert.equal(runtime.updateDefinition('ws', id, patch), true);
    const edited = JSON.parse(fs.readFileSync(dormantFile, 'utf8'));
    assert.deepEqual(edited.triggers, dormant.triggers, 'prompt and routing edits preserve the untouched timer literal');
    assert.equal(edited.nodes.find(node => node.id === 'agent').task, prompt);
    assert.deepEqual(edited.roles[0].routing, durableTarget);
    assert.deepEqual(runtime.definitionDetails('ws', id).definition.warnings, before.definition.warnings);
  }

  const seen = [];
  const externalRoot = path.join(tmp, 'new-workspace');
  const observedRoots = new Map([['new', externalRoot]]);
  const watcher = new WorkflowRuntime({ workspaceIds: () => [...observedRoots.keys()], workspaceRoot: ws => observedRoots.get(ws), onChange: ws => seen.push(ws) });
  runtimes.push(watcher);
  watcher.start();
  const untilChanges = async count => {
    const deadline = Date.now() + 2_700;
    while (seen.length < count && Date.now() < deadline) await delay(25);
    assert.equal(seen.length, count);
  };
  const external = write(externalRoot, definition);
  await untilChanges(1);
  assert.deepEqual(seen, ['new']);
  fs.writeFileSync(external, JSON.stringify({ ...definition, name: 'Written by AI' }));
  await untilChanges(2);
  fs.unlinkSync(external);
  await untilChanges(3);
  observedRoots.delete('new');
  const anotherRoot = path.join(tmp, 'another-workspace');
  observedRoots.set('another', anotherRoot);
  write(anotherRoot, definition);
  await untilChanges(4);
  assert.deepEqual(seen, ['new', 'new', 'new', 'another']);
  watcher.stop();
  write(anotherRoot, { ...definition, name: 'After stop' });
  await delay(1_100);
  assert.equal(seen.length, 4);
  console.log('ok: definition-first navigation, topology-preserving prompt and routing edits, trust version binding, retained history and external catalog updates');
} finally {
  await Promise.all(runtimes.map(runtime => runtime.shutdown()));
  fs.rmSync(tmp, { recursive: true, force: true });
}
