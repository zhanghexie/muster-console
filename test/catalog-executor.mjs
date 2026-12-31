/** Native Catalog execution: canonical routing, argument validation and business dispatch. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = createFixtureDirectory(root, 'catalog-executor-');
const compile = createSharedCompiler(root, tmp);
try {
  const entry = compile('main/capabilities/executor.ts');
  const source = fs.readFileSync(path.join(root, 'src/main/capabilities/executor.ts'), 'utf8');
  // Keep the real automations handler; stub unrelated host modules to isolate external dependencies.
  for (const [, exports, filename] of source.matchAll(/import \{ ([^}]+) \} from '\.\/hosts\/([^']+)';/g)) {
    if (filename === 'services' || filename === 'desktop') continue;
    const body = exports.split(',').map((name) => `export const ${name.trim()} = {};`).join('\n');
    fs.writeFileSync(path.join(tmp, `main/capabilities/hosts/${filename}.mjs`), body);
  }
  const { runAsAgentWorkspace, runAsHostTool, runAsSchedulerTool, runOutsideAgentScope } = await import(pathToFileURL(compile('main/agent/agentScope.ts')));
  const { runWithDeliveryOrigin } = await import(pathToFileURL(compile('main/agent/orchestrator/deliveryOrigin.ts')));
  const executeTool = (ctx, name, json) => runAsHostTool({}, execution => executeBoundTool(ctx, name, json, { execution }));
  const { executeTool: executeBoundTool, serializeModelToolResult, serializeResult } = await import(pathToFileURL(entry).href);
  const confirmations = [], effects = [];
  const ctx = {
    effects, resolveBubbleWorkspaceId: () => 'ws', isOrchestratorBusy: () => true,
    workspaces: {list: () => [{id:'ws',name:'Workspace'}]},
    sessions: {list: () => []}, tasks: {get: () => ({name:'Scheduled report'}), enable: (id) => effects.push([id,true]), disable: (id) => effects.push([id,false]), update: (id, value) => { effects.push([id, value]); return value; }},
    ui: {confirm: async (...args) => {confirmations.push(args);return false;}}
  };
  const args = JSON.stringify({automationId:'a',enabled:false});
  const dispatch = options => executeBoundTool(ctx, 'automations.setEnabled', args, options);
  assert.equal((await dispatch({ callingSessionId: 'forged' })).ok, false);
  let replay;
  await runAsHostTool({}, async execution => {
    assert.equal((await dispatch({ execution: { ...execution } })).ok, false, 'a copy cannot replace the live grant');
    await runOutsideAgentScope(() => runAsHostTool({}, async () => {
      assert.equal((await dispatch({ execution })).ok, false, 'a still-live grant cannot be moved into another call');
    }));
    // Inherit the original ALS frame, then release the callback only after this invocation ends.
    const gate = Promise.withResolvers();
    const late = gate.promise.then(() => dispatch({ execution }));
    replay = () => { gate.resolve(); return late; };
  });
  assert.equal((await replay()).ok, false, 'an inherited grant expires even if its async callback outlives the call');
  assert.deepEqual(effects, [], 'no invalid caller reaches a business side effect');
  const owner = { schedulerSession: { sessionId: 'branch-a' } };
  const readTasks = replace => runWithDeliveryOrigin(owner, 'ws', 'read', undefined, false, () =>
    runAsSchedulerTool(execution => executeBoundTool({ ...ctx, tasks: { list() {
      if (replace) queueMicrotask(() => { owner.schedulerSession = { sessionId: 'branch-b' }; });
      return [{ name: 'private read' }];
    } } }, 'automations.list', '{}', { execution }), { workspaceId: 'ws' }));
  assert.deepEqual((await readTasks(false)).result.automations, [{ name: 'private read' }]);
  const lateRead = await readTasks(true);
  assert.equal(lateRead.ok, false, 'a read may finish after its originating branch has been replaced');
  assert.equal(lateRead.result, undefined, 'do not forward the retired branch’s payload');
  const result = await executeTool(ctx,'automations.setEnabled',args);
  assert.equal(result.ok,true);
  assert.deepEqual(effects,[['a',false]]);
  assert.deepEqual(result.result,{enabled:false,automationId:'a'});
  await executeTool(ctx,'automations.setEnabled',JSON.stringify({automationId:'a',enabled:true}));
  assert.deepEqual(effects,[['a',false],['a',true]]);
  const removed = await executeTool(ctx,'services.enable',JSON.stringify({serviceId:'a'}));
  assert.equal(removed.ok,false,'removed tool cannot reach confirmation or dispatch');
  const bad = await executeTool(ctx,'automations.setEnabled',JSON.stringify({automationId:'a',enabled:'false'}));
  assert.equal(bad.ok,false);
  assert.equal(effects.length,2,'invalid public argument cannot fall through to legacy behavior');
  const update = JSON.stringify({automationId:'a',prompt:'new instructions'});
  assert.equal((await executeTool(ctx,'automations.update',update)).ok,true);
  assert.deepEqual(effects.at(-1),['a',{prompt:'new instructions'}]);
  const beforeCancellation = effects.length;
  const aborted = new AbortController();
  const cancelled = await runAsHostTool({ signal: aborted.signal }, execution => {
    aborted.abort();
    return executeBoundTool(ctx, 'automations.update', update, { execution });
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(effects.length, beforeCancellation, 'cancelled calls never reach the business handler');
  assert.equal(confirmations.length,0,'ordinary task changes do not introduce a generic confirmation dialog');
  const workspace = { id: 'ws', name: 'Workspace', path: tmp, controlRoot: tmp, defaultRootId: 'root', rootsRevision: 1,
    roots: [{ id: 'root', path: tmp }] };
  const setupNotices = [];
  const desktopCtx = { ...ctx, config: { get: () => ({ activeWorkspaceId: 'ws', workspaces: [workspace] }) },
    ui: { ...ctx.ui, showDesktopSetup: issue => setupNotices.push(issue) } };
  const runDesktop = (context, params) => runAsAgentWorkspace('ws', () => runAsSchedulerTool(
    execution => executeBoundTool(context, 'desktop.run', JSON.stringify(params), { execution })));
  const unavailable = { action: 'look', params: { surfaceId: 'display', ...(process.platform === 'win32' ? { mode: 'semantic', windowId: 'window' } : {}) } };
  const failedLook = await runDesktop(desktopCtx, unavailable);
  assert.equal(failedLook.ok, false, 'unsupported screenshot must fail at the public envelope');
  assert.equal(failedLook.code, 'capability_unsupported');
  assert.equal(setupNotices.at(-1)?.code, 'capability_unsupported');
  for (const serialized of [serializeResult(failedLook), serializeModelToolResult(failedLook, 'host.desktop.run', unavailable)]) {
    const reply = JSON.parse(serialized);
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'capability_unsupported');
    assert.equal(reply.result.ok, false, 'older callers retain the operation details');
  }
  const list = await runDesktop(desktopCtx, { action: 'list', params: { view: 'applications' } });
  assert.equal(list.ok, false);
  assert.equal(list.code, 'capability_unsupported');
  const metadata = await runDesktop({ ...desktopCtx,
    desktopTurns: () => assert.fail('metadata must not start desktop activity'),
    desktopMetadata: () => ({ list: async () => ({
      displays: { surfaces: [{ surfaceId: 'display', title: 'Fixture display' }], omitted: 0 },
      windows: { ok: false, error: 'Fixture window list unavailable' }
    }) })
  }, { action: 'list', params: {} });
  assert.equal(metadata.ok, true);
  assert.equal(metadata.result.displays.surfaces[0].surfaceId, 'display');
  if (process.platform === 'darwin') {
    const macContext = { ...desktopCtx, desktopMetadata: () => assert.fail('must not read metadata for a blocked screenshot'),
      desktopScreen: () => assert.fail('must not capture when permissions are missing'),
      desktopTurns: () => assert.fail('must not start visible work when preflight fails'),
      desktopSemanticControl: () => assert.fail('must not access windows when preflight fails') };
    const screenshot = await runDesktop({ ...macContext,
      desktopMac: { status: () => ({ permissions: { screenRecording: false, accessibility: true } }) } }, unavailable);
    assert.equal(screenshot.ok, false);
    assert.equal(screenshot.code, 'permission_required');
    assert.deepEqual(screenshot.result.permissions, ['screenRecording']);
    assert.deepEqual(setupNotices.at(-1), { code: 'permission_required', permissions: ['screenRecording'], source: 'host' });
    const unavailablePermissions = await runDesktop({ ...macContext,
      desktopMac: { status: () => ({ permissionError: 'Native read failed' }) } }, unavailable);
    assert.equal(unavailablePermissions.ok, false);
    assert.equal(unavailablePermissions.code, 'permission_check_failed');
    assert.deepEqual(setupNotices.at(-1), { code: 'permission_check_failed', detail: 'Native read failed', source: 'host' });
    const unavailableDriver = await runDesktop({ ...macContext,
      desktopMac: { status: () => ({ driverError: 'Missing pinned driver' }) } },
    { action: 'look', params: { mode: 'both', windowId: 'window' } });
    assert.equal(unavailableDriver.ok, false);
    assert.equal(unavailableDriver.code, 'dependency_missing');
    assert.deepEqual(setupNotices.at(-1), { code: 'dependency_missing', detail: 'Missing pinned driver' });
  }
  console.log('catalog-executor: ok');
} finally {
  assert.equal(path.dirname(tmp), path.resolve(root, '.tmp'));
  assert.ok(path.basename(tmp).startsWith('catalog-executor-'));
  fs.rmSync(tmp,{recursive:true,force:true});
}
