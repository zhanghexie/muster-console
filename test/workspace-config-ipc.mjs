/** Workspace IPC protects root changes and updates file watches when edits succeed. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { writeElectronStub, readModuleSources } from './helpers/electron-stub.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-config-ipc-'));
const output = path.join(fixture, 'compiled');
const compile = createSharedCompiler(project, output);
const shim = (name, source) => {
  const dir = path.join(output, 'node_modules', name); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.mjs' }));
  fs.writeFileSync(path.join(dir, 'index.mjs'), source);
};
shim('playwright-core', 'export const chromium = {}; export default { chromium };');
shim('fast-xml-parser', `export { XMLParser } from ${JSON.stringify(import.meta.resolve('fast-xml-parser'))};`);
// Workspace activation now loads the real snapshot service. Resolve its CJS
// diff dependency from this checkout, even when the bundle lives in OS temp.
shim('unidiff', `import { createRequire } from 'node:module'; export default createRequire(${JSON.stringify(import.meta.url)})('unidiff');`);
// devSandbox contains project source templates. Use syntax-aware bundling, not regex import rewriting.
const bundle = path.join(output, 'workspace-ipc.mjs');
const require = createRequire(import.meta.url);
require('esbuild').buildSync({
  stdin: { contents: `
export { registerWorkspaceIpc } from './src/main/ipc/workspaces';
export { registerFsIpc } from './src/main/ipc/fs';
export { invokeIpcChannel, registerScopedIpc } from './src/main/ipc/handle';
export { LifecycleScope } from './src/main/runtimeKernel/lifecycleScope';
export { app } from 'electron';
export { WorkspaceFsWatcher } from './src/main/workspaceFsWatcher';
`, resolveDir: project, loader: 'ts' },
  outfile: bundle, platform: 'node', format: 'esm', bundle: true, packages: 'external', logLevel: 'silent'
});
// createSharedCompiler 的镜像树是惰性 emit 的；先摊开再扫，否则导出的名单会漏掉它。
const workspacesModule = pathToFileURL(compile('main/workspaces.ts'));

// electron 桩的导出名单由两棵产物树静态扫描得到（源码新增 electron 导入时自动跟上），
// 这里只登记本测试需要的语义；返回的 unknown 必须为空。
const electronStub = writeElectronStub(path.join(output, 'node_modules', 'electron'), {
  source: [fs.readFileSync(bundle, 'utf8'), readModuleSources(output)],
  prelude: [`import { EventEmitter } from 'node:events';`],
  behaviours: {
    app: `Object.assign(new EventEmitter(), { getPath: () => ${JSON.stringify(fixture)}, getAppPath: () => ${JSON.stringify(project)}, getName: () => 'test' })`,
    ipcMain: `{ handle() {}, on() {}, removeHandler() {}, removeListener() {} }`,
    webContents: `{ getAllWebContents: () => [], fromId: () => undefined }`,
    shell: `{}`,
    clipboard: `{}`,
    // 预期不被调用：给空对象而不是宽松代理，避免真被调用时静默通过。
    dialog: `{}`
  }
});
assert.deepEqual(electronStub.unknown, [], 'electron 具名导入必须全部登记语义（当前路径不需要的给空对象）');
const { registerWorkspaceIpc, registerFsIpc, invokeIpcChannel, WorkspaceFsWatcher, registerScopedIpc, LifecycleScope, app } = await import(pathToFileURL(bundle));
const { WorkspaceService } = await import(workspacesModule);
const a = path.join(fixture, 'a'); const b = path.join(fixture, 'b'); fs.mkdirSync(a); fs.mkdirSync(b);
let cfg = { activeWorkspaceId: 'multi', workspace: a, locale: 'zh-CN', workspaces: [{ id: 'multi', name: 'Multi',
  path: a, controlRoot: a, rootsRevision: 3, defaultRootId: 'a', roots: [{ id: 'a', path: a }, { id: 'b', path: b }] }] };
let writes = 0; let invalidations = 0; let configSubscriptions = 0; let configUnsubscribes = 0;
const config = { get: () => cfg, onChanged: () => { configSubscriptions++; return () => { configSubscriptions--; configUnsubscribes++; }; }, update: patch => {
  if (patch.worktreeStorageRoot && !path.isAbsolute(patch.worktreeStorageRoot)) throw new Error('absolute storage path required');
  writes++; cfg = { ...cfg, ...patch }; return cfg;
} };
let parameterRefreshes = 0;
const agentSessions = {
  validateParameterProfiles: async profiles => structuredClone(profiles),
  refreshModelParameters: async () => { parameterRefreshes++; },
  // Models the old mutating call so the regression fails before the IPC fix.
  saveParameterProfiles: async profiles => { config.update({ modelParameterProfiles: profiles }); return { ok: true, profiles }; }
};
const workspaces = new WorkspaceService(config); workspaces.setRootRemovalGuard(() => 'running task uses b');
let extensionRefreshes = 0;
const ctx = {
  config, workspaces, agentSessions, sessions: { list: () => [], onAutoMergeChanged: () => () => {} }, getWindow: () => null,
  extensionSystem: { refresh: () => { extensionRefreshes++; } }
};
const orchestrator = { invalidatePiSession: () => { invalidations++; } };
const watcher = new WorkspaceFsWatcher(ctx);
let pathSubscribers = 0;
const subscribePathChanges = watcher.subscribeChanged.bind(watcher);
watcher.subscribeChanged = listener => {
  pathSubscribers++;
  const unsubscribe = subscribePathChanges(listener);
  return () => { pathSubscribers--; unsubscribe(); };
};
let watchSyncs = 0;
registerWorkspaceIpc(ctx, orchestrator, () => {
  watchSyncs++;
  watcher.syncFromConfig();
});
const queryScope = new LifecycleScope('workspace-query-fixture');
const exitListenersBefore = app.listenerCount('before-quit');
registerScopedIpc('workspace-query-fixture', queryScope, () => registerFsIpc(ctx, orchestrator, watcher));
assert.equal(pathSubscribers, 1);
assert.equal(app.listenerCount('before-quit'), exitListenersBefore + 1);
await assert.rejects(invokeIpcChannel('workspaces:setAutoMerge', ['multi', true, 0], {
  id: 'web-test', kind: 'web', isAlive: () => true
}), /Web IPC permission denied/);
await assert.rejects(invokeIpcChannel('workspaces:setAutoMerge', ['multi', true, 0]), /requires the desktop workbench/);
const original = structuredClone(cfg);
const patches = [
  { workspaces: [{ ...cfg.workspaces[0], roots: [{ id: 'a', path: a }] }] },
  { workspaces: [{ ...cfg.workspaces[0], defaultRootId: 'b', path: b }] },
  { workspaces: [{ ...cfg.workspaces[0], controlRoot: b }] },
  { workspaces: [{ ...cfg.workspaces[0], rootsRevision: 999 }] },
  { workspaces: [] }, { workspaces: [{ ...cfg.workspaces[0], id: 'replacement' }] },
  { workspaces: undefined }, { activeWorkspaceId: 'missing' }, { workspace: b }
];
for (const patch of patches) {
  await assert.rejects(invokeIpcChannel('config:update', [{ frameEffects: true, ...patch }]), /workspaces API/);
  assert.deepEqual(cfg, original, 'rejected mixed settings write has no partial effects');
}
assert.equal(writes, 0); assert.equal(invalidations, 0);
const blocked = await invokeIpcChannel('workspaces:update', ['multi', {
  roots: [{ id: 'a', path: a }], expectedRootsRevision: 3
}]);
assert.equal(blocked.ok, false); assert.equal(blocked.message, 'running task uses b');
assert.deepEqual(cfg, original); assert.equal(fs.statSync(b).isDirectory(), true);
assert.equal(extensionRefreshes, 0, 'a rejected project update does not disturb extension instances');
assert.equal(watchSyncs, 0, 'a rejected source root update does not sync watches');
console.log('ok: generic IPC cannot remove/replace roots, relocate management, forge version or switch ownership');

for (const [key, value] of Object.entries({ workerRoutingDefault: { revision: 1, tiers: [] },
  workerRoutingByWorkspace: { multi: { revision: 1, tiers: [] } }, workerRoutingWorkspaceRevisions: { multi: 1 } })) {
  await assert.rejects(invokeIpcChannel('config:update', [{ frameEffects: true, [key]: value }]), /Use Worker routing settings/);
  assert.deepEqual(cfg, original, `${key} cannot be changed through a generic mixed settings write`);
}
assert.equal(writes, 0);

const result = await invokeIpcChannel('config:update', [{ frameEffects: true,
  workspace: original.workspace, activeWorkspaceId: original.activeWorkspaceId, workspaces: structuredClone(original.workspaces) }]);
assert.equal(result.frameEffects, true); assert.equal(writes, 1); assert.equal(invalidations, 1);
assert.deepEqual(result.workspaces, original.workspaces);
console.log('ok: unchanged workspace snapshots and ordinary settings remain compatible');

const profiles = [{ runtimeId: 'budget-cli', parameters: { reasoning: { defaultValue: '8192' } } }];
const beforeMixed = structuredClone(cfg);
await assert.rejects(invokeIpcChannel('config:update', [{ modelParameterProfiles: profiles, worktreeStorageRoot: 'relative-storage' }]), /absolute storage/);
assert.deepEqual(cfg, beforeMixed, 'a rejected mixed config update must not persist model parameter profiles');
assert.equal(writes, 1); assert.equal(parameterRefreshes, 0);
const parameterResult = await invokeIpcChannel('config:update', [{ modelParameterProfiles: profiles, frameEffects: false }]);
assert.deepEqual(parameterResult.modelParameterProfiles, profiles);
assert.equal(parameterResult.frameEffects, false); assert.equal(writes, 2, 'profiles and other settings commit once');
assert.equal(parameterRefreshes, 1);
console.log('ok: model parameter validation is read-only until the complete config patch commits');
const beforeProviderSave = invalidations;
const llm = { providers: [{ id: 'relay', name: 'Relay', baseUrl: 'https://relay.example.test/v1', apiKey: 'fixture',
  models: [{ id: 'model', reasoning: true }], compat: { supportsDeveloperRole: false } }], activeProviderId: 'relay', activeModelId: 'model' };
await invokeIpcChannel('config:update', [{ llm }]);
await assert.rejects(invokeIpcChannel('config:update', [
  { llm: { ...llm, providers: [] }, frameEffects: false }, null
]), /模型配置已更新/);
assert.deepEqual(cfg.llm, llm, 'stale Settings drafts cannot undo a model config edit');
await invokeIpcChannel('config:update', [{ llm }, structuredClone(llm)]);
assert.equal(invalidations, beforeProviderSave, 'provider changes must not dispose a running scheduler turn');
await invokeIpcChannel('config:update', [{ ...structuredClone(cfg), llm: { ...llm, providers: [{ ...llm.providers[0], compat: { supportsDeveloperRole: true } }] } }]);
assert.equal(invalidations, beforeProviderSave, 'saving the whole settings form with only provider changes also preserves the current turn');
assert.equal(cfg.llm.providers[0].compat.supportsDeveloperRole, true);
try {
  watcher.syncFromConfig();
  const renamed = await invokeIpcChannel('workspaces:update', ['multi', { name: 'Renamed' }]);
  assert.equal(renamed.ok, true); assert.equal(extensionRefreshes, 0, 'a cosmetic rename does not cancel reviews');
  assert.equal(watchSyncs, 0, 'a cosmetic rename does not sync watches');

  const c = path.join(fixture, 'c'); fs.mkdirSync(c);
  fs.writeFileSync(path.join(c, 'added.txt'), 'new source folder');
  const changed = await invokeIpcChannel('workspaces:update', ['multi', {
    roots: [...cfg.workspaces[0].roots, { id: 'c', path: c }], expectedRootsRevision: cfg.workspaces[0].rootsRevision
  }]);
  assert.equal(changed.ok, true); assert.equal(extensionRefreshes, 1, 'a successful root change immediately refreshes extension instances');
  const tree = await invokeIpcChannel('fs:listTreeDir', [{ workspaceId: 'multi', rootId: 'c', relativePath: '' }]);
  assert.equal(tree.error, undefined);
  assert.deepEqual(tree.entries.map(entry => entry.name), ['added.txt']);
  assert.equal(tree.watchError, undefined, 'the first tree read after adding a source folder must report a healthy watch');
  assert.equal(watcher.errorForRoot('multi', 'c'), undefined);
  assert.equal(watchSyncs, 1, 'adding a source folder syncs watches once');

  workspaces.setRootRemovalGuard(() => []);
  const removed = await invokeIpcChannel('workspaces:update', ['multi', {
    roots: cfg.workspaces[0].roots.filter(root => root.id !== 'c'), expectedRootsRevision: cfg.workspaces[0].rootsRevision
  }]);
  assert.equal(removed.ok, true);
  assert.equal(watcher.errorForRoot('multi', 'c'), 'source folder not found', 'a removed source folder has no watcher binding');
  assert.equal(watchSyncs, 2, 'removing a source folder syncs watches once');
  assert.equal(fs.existsSync(path.join(c, 'added.txt')), true);
  console.log('ok: source folder edits bind new roots before the first tree read and unbind removed roots');
} finally {
  const subscriptionsBefore = configSubscriptions, unsubscribesBefore = configUnsubscribes;
  await queryScope.dispose();
  assert.equal(pathSubscribers, 0, 'domain shutdown removes the index watcher subscriber');
  assert.equal(configSubscriptions, subscriptionsBefore - 1, 'domain shutdown disposes the workspace query owner');
  assert.equal(app.listenerCount('before-quit'), exitListenersBefore, 'domain shutdown removes the fallback exit listener');
  await queryScope.dispose(); app.emit('before-quit');
  assert.equal(configUnsubscribes, unsubscribesBefore + 1, 'repeated shutdown and app quit do not dispose the owner twice');
  await watcher.shutdown();
}
console.log('workspace-config-ipc: OK');
