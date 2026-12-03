/** Trusted current-session deletion: preview first, then one awaited archive/delete pipeline. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url), ts = require('typescript'), Module = require('node:module');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-archive-delete-'));
const originalLoad = Module._load, originalTs = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename
}).outputText, filename);
Module._load = function(request) {
  if (request === 'electron') return { app: { getPath: () => temp, isReady: () => true }, ipcMain: { handle() {}, on() {} } };
  return originalLoad.apply(this, arguments);
};

try {
  const { SessionsService } = require(path.join(root, 'src/main/sessions.ts'));
  const { NativeSessionHistoryError } = require(path.join(root, 'src/shared/sessionLifecycle.ts'));
  const row = (id, extra = {}) => ({ id, name: id, type: 'terminal', launchKind: 'agent', runtime: 'pi', workspaceId: 'w',
    createdAt: id === 'parent' ? 1 : 2, cwd: temp, lifecycle: 'working', status: 'running', ...extra });
  function setup(rows = [row('parent'), row('child', { parentSessionId: 'parent' }), row('other', { lifecycle: 'idle' })]) {
    const service = Object.create(SessionsService.prototype), events = [];
    const config = { activeWorkspaceId: 'w', workspaces: [{ id: 'w', path: temp }] };
    Object.assign(service, { sessions: rows, activeId: 'parent', config: { get: () => config },
      lastActiveByWs: new Map([['w', 'parent']]), launchTasks: new Map(), launchGen: new Map(), classifyBySession: new Map(),
      get: id => service.sessions.find(s => s.id === id), project: s => s, persist() {}, broadcast() {}, isChatRuntime: () => true,
      resolveWorkspaceId: () => 'w', ptyMgr: { isRunning: () => false, kill() {} }, applyLifecycle(s, next) { s.lifecycle = next; },
      startArchiveCleanup() { throw new Error('combined path must not start background archive cleanup'); },
      releaseTaskWorktreeSession: async s => { events.push(`release:${s.id}`); },
      close(id) { events.push(`close:${id}`); assert(service.sessions.find(s => s.id === id).archived); service.sessions = service.sessions.filter(s => s.id === 'other'); },
      deleteKeepingWorktrees: async rows => { events.push('keep'); assert(rows.every(s => s.archived)); service.sessions = service.sessions.filter(s => s.id === 'other'); }
    });
    return { service, events, config };
  }
  {
    const { service, events } = setup();
    const preview = await service.previewArchiveDelete('parent', 'w');
    assert.equal(preview.active, 2); assert.equal(preview.descendants, 1);
    assert.equal(service.activeId, 'parent'); assert(service.sessions.every(s => !s.archived)); assert.deepEqual(events, []);
    await assert.rejects(service.deletePermanently(['parent'], 'human', { fingerprint: preview.fingerprint }), /Only archived/);
    assert.throws(() => service.deletePreview('parent'), /归档/);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    service.releaseTaskWorktreeSession = async s => { events.push(`release:${s.id}`); await gate; events.push(`released:${s.id}`); };
    const deleting = service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint });
    assert.notEqual(service.activeId, 'parent'); assert.equal(service.activeId, 'other');
    assert(service.sessions.filter(s => s.id !== 'other').every(s => s.archived));
    assert(!events.includes('close:parent'), 'no deletion before awaited release barrier');
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint }), /变化/);
    release(); await deleting;
    assert.equal(events.at(-1), 'close:parent'); assert.equal(service.deletingSessions.size, 0);
  }
  {
    const { service, events } = setup([row('parent', { lifecycle: 'idle' })]);
    const preview = await service.previewArchiveDelete('parent', 'w');
    assert.equal(preview.active, 0);
    await service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint });
    assert.deepEqual(events, ['release:parent', 'close:parent'], 'idle runtimes also release before combined deletion');
  }
  {
    const { service, events, config } = setup();
    const preview = await service.previewArchiveDelete('parent', 'w');
    service.sessions.push(row('late-child', { parentSessionId: 'parent' }));
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint }), /变化/);
    assert(service.sessions.every(s => !s.archived)); assert.deepEqual(events, []);
    service.sessions.pop(); config.activeWorkspaceId = 'different';
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint }), /变化/);
    assert(service.sessions.every(s => !s.archived));
    config.activeWorkspaceId = 'w';
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint, forceWorktrees: true }), /变化/);
    assert(service.sessions.every(s => !s.archived));
  }
  {
    const { service, events } = setup([row('parent', { worktreePath: path.join(temp, 'owned'), worktreeBranch: 'task' })]);
    const preview = await service.previewArchiveDelete('parent', 'w');
    await service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint, keepWorktrees: true });
    assert.deepEqual(events, ['release:parent', 'keep'], 'keep option avoids archive worktree cleanup entirely');
  }
  {
    const { service, events } = setup([row('parent')]);
    service.chatBridge = { nativeHistory: () => ({ describe: s => ({ provider: 'fixture', storageKey: 'profile', ids: [s.id],
      actions: ['archive', 'delete'], permanentDelete: true }) }) };
    service.syncNativeHistory = async (s, action) => { events.push(`${action}:${s.id}`); };
    const preview = await service.previewArchiveDelete('parent', 'w');
    assert.equal(preview.nativeHistory[0].count, 1);
    await service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint });
    assert.deepEqual(events, ['release:parent', 'archive:parent', 'delete:parent', 'close:parent']);
  }
  {
    const { service, events } = setup([row('parent')]);
    service.chatBridge = { nativeHistory: () => ({ describe: s => ({ provider: 'archive-only', storageKey: 'profile', ids: [s.id],
      actions: ['archive'] }), prepare: async (_s, action) => { assert.equal(action, 'archive'); } }) };
    service.syncNativeHistory = async (s, action) => { events.push(`${action}:${s.id}`); };
    const preview = await service.previewArchiveDelete('parent', 'w');
    assert.equal(preview.nativeHistory[0].permanent, false);
    await service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint });
    assert.deepEqual(events, ['release:parent', 'archive:parent', 'close:parent'], 'archive-only native drivers are archived without claiming native permanent deletion');
  }
  {
    const { service } = setup([row('parent')]);
    const preview = await service.previewArchiveDelete('parent', 'w');
    service.releaseTaskWorktreeSession = async () => { throw new NativeSessionHistoryError('writer is busy'); };
    service.sessions[0].worktreePath = path.join(temp, 'new-owner');
    const updated = await service.previewArchiveDelete('parent', 'w');
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: preview.fingerprint }), /变化/);
    await assert.rejects(service.archiveAndDelete('parent', 'w', { fingerprint: updated.fingerprint }), /已归档.*writer is busy/);
    assert(service.sessions[0].archived); assert.equal(service.deletingSessions.size, 0);
  }
  console.log('session-archive-delete: OK (preview, stale scope, release barrier, keep, native order, failures)');
} finally {
  Module._load = originalLoad;
  if (originalTs) require.extensions['.ts'] = originalTs; else delete require.extensions['.ts'];
  fs.rmSync(temp, { recursive: true, force: true });
}
