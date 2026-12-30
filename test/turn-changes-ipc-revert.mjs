/** Delayed revert persistence must not republish cleared or replaced host history. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript'), Module = require('node:module');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'src/main/turnChanges/ipc.ts');
let source = fs.readFileSync(file, 'utf8');
if (process.argv.includes('--baseline-stale-publish')) {
  const guard = 'current.isCurrent() && current.message.turnChanges?.id === snapshotId';
  assert(source.includes(guard));
  source = source.replace(guard, 'true');
}
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const handlers = new Map();
let revertImpl;
const service = { setCollisionHandler() {}, diff: () => 'unexpected legacy diff', revert: (...args) => revertImpl(...args) };
const module = new Module(file);
module.require = name => {
  if (name === '../../shared/ipcRequests') return require('../src/shared/ipcRequests.ts');
  if (name === '../../shared/i18n') return { t: (key, values = {}) => key.replace(/\{\{(\w+)\}\}/g, (_match, field) => String(values[field] ?? '')) };
  if (name === '../workspaceExecutionContext') return { pathWritableInContext: () => true }; // Path policy has real-filesystem coverage in workspace-execution-context.
  if (name === '../ipc/handle') return { handle: (name, callback) => handlers.set(name, callback) };
  if (name === './runtime') return { turnChanges: () => service };
  if (name === './retention') return { latestAvailableSnapshot: async () => { throw new Error('Unexpected disk lookup'); } };
  if (name === '../agentSession/host/base') return {
    syncEntry: (host, entry) => host.sync(entry),
    syncMessageMeta: (host, entry) => host.sync(entry),
    persistEntry: (host, entry) => host.persist(entry)
  };
  if (name === './collisions') return { recordTurnFileCollision() {} };
  return require(name);
};
module._compile(compiled, file);
const { registerTurnChangesIpc } = module.exports;

function fixture(failure) {
  const calls = { syncs: [], persists: [], reverts: [] };
  const message = { id: 'message', role: 'assistant', turnChanges: { id: 'snapshot', state: 'ready', files: [], warnings: [] } };
  const entry = { sessionId: 'gui-session', cwd: root, messages: [message], closed: false };
  const gui = {
    entries: new Map([['gui-session', entry]]),
    getWorkspaceContext: () => ({ writableDirectories: [{ path: root }] }),
    sync: current => {
      calls.syncs.push(current);
      if (failure === 'gui-sync') throw new Error('fixture GUI sync failed');
    },
    persist: current => {
      calls.persists.push(current);
      if (failure === 'gui-persist') throw new Error('fixture GUI persistence failed');
    }
  };
  registerTurnChangesIpc({ agentSessions: gui, orchestrator: { buckets: new Map([['workspace', { display: [message] }]]) } });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  revertImpl = (...args) => { calls.reverts.push(args); return gate; };
  const target = { kind: 'gui', id: 'gui-session', messageId: message.id };
  const pending = handlers.get('turnChanges:revert')({}, target);
  assert.equal(typeof calls.reverts[0][4], 'function', 'current path policy reaches the restore operation');
  assert.deepEqual(calls.reverts.map(args => args.slice(0, 4)), [['snapshot', `gui:${target.id}`, 'message', [root]]]);
  const result = {
    ok: true, restored: ['changed.txt'], conflicts: [],
    summary: { id: 'snapshot', state: 'ready', files: [{ path: 'changed.txt', reverted: true, revertible: false }], warnings: [] }
  };
  return { calls, message, entry, gui, pending, result, release: () => release(result) };
}

const current = fixture();
current.release();
const normal = await current.pending;
assert.deepEqual(normal.restored, ['changed.txt']);
assert.deepEqual(current.message.turnChanges, current.result.summary);
assert.deepEqual(current.calls.syncs, [current.entry]);
assert.deepEqual(current.calls.persists, [current.entry]);

const dispatch = { kind: 'dispatch', id: 'workspace', messageId: 'message' };
assert.deepEqual(await handlers.get('turnChanges:list')({}, dispatch), { ok: true, entries: [] });
assert.equal(handlers.get('turnChanges:diff')({}, { target: dispatch, file: 'changed.txt' }).ok, false);
assert.deepEqual(await handlers.get('turnChanges:revert')({}, dispatch), {
  ok: false, restored: [], conflicts: [], error: '本轮改动快照不可用'
});
assert.equal(current.calls.reverts.length, 1, 'a legacy dispatch summary never reaches file restoration');

const published = calls => calls.syncs.length + calls.persists.length;
const stale = [
  ['clear', f => { f.entry.messages = []; }],
  ['closed', f => { f.entry.closed = true; }],
  ['removed entry', f => { f.gui.entries.delete('gui-session'); }],
  ['replaced entry', f => { f.gui.entries.set('gui-session', { ...f.entry }); }],
  ['replaced message', f => { f.entry.messages = [{ ...f.message }]; }],
  ['changed snapshot', f => { f.message.turnChanges = { ...f.message.turnChanges, id: 'another-snapshot' }; }],
  ['removed snapshot', f => { delete f.message.turnChanges; }]
];
for (const [name, mutate] of stale) {
  const f = fixture();
  mutate(f);
  const unchanged = f.message.turnChanges;
  assert.equal(published(f.calls), 0, `${name}: no publication while persistence is pending`);
  f.release();
  const result = await f.pending;
  assert.equal(result.ok, true, `${name}: actual restoration result survives stale UI`);
  assert.deepEqual(result.restored, ['changed.txt']);
  assert.equal(published(f.calls), 0, `${name}: removed history must not be published or persisted`);
  assert.equal(f.message.turnChanges, unchanged, `${name}: do not overwrite a stale message or new snapshot`);
}

for (const failure of ['gui-sync', 'gui-persist']) {
  const f = fixture(failure);
  f.release();
  const result = await f.pending;
  assert.equal(result.ok, false, failure);
  assert.match(result.error, /界面同步失败/, failure);
  assert.deepEqual(result.restored, ['changed.txt'], `${failure}: publication failure must retain already restored files`);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.summary, f.result.summary);
  assert.equal(f.message.turnChanges.files[0].reverted, true);
}
assert.equal(handlers.has('turnChanges:prewarmScheduler'), false, 'review no longer registers a workspace prewarm IPC');
console.log('turn-changes-ipc-revert: GUI deferred persistence and rejection of legacy dispatch review passed');
