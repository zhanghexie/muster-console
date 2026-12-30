/** Production first-send and busy-redirect routes share concrete runtime policy. SDK/IO boundaries are isolated. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { builtinHarnessFixtures } from './helpers/harness-fixtures.mjs';
import { collectExports } from './helpers/ts-exports.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryParent = os.tmpdir();
const temporary = fs.mkdtempSync(path.join(temporaryParent, 'metaagent-skill-target-routing-'));
const require = createRequire(import.meta.url);
const bundle = path.join(temporary, 'routing.mjs');
// Stubs are generated from each boundary's real export list (see helpers/ts-exports.mjs),
// so a renamed or added product export cannot silently break the esbuild graph again.
// `behaviours` carries the real semantics the routing path needs. The few remaining
// exports this case touches are registered as explicit no-ops (persistence, pushes,
// file-change/workspace bookkeeping); every other export throws when called.
const boundarySources = [
  ['src/main/agentSession/host/base.ts', {
    GUI_DELTA_BATCH_MS: '16',
    GUI_DELTA_BATCH_ELEVATED_MS: '40',
    GUI_DELTA_BATCH_CRITICAL_MS: '120',
    getDriver: '() => ({ supportsImages: false })',
    // 持久化/推送/注入队列：本用例只验路由，写盘与订阅信号不在范围内。
    push: '() => undefined',
    syncEntry: '() => undefined',
    persistEntry: '() => undefined',
    applySignal: '() => undefined',
    applyInjectQueueChange: '() => undefined'
  }],
  ['src/main/agentSession/host/workspaceContext.ts', {
    // 被调用，但与路由无关：开回合记录工作区上下文；本用例不校验上下文漂移。
    beginWorkspaceContext: '() => undefined'
  }],
  ['src/main/agentSession/host/usage.ts', { rejectImagesForSessionModel: '() => null' }],
  ['src/main/agentSession/host/events.ts', {
    MAX_TOOL_OUTPUT_CHARS: '256 * 1024',
    TOOL_OUTPUT_HEAD_CHARS: '64 * 1024',
    TOOL_OUTPUT_TAIL_CHARS: '192 * 1024'
  }],
  ['src/main/agentSession/host/approvals.ts', { takePlanApprovedFeedback: '() => null' }],
  ['src/main/agentSession/host/plan.ts', {}],
  ['src/main/agentSession/host/connection.ts', {
    ensureConnection: 'async (_host, entry) => entry.connection',
    // 被调用，但与路由无关：守卫查连接配置漂移；夹具连接未登记覆盖，真实实现同样直接返回。
    assertConnectionConfigurationCurrent: '() => undefined'
  }],
  ['src/main/agentSession/host/modelParameters.ts', { parameterSnapshot: 'async () => ({ values: {} })' }],
  ['src/main/agentSession/host/readStateTrack.ts', { takeReadStateHint: '() => null' }],
  ['src/main/agent/skillInject.ts', {
    SKILL_INJECT_LOG_NAME: `'skill-inject.ndjson'`,
    prepareEngineSkillText: `async (text, options) => {
      globalThis.__routingRequests.push({ text, ...options });
      return { text: 'expanded:' + options.target, injectedIds: [] };
    }`,
    skillTurnBook: `() => ({ beginTurn: () => ({}), current: () => ({}), injectedOf: () => [], noteInjected: () => {}, endTurn: () => {} })`
  }],
  ['src/main/workspaceExecutionContext.ts', {
    captureWorkspaceExecutionContext: '() => ({ roots: [], mappings: [] })',
    pathInExecutionDirectories: '() => false',
    // 被调用，但与路由无关：夹具回合没有捕获上下文，真实实现同样在 context 为空时直接返回。
    assertWorkspaceExecutionContextCurrent: '() => undefined'
  }],
  ['src/main/git/worktreeTaskOperation.ts', {
    // 被调用，但与路由无关：夹具任务占用表为空，真实实现同样直接返回。
    assertTaskWorktreeOperationIdle: '() => undefined'
  }],
  ['src/main/memory/runtime.ts', {
    // 被调用，但与路由无关：夹具没有工作区记忆根，真实实现同样返回 null（知识检索因此跳过）。
    resolveMemoryWorkspaceRoot: '() => null'
  }],
  ['src/main/agentSession/host/fileChanges.ts', {
    // 被调用，但与路由无关：本用例只验路由，不记录文件改动与回合仓库快照。
    beginFileChanges: '() => undefined',
    liveTurnRepository: '() => undefined',
    markFileChangeExecution: '() => undefined'
  }],
];

/** One stub module body: real exports, explicit behaviour where it matters. */
function boundaryStub(relativeSource, behaviours) {
  const absolute = path.join(root, relativeSource);
  if (!fs.existsSync(absolute)) throw new Error(`[boundary] missing source file ${relativeSource}`);
  const declarations = [];
  const exported = new Set();
  for (const { name, kind } of collectExports(absolute)) {
    exported.add(name);
    if (Object.hasOwn(behaviours, name)) declarations.push(`export const ${name} = ${behaviours[name]};`);
    else if (kind === 'class') declarations.push(`export class ${name} {}`);
    else if (kind === 'value') throw new Error(`[boundary] ${relativeSource} exports the value '${name}' but the fixture has no behaviour for it; add one to boundarySources`);
    else if (kind === 'unknown') throw new Error(`[boundary] ${relativeSource} exports '${name}' whose kind could not be resolved; classify it before stubbing`);
    else declarations.push(`export const ${name} = (...args) => { throw new Error('unexpected ${relativeSource} call: ${name}'); };`);
  }
  for (const name of Object.keys(behaviours)) {
    if (!exported.has(name)) throw new Error(`[boundary] ${relativeSource} no longer exports '${name}'; drop the stale behaviour from boundarySources`);
  }
  return declarations.join('\n');
}

const boundaryStubs = new Map(boundarySources.map(([relativeSource, behaviours]) =>
  [path.normalize(path.join(root, relativeSource)), boundaryStub(relativeSource, behaviours)]));
try {
  // 默认桩必须「调用即抛」：未登记语义的导出被路由路径调用时会立即失败，而不是静默返回 undefined。
  const baseStubModule = await import('data:text/javascript,' + encodeURIComponent(
    boundaryStubs.get(path.normalize(path.join(root, 'src/main/agentSession/host/base.ts')))
  ));
  assert.throws(() => baseStubModule.retainEventWrite(), /unexpected src\/main\/agentSession\/host\/base\.ts call: retainEventWrite/);
  assert.equal(baseStubModule.push(), undefined, 'registered no-op stubs stay empty');
  await require('esbuild').build({ stdin: { contents: `export { startTurn } from './src/main/agentSession/host/turn'; export { send } from './src/main/agentSession/host/messaging';`,
    resolveDir: root, loader: 'ts' }, outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    plugins: [{ name: 'isolated-host-boundaries', setup(build) {
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export const app={getPath:()=>${JSON.stringify(temporary)}}; export const ipcMain={handle(){},on(){}}; export const shell={},dialog={},webContents={},clipboard={},nativeImage={},protocol={},session={}; export class BrowserWindow{} export class WebContentsView{} export class Notification{}`, loader: 'js' }));
      build.onLoad({ filter: /\.tsx?$/ }, args => {
        const contents = boundaryStubs.get(path.normalize(args.path));
        return contents === undefined ? undefined : { contents, loader: 'ts' };
      });
      build.onResolve({ filter: /^[^./]/ }, args => {
        if (args.path === 'electron') return { path: 'electron-fixture', namespace: 'fixture' };
        if (args.path.startsWith('node:') || builtinModules.includes(args.path)) return;
        return { path: import.meta.resolve(args.path), external: true };
      });
    } }] });
  const { startTurn, send } = await import(pathToFileURL(bundle).href);
  globalThis.__routingRequests = [];
  for (const [runtimeId, target] of [['claude','claude-gui'], ['codex-gui','codex-gui'], ['acp','runtime:acp'], ['pi','pi-gui']]) {
    const payloads = []; const redirects = [];
    const entry = { sessionId: `fixture-${runtimeId}`, runtimeId, cwd: temporary, closed: false, clearing: false, busy: false,
      messages: [], queue: [], assistant: null, forkTranscript: null, lastSteeredTexts: [],
      connection: { send: async text => { payloads.push(text); }, redirect: text => { redirects.push(text); return true; } } };
    const host = { entries: new Map([[entry.sessionId, entry]]), modelAdmission: { assert() {} }, ctx: { runtimes: { list: builtinHarnessFixtures }, config: { get: () => ({ workspaces: [] }) },
      sessions: { get: () => ({ id: entry.sessionId, runtime: runtimeId, cwd: temporary }), touchUsed: () => {} }, bgTasks: null } };
    await startTurn(host, entry, { text: '/skill:fixture first' });
    assert.deepEqual(payloads, [`expanded:${target}`], 'first send uses concrete engine policy: ' + entry.messages.at(-1)?.error);
    const response = await send(host, entry.sessionId, '/skill:fixture steer', undefined, { fromInject: true });
    if (runtimeId === 'pi') {
      assert.equal(response.steered, true);
      assert.deepEqual(redirects, ['expanded:' + target], 'busy redirect uses the same concrete engine policy');
    } else {
      assert.equal(response.queued, true, JSON.stringify(response));
      assert.deepEqual(redirects, []);
      assert.equal(entry.queue[0]?.text, '/skill:fixture steer');
    }
    const requests = globalThis.__routingRequests.filter(request => request.sessionId === entry.sessionId);
    assert.deepEqual(requests.map(request => request.target), [target, target]);
  }
  process.stdout.write('actual first-send and busy routing passed for Claude, Codex, ACP and Pi\n');
} finally {
  delete globalThis.__routingRequests;
  assert.equal(path.dirname(temporary), temporaryParent);
  fs.rmSync(temporary, { recursive: true, force: true });
}
