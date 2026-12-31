/**
 * `node test/run.mjs --changed` 的影响面裁剪逻辑（test/helpers/impact.mjs）。
 *
 * 这个模块决定「哪些用例可以不跑」，判错的代价是漏测，所以守的重点是**保守性**：
 * 拿不准一律全跑，只有确实解析出依赖闭包、且改动不在其中时才允许跳过。
 *
 * 运行: node test/impact-select.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dailyReport, dailySelection, dailyUnitPlan, testProfiles } from './helpers/profiles.mjs';
import { buildImpactGraph, needsRendererSuite, selectAffected, selectUnitSpecs } from './helpers/impact.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');

/** 与 run.mjs 同源的默认套件清单（复用它的 EXCLUDE，避免两处漂移） */
const runner = fs.readFileSync(path.join(testDir, 'run.mjs'), 'utf8');
const EXCLUDE = new Set(
  runner
    .match(/const EXCLUDE = new Set\(\[([\s\S]*?)\]\);/)[1]
    .match(/'([^']+)'/g)
    .map((s) => s.slice(1, -1))
);
const files = fs
  .readdirSync(testDir)
  .filter((n) => n.endsWith('.mjs') && !EXCLUDE.has(n))
  .sort();
assert.ok(files.length > 100, `默认套件文件数异常：${files.length}`);

// 建图要读遍整个 src 依赖树，建一次复用：不传的话每次 selectAffected 都重建，本文件会慢十几秒
const graph = buildImpactGraph(root, files);
const { deps, alwaysRun } = graph;

// ---------- 1) 依赖闭包确实解析出来了 ----------
{
  // 绝大多数测试应能解析出入口；解析率塌了说明入口正则与测试写法脱节，
  // 那时 alwaysRun 会暴涨、裁剪退化成全跑（功能静默失效，不会报错）
  assert.ok(
    deps.size > files.length * 0.7,
    `只有 ${deps.size}/${files.length} 个测试解析出依赖闭包，入口提取可能已失效`
  );

  const adopt = deps.get('git-hunk-adopt.mjs');
  assert.ok(adopt, 'git-hunk-adopt.mjs 应解析出闭包（它用 compile(...) 字面量入口）');
  assert.ok(adopt.has('src/main/git/adopt.ts'), '闭包应含直接入口 adopt.ts');
  assert.ok(adopt.has('src/shared/gitAdopt.ts'), '闭包应沿相对 import 递归到 shared/gitAdopt.ts');
  assert.ok(deps.get('delivery-checks.mjs')?.has('src/main/tasks/deliveryReturn.ts'),
    'delivery-checks must reach the return path through helpers/delivery-fixture.mjs');
  assert.ok(graph.direct.get('browser-run-tool.mjs')?.has('src/main/agentSession/tools/catalogHostTools.ts'),
    'the read() wrapper must identify the catalog tool registration as a direct entry');

  console.log(`ok: 依赖闭包解析（${deps.size}/${files.length}，alwaysRun ${alwaysRun.size}）`);
}

// ---------- 2) 全仓扫描型守卫必须 alwaysRun ----------
{
  for (const name of ['design-lint.mjs', 'i18n-coverage.mjs', 'renderer-safe-shared.mjs', 'source-cycles.mjs']) {
    if (!files.includes(name)) continue;
    assert.ok(alwaysRun.has(name), `${name} 是全仓扫描型守卫，必须归 alwaysRun`);
  }
  console.log('ok: 全仓扫描型守卫归 alwaysRun');
}

// ---------- 3) 命中与不命中 ----------
{
  const hit = selectAffected(root, files, ['src/main/git/adopt.ts'], graph);
  assert.equal(hit.reason, 'affected');
  assert.ok(hit.selected.includes('git-hunk-adopt.mjs'), '改 adopt.ts 必须跑 git-hunk-adopt');

  // 不相关的改动不应把 adopt 的重测试拖进来（它是最慢的文件之一）
  const miss = selectAffected(root, files, ['src/shared/chatTime.ts'], graph);
  assert.ok(
    !miss.selected.includes('git-hunk-adopt.mjs'),
    '改 chatTime.ts 不该拉起 git-hunk-adopt（闭包里没有它）'
  );
  assert.ok(miss.selected.includes('chat-time.mjs'), '改 chatTime.ts 应跑 chat-time');

  // alwaysRun 地板始终在
  for (const name of alwaysRun) {
    assert.ok(miss.selected.includes(name), `alwaysRun 的 ${name} 在任何 src 改动下都应入选`);
  }
  console.log('ok: 命中/不命中 + alwaysRun 地板');
}

// ---------- 4) 保守兜底：拿不准一律全跑 ----------
{
  for (const f of ['package.json', 'tsconfig.node.json', 'test/helpers/impact.mjs', 'scripts/x.mjs']) {
    const r = selectAffected(root, files, [f], graph);
    assert.equal(
      r.selected.length,
      files.length,
      `${f} 的影响面无法静态推断，必须退化为全跑（实际只选了 ${r.selected.length}）`
    );
  }

  // 删除类改动：文件已不在磁盘上（不存在的路径即删除后的形态）。闭包在删除后的
  // 工作树重建时被删文件会从图里消失，依赖它的测试全部漏跑（false green）——必须全跑。
  // 回归：impact.mjs 曾对删除类改动返回空 selected。
  const del = selectAffected(root, files, ['src/main/git/__deleted-in-this-change__.ts'], graph);
  assert.equal(
    del.selected.length,
    files.length,
    '删除类改动无法安全裁剪，必须退化为全跑'
  );
  assert.match(del.reason, /已删除/);

  // 改测试文件本身 → 至少要跑它自己
  const self = selectAffected(root, files, ['test/chat-time.mjs'], graph);
  assert.ok(self.selected.includes('chat-time.mjs'), '改了某个测试就该跑它');

  console.log('ok: 构建配置/测试基建/删除类改动退化为全跑');
}

// ---------- 5) 纯文档改动不跑任何用例 ----------
{
  for (const f of ['docs/features/testing.md', 'README.md', '.muster/workspace.json']) {
    const r = selectAffected(root, files, [f], graph);
    assert.deepEqual(r.selected, [], `${f} 不该触发任何用例`);
    assert.equal(r.reason, 'docs-only');
  }
  assert.equal(selectAffected(root, files, [], graph).reason, 'no-changes');
  console.log('ok: 纯文档改动不触发用例');
}

// An app-only edit (including a deletion) must not widen desktop coverage.
{
  const phone = ['apps/mobile/src/removed.ts', 'apps/mobile-signaling/src/index.ts'];
  assert.deepEqual(selectAffected(root, files, phone, graph), { selected: [], reason: 'no-desktop-changes' });
  const desktop = ['src/main/git/adopt.ts'];
  assert.deepEqual(selectAffected(root, files, [...phone, ...desktop], graph), selectAffected(root, files, desktop, graph));
  const protocol = selectAffected(root, files, ['packages/mobile-protocol/wire.ts'], graph);
  assert.ok(protocol.selected.includes('mobile-remote-channel.mjs'), '共享协议改动要跑桌面远控回归');
  assert.ok(!protocol.selected.includes('git-hunk-adopt.mjs'), '共享协议改动不应拉入无关的 Git 回归');
  console.log('ok: 手机与信令专属文件不触发桌面冒烟');
}

// ---------- 6) 渲染层改动要带上 Vitest ----------
{
  // 组件 spec 用 mock 的 window.api 隔离主进程，只吃 renderer 与 shared。
  // 漏判的后果很隐蔽：改渲染层组件时 --changed 只跑到 alwaysRun 地板，看着绿其实没测。
  assert.equal(needsRendererSuite(['src/renderer/panels/GitPanel.tsx']), true);
  assert.equal(needsRendererSuite(['src/shared/types.ts']), true, 'renderer 会 import shared');
  assert.equal(needsRendererSuite(['test/unit/confirm-dialog.spec.tsx']), true);
  assert.equal(needsRendererSuite(['src\\renderer\\App.tsx']), true, '反斜杠路径也要认');

  assert.equal(needsRendererSuite(['src/main/git/adopt.ts']), false, '纯主进程改动不必跑组件单测');
  assert.equal(needsRendererSuite(['docs/x.md']), false);
  assert.equal(needsRendererSuite([]), false);

  console.log('ok: 渲染层改动触发组件单测');
}

// ---------- 7) 组件单测挑选：related 为主，基建/构建配置全套 ----------
{
  assert.deepEqual(selectUnitSpecs(root, ['src/main/git/adopt.ts'], 'affected'), { mode: 'none' });
  assert.deepEqual(selectUnitSpecs(root, ['docs/x.md'], 'docs-only'), { mode: 'none' });
  assert.deepEqual(
    selectUnitSpecs(root, ['vitest.config.ts'], 'all（vitest.config.ts 影响面无法静态推断）'),
    { mode: 'full' },
    '构建配置改动（含 vitest 自身配置）组件单测全套'
  );
  for (const infra of ['test/unit/setup.ts', 'test/unit/helpers/api-mock.ts']) {
    assert.deepEqual(selectUnitSpecs(root, [infra], 'affected'), { mode: 'full' }, `${infra} 是组件单测基建`);
  }

  const tsx = selectUnitSpecs(root, ['src/renderer/src/components/Tooltip.tsx', 'src/main/x.ts'], 'affected');
  assert.equal(tsx.mode, 'related');
  assert.deepEqual(tsx.files, ['src/renderer/src/components/Tooltip.tsx'], '只把渲染层/shared 文件交给 vitest related');

  // Vitest 模块图看不见 readFileSync 读 CSS 的样式守卫 spec，必须按文件名点名带上。
  // 还原即红：去掉 selectUnitSpecs 里的 readFileSync 扫描 → 改 float.css 时 ws-stack-collapse 漏跑
  const css = selectUnitSpecs(root, ['src/renderer/src/styles/float.css'], 'affected');
  assert.equal(css.mode, 'related');
  assert.ok(
    css.files.includes('test/unit/ws-stack-collapse.spec.tsx'),
    `改 float.css 必须带上读它的 ws-stack-collapse.spec.tsx，实际：${css.files.join(', ')}`
  );
  console.log('ok: 组件单测挑选（related + 读文件 spec 点名 + 基建全套）');
}

// A main-only change must reach its existing spec without editing the test itself.
for (const [file, spec] of [
  ['src/main/chatHistorySearch.ts', 'node-main/chat-history-search.spec.ts'],
  ['src/main/agentSession/host/eventWriteFault.ts', 'node-main/gui-cold-browse.spec.ts'],
  ['src/main/turnChanges/ipc.ts', 'web-ipc-transport.spec.ts'],
  ['src/main/ipc/extensions.ts', 'web-ipc-transport.spec.ts'],
  ['src/shared/ipcRequests.ts', 'web-ipc-transport.spec.ts'],
  ['src/shared/agentSessionIpc.ts', 'agent-session-transport.spec.ts']
]) {
  const plan = dailyUnitPlan(root, [file], selectUnitSpecs(root, [file], 'affected'));
  assert.ok(plan.files?.includes('test/unit/' + spec), file + ' should select ' + spec);
}
const profiles = testProfiles(root, files);
const daily = changed => dailySelection(root, files, changed,
  (dir, names, paths) => selectAffected(dir, names, paths, graph), profiles);
for (const doc of ['docs/README.md', 'docs/features/new-feature.md']) {
  assert.deepEqual(daily([doc]).selected, ['docs-feature-index.mjs']);
}
assert.deepEqual(daily(['docs/research/example.md']).selected, []);
const critical = [
  ['src/shared/boardNext.ts', ['board-next.mjs']],
  ['src/main/tasks/deliveryReturn.ts', ['delivery-board.mjs', 'delivery-checks.mjs']],
  ['src/main/tasks/deliveryRounds.ts', ['delivery-board.mjs', 'delivery-rounds.mjs', 'delivery-gui-binding.mjs']]
];
for (const [source, tests] of critical) {
  const single = daily([source]);
  for (const test of tests) assert.ok(single.required.includes(test), source + ' must retain ' + test);
  assert.ok(single.selected.length <= 16);
}
const unrelated = daily(['src/shared/chatTime.ts']);
assert.deepEqual(unrelated.required, [], 'unrelated changes should not acquire the regression set');
const ipcPaths = ['src/main/turnChanges/ipc.ts', 'src/main/ipc/extensions.ts', 'src/shared/webApiPacking.ts',
  'src/preload/index.ts', 'src/renderer/src/webApiShim.ts'];
const ipc = dailyUnitPlan(root, ipcPaths, selectUnitSpecs(root, ipcPaths, 'affected'));
for (const spec of ['agent-session-transport', 'web-ipc-transport', 'extensions-ipc',
  'node-main/turn-snapshot-retention-ipc', 'node-main/turn-changes-ipc-i18n']) {
  assert.ok(ipc.files.includes('test/unit/' + spec + '.spec.ts'), 'mixed IPC edits lost ' + spec);
}
assert.ok(ipc.files.length <= 6, 'the mixed IPC sample fits the normal spec quota');
assert.ok(daily(['src/main/ipc/accessPolicy.ts']).required.includes('web-access-server-dispatch.mjs'));
assert.ok(daily(['src/main/agentSession/tools/catalogHostTools.ts']).required.includes('browser-run-tool.mjs'));
const crowded = files.filter(name => name.startsWith('agent-')).slice(0, 24).map(name => 'test/' + name);
const batch = daily(['package.json', 'src/main/sessions.ts', ...critical.map(([source]) => source), ...crowded]);
for (const [, tests] of critical) {
  for (const test of tests) assert.ok(batch.selected.includes(test), 'crowded selection lost ' + test);
}
assert.equal(new Set(batch.selected).size, batch.selected.length, 'overlapping checks must run once');
assert.ok(batch.selected.includes('sessions-workspace-isolation.mjs'));
assert.ok(batch.selected.includes('session-launch-recovery.mjs'));
const editedSpecs = ['confirm-dialog', 'motion-presence', 'agent-right-panel-control', 'panel-right-reveal',
  'gui-host-error-i18n', 'ws-stack-collapse'].map(name => 'test/unit/' + name + '.spec.tsx');
const touched = ['src/main/agentSession/host/eventWriteFault.ts', 'src/preload/index.ts', ...editedSpecs, 'test/e2e/smoke.spec.ts'];
const unit = dailyUnitPlan(root, touched, selectUnitSpecs(root, touched, 'affected'));
for (const spec of [...editedSpecs, 'test/unit/node-main/gui-cold-browse.spec.ts']) assert.ok(unit.files.includes(spec), spec);
for (const name of ['agent-session-transport', 'web-ipc-transport']) {
  assert.ok(unit.files.includes('test/unit/' + name + '.spec.ts'), 'a full spec quota must retain ' + name);
}
const report = dailyReport(touched, batch, batch.selected, unit.files);
assert.match(report, /plan only/);
assert.match(report, /gui-cold-browse.spec.ts/);
assert.match(report, /including 6 edited specs/);
assert.match(report, /test\/e2e\/smoke.spec.ts/);
console.log('impact-select: all ok');
