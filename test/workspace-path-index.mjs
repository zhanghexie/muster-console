import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const temp = fs.mkdtempSync(path.join(process.cwd(), '.tmp', 'workspace-path-index-'));
const compile = createSharedCompiler(process.cwd(), path.join(temp, 'compiled'));
const { WorkspacePathIndex } = await import(pathToFileURL(compile('main/workspacePathIndex.ts')).href);
const { WorkspaceQueries } = await import(pathToFileURL(compile('main/workspaceQueries.ts')).href);
const { rankWorkspaceFiles } = await import(pathToFileURL(compile('shared/workspaceQuery.ts')).href);
const root = path.join(temp, 'root');
const outside = path.join(temp, 'outside');
for (const folder of ['empty', 'src/deep', 'src/产品 资料', 'dist', '.muster/local', 'nested']) fs.mkdirSync(path.join(root, folder), { recursive: true });
fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.txt'), 'private');
fs.symlinkSync(outside, path.join(root, 'escape'), 'junction');
for (const name of ['src/exact.ts', 'src/deep/exact.ts', 'dist/built.ts', '.muster/local/private.txt', 'nested/child.ts']) fs.writeFileSync(path.join(root, name), 'fixture');
const all = ['src/exact.ts', 'src/deep/exact.ts', 'nested/child.ts'];
for (let i = 0; i < 2100; i++) { const name = `bulk-${String(i).padStart(4, '0')}.ts`; all.push(name); fs.writeFileSync(path.join(root, name), 'fixture'); }
let calls = 0;
const list = async (_root, options) => { calls++; return { items: all.filter(name => !options.excludeDirs.some(dir => name.startsWith(`${dir}/`))), truncated: false, timedOut: false, cancelled: false }; };
const options = { includeHidden: true, includeIgnored: true, includeDirectories: true };
const index = new WorkspacePathIndex(list);
const query = (text, opts = options) => index.query(root, ['nested'], text, 40, new AbortController().signal, opts);
try {
  assert((await query('bulk-2099')).items.some(item => item.path === 'bulk-2099.ts'), 'search ranks the full inventory beyond the old 2000 candidate cutoff');
  assert((await query('empty')).items.some(item => item.path === 'empty' && item.isDirectory), 'empty directories are indexed');
  assert.equal(calls, 1, 'queries share retained inventory');
  assert.equal((await query('bulk')).truncated, false, 'normal top40 limit does not claim incomplete inventory coverage');
  const hotStart = performance.now(), cpuStart = process.cpuUsage();
  for (let n = 0; n < 20; n++) await query(`bulk-${String(2080 + n).padStart(4, '0')}`);
  const hotCpu = process.cpuUsage(cpuStart);
  console.log(`hot inventory (2103 files, 20 searches): ${(performance.now() - hotStart).toFixed(1)}ms elapsed, ${((hotCpu.user + hotCpu.system) / 1000).toFixed(1)}ms CPU`);
  const children = await query('src/');
  assert.deepEqual(children.items.map(item => item.path).sort(), ['src/deep', 'src/exact.ts', 'src/产品 资料'].sort());
  assert.equal(calls, 1, 'direct children do not wait for or rebuild inventory');
  const scoped = await query('src/exact');
  assert.deepEqual(scoped.items.map(item => item.path), ['src/exact.ts', 'src/deep/exact.ts'], 'direct matches precede descendants within directory scope');
  assert(!(await query('nested')).items.some(item => item.path.startsWith('nested')), 'nested registered source is not duplicated');
  assert(!(await query('private')).items.length, 'private data is excluded');
  await assert.rejects(query('.muster/'), /invalid workspace query/);
  await assert.rejects(query('../'), /invalid workspace query/);
  await assert.rejects(query('escape/'), /outside|escape|links/i);
  assert((await query('dist/')).items.some(item => item.path === 'dist/built.ts'), 'explicit paths can enter otherwise skipped build folders');
  let failedBuildCalls = 0;
  const failingInventory = new WorkspacePathIndex(async () => { failedBuildCalls++; throw new Error('inventory unavailable'); });
  await assert.rejects(failingInventory.query(root, ['nested'], 'unknown', 40, new AbortController().signal, options), /inventory unavailable/);
  const coldLiteral = await failingInventory.query(root, ['nested'], 'src/exact.ts', 40, new AbortController().signal, options);
  assert.equal(coldLiteral.items[0].path, 'src/exact.ts', 'verified exact file is usable after failing inventory');
  assert.equal(coldLiteral.truncated, true, 'literal fallback does not claim subtree coverage');
  const rootLiteral = await failingInventory.query(root, ['nested'], './bulk-2099.ts', 40, new AbortController().signal, options);
  assert.equal(rootLiteral.items[0].path, 'bulk-2099.ts', 'root-level literal also bypasses unavailable inventory');
  assert.equal(rootLiteral.truncated, true);
  const rootChildren = await failingInventory.query(root, ['nested'], './', 8000, new AbortController().signal, options);
  assert(rootChildren.items.some(item => item.path === 'empty' && item.isDirectory), './ lists actual root children including empty folders');
  assert(rootChildren.items.every(item => !item.path.includes('/')), './ never turns into broad recursive fuzzy search');
  assert(!rootChildren.items.some(item => ['nested', '.muster', 'escape'].includes(item.path)), 'root direct listing keeps nested/private/link exclusions');
  assert.equal(rootChildren.truncated, false);
  assert.equal(failedBuildCalls, 1, 'direct literal and ./ root reads never retry or await failed global inventory');
  await assert.rejects(failingInventory.query(root, ['nested'], 'escape/secret.txt', 40, new AbortController().signal, options), /links|outside/);
  await assert.rejects(failingInventory.query(root, ['nested'], '.muster/local/private.txt', 40, new AbortController().signal, options), /invalid workspace query/);
  failingInventory.invalidate();
  assert((await query('exact', { ...options, includeDirectories: false })).items.every(item => !item.isDirectory), 'same inventory serves file-only search');
  index.invalidate();
  await query('empty'); assert.equal(calls, 2, 'watcher invalidation forces fresh inventory');
  const capped = new WorkspacePathIndex(async (_root, opts) => {
    const matching = opts.pathQuery ? all.filter(name => name.includes(opts.pathQuery)) : all;
    return { items: matching.slice(0, opts.max), truncated: matching.length > opts.max, timedOut: false, cancelled: false };
  }, { maxEntries: 2, maxPaths: 100, idleMs: 60_000, timeoutMs: 1000, maxAgeMs: 30_000 });
  const late = await capped.query(root, [], 'bulk-2099', 40, new AbortController().signal, options);
  assert(late.items.some(item => item.path === 'bulk-2099.ts'), 'query-directed fallback finds files beyond retained inventory budget');
  assert.equal(late.truncated, false, 'complete query fallback reports query coverage, not incomplete global inventory');
  assert((await capped.query(root, [], 'empty', 40, new AbortController().signal, options)).items.some(item => item.path === 'empty'), 'capped inventory fallback also searches empty folders');
  capped.invalidate();
  const aggregate = new WorkspacePathIndex(list, { maxTotalPaths: 3000, maxTotalBytes: 200_000 });
  for (let scope = 0; scope < 4; scope++) {
    await aggregate.query(root, [`unused-${scope}`], '', 40, new AbortController().signal, options);
    const stats = aggregate.cacheStats();
    assert(stats.paths <= 3000 && stats.pathBytes <= 200_000, 'aggregate retained paths and bytes remain bounded across scopes');
  }
  assert.equal(aggregate.cacheStats().scopes, 1, 'LRU evicts prior retained scope rather than multiplying large inventories');
  aggregate.invalidate(); assert.deepEqual(aggregate.cacheStats(), { scopes: 0, paths: 0, pathBytes: 0 });
  const byteBound = new WorkspacePathIndex(list, { maxTotalBytes: 300 });
  const partial = await byteBound.query(root, [], '', 40, new AbortController().signal, options);
  assert(partial.truncated && byteBound.cacheStats().pathBytes <= 300, 'individual inventory cannot exceed aggregate payload budget');
  byteBound.invalidate();

  const rankingFixture = Array.from({ length: 100_000 }, (_unused, n) => ({ path: `src/${n % 100}/file-${n}.ts`, isDirectory: false }));
  rankingFixture.push({ path: 'file.ts', isDirectory: false }, { path: 'src/file.ts', isDirectory: false });
  const baselineStart = performance.now(), baselineCpu = process.cpuUsage();
  const expectedRanking = rankWorkspaceFiles(rankingFixture, 'file', rankingFixture.length)
    .sort((a, b) => Number(a.path.includes('/')) - Number(b.path.includes('/'))).slice(0, 40);
  const baselineUsage = process.cpuUsage(baselineCpu);
  console.log(`isolated prior full sort (100002 paths): ${(performance.now() - baselineStart).toFixed(1)}ms elapsed, ${((baselineUsage.user + baselineUsage.system) / 1000).toFixed(1)}ms CPU`);
  const selectionStart = performance.now(), selectionCpu = process.cpuUsage();
  const actualRanking = await index.select(rankingFixture, '', 'file', 40);
  const selectionUsage = process.cpuUsage(selectionCpu);
  assert.deepEqual(actualRanking.items, expectedRanking, 'bounded selection preserves direct-first fuzzy score and tie ordering');
  assert(actualRanking.limited, 'ranking records presentation limit separately from inventory coverage');
  console.log(`isolated top40 selection (100002 paths): ${(performance.now() - selectionStart).toFixed(1)}ms elapsed, ${((selectionUsage.user + selectionUsage.system) / 1000).toFixed(1)}ms CPU`);

  let config = { activeWorkspaceId: 'ws', workspaces: [{ id: 'ws', path: root, controlRoot: root, rootsRevision: 1,
    roots: [{ id: 'one', path: root }, { id: 'two', path: outside }], defaultRootId: 'one' }] };
  const queries = new WorkspaceQueries(() => config, { listPathsDetailed: list, searchTextDetailed: async () => { throw new Error('unused'); } });
  const found = await queries.paths('ws', { ...options, rootIds: ['one'], max: 40, query: 'bulk-2099' });
  assert.deepEqual(found.items[0].fileRef, { workspaceId: 'ws', rootId: 'one', relativePath: 'bulk-2099.ts' });
  assert.equal(found.rootsRevision, 1);
  const rootCalls = new Map();
  const scopedQueries = new WorkspaceQueries(() => config, {
    listPathsDetailed: async (physical, opts) => {
      rootCalls.set(physical, (rootCalls.get(physical) ?? 0) + 1);
      return physical === outside ? { items: ['secret.txt'], truncated: false, timedOut: false, cancelled: false } : list(physical, opts);
    }, searchTextDetailed: async () => { throw new Error('unused'); }
  });
  for (const rootId of ['one', 'two']) await scopedQueries.paths('ws', { ...options, rootIds: [rootId], max: 40, query: '' });
  scopedQueries.invalidatePaths('ws', 'one');
  for (const rootId of ['one', 'two']) await scopedQueries.paths('ws', { ...options, rootIds: [rootId], max: 40, query: '' });
  assert.equal(rootCalls.get(root), 2, 'changed root inventory is rebuilt');
  assert.equal(rootCalls.get(outside), 1, 'another physical root retains its hot inventory');
  scopedQueries.dispose();
  queries.dispose();

  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  let underlyingSignal;
  const blocked = new WorkspacePathIndex(async (_root, opts) => {
    underlyingSignal = opts.signal; entered();
    return new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('inventory aborted')), { once: true }));
  });
  const caller = new AbortController();
  const pending = blocked.query(root, [], 'keyword', 40, caller.signal, options);
  await ready; caller.abort();
  await assert.rejects(pending, /abort/i);
  assert.equal(underlyingSignal.aborted, false, 'caller cancellation does not corrupt shared inventory');
  blocked.invalidate(); assert.equal(underlyingSignal.aborted, true, 'removal/disposal really aborts underlying enumeration');

  let orphanSignal, orphanEntered;
  const orphanReady = new Promise(resolve => { orphanEntered = resolve; });
  const orphan = new WorkspacePathIndex(async (_root, opts) => {
    orphanSignal = opts.signal; orphanEntered();
    return new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('orphan build aborted')), { once: true }));
  }, { handoffMs: 15 });
  const firstConsumer = new AbortController();
  const firstWait = orphan.query(root, [], '', 40, firstConsumer.signal, options);
  await orphanReady; firstConsumer.abort(); await assert.rejects(firstWait, /abort/i);
  const nextConsumer = new AbortController();
  const nextWait = orphan.query(root, [], '', 40, nextConsumer.signal, options);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(orphanSignal.aborted, false, 'next typing consumer reuses build across the handoff grace');
  nextConsumer.abort(); await assert.rejects(nextWait, /abort/i);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(orphanSignal.aborted, true, 'zero-consumer cold build is really aborted after bounded handoff');
  assert.deepEqual(orphan.cacheStats(), { scopes: 0, paths: 0, pathBytes: 0 });
  orphan.invalidate();

  let idleSignal;
  const idle = new WorkspacePathIndex(async (_root, opts) => {
    idleSignal = opts.signal;
    return new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('idle abort')), { once: true }));
  }, { maxEntries: 1, maxPaths: 100, idleMs: 15, timeoutMs: 1000, maxAgeMs: 1000 });
  const idleWait = idle.query(root, [], '', 40, new AbortController().signal, options);
  const keepAlive = setTimeout(() => undefined, 1000);
  try { await assert.rejects(idleWait, /idle abort/); } finally { clearTimeout(keepAlive); }
  assert(idleSignal.aborted, 'idle eviction aborts active inventory');
  idle.invalidate();
  console.log('workspace path index: passed');
} finally {
  index.invalidate();
  fs.rmSync(temp, { recursive: true, force: true });
}
