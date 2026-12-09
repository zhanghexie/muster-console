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
// `behaviours` only carries what a no-op cannot model; every other export is a no-op.
const boundarySources = [
  ['src/main/agentSession/host/base.ts', { getDriver: '() => ({ supportsImages: false })' }],
  ['src/main/agentSession/host/workspaceContext.ts', {}],
  ['src/main/agentSession/host/usage.ts', { rejectImagesForSessionModel: '() => null' }],
  ['src/main/agentSession/host/events.ts', {}],
  ['src/main/agentSession/host/approvals.ts', { takePlanApprovedFeedback: '() => null' }],
  ['src/main/agentSession/host/plan.ts', {}],
  ['src/main/agentSession/host/connection.ts', { ensureConnection: 'async (_host, entry) => entry.connection' }],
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
    pathInExecutionDirectories: '() => false'
  }],
  ['src/main/git/worktreeTaskOperation.ts', {}],
  ['src/main/memory/runtime.ts', {}],
  ['src/main/agentSession/host/fileChanges.ts', {}],
  ['src/main/browser/turnShotCapture.ts', {}]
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
    else declarations.push(`export const ${name} = () => undefined;`);
  }
  for (const name of Object.keys(behaviours)) {
    if (!exported.has(name)) throw new Error(`[boundary] ${relativeSource} no longer exports '${name}'; drop the stale behaviour from boundarySources`);
  }
  return declarations.join('\n');
}

const boundaryStubs = new Map(boundarySources.map(([relativeSource, behaviours]) =>
  [path.normalize(path.join(root, relativeSource)), boundaryStub(relativeSource, behaviours)]));
try {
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
