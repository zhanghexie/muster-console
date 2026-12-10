/**
 * B7（memory-refactor P6）：standing intents（全词预筛矩阵/事件谓词矩阵/状态机与防骚扰
 * 默认/单事务复查/intent 工具守卫）、origin 注解和画像注入。
 * Run: node test/memory-intents.mjs
 * 全部落系统临时目录（mkdtemp）；db 走真 node:sqlite；LLM 全 mock。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { sqliteFts5Supported } from './helpers/sqlite-fts5.mjs';

// 本机 Node 构建缺 fts5（如 22.x 官方 win-x64）时 db 层建库即报 no such module: fts5，
// 属环境能力缺失而非回归——按仓库惯例打印原因后退出 0 跳过（详见 helpers/sqlite-fts5.mjs）。
if (!(await sqliteFts5Supported())) {
  console.log('skip: 当前 Node 的 node:sqlite 缺 fts5 扩展，记忆库（FTS 全文索引）用例无法运行');
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-intents-'));
const compile = createSharedCompiler(root, tmp);

const intentsMod = await import(pathToFileURL(compile('main/memory/intents.ts')).href);
const intentToolMod = await import(pathToFileURL(compile('main/memory/intentTool.ts')).href);
const dbMod = await import(pathToFileURL(compile('main/memory/db.ts')).href);
const entryFormatMod = await import(pathToFileURL(compile('main/memory/entryFormat.ts')).href);
const indexerMod = await import(pathToFileURL(compile('main/memory/indexer.ts')).href);
const centerMod = await import(pathToFileURL(compile('main/memory/centerState.ts')).href);
const userProfileMod = await import(pathToFileURL(compile('main/memory/userProfile.ts')).href);
const turnScopeMod = await import(pathToFileURL(compile('main/agent/turnScope.ts')).href);
const svcMod = await import(pathToFileURL(compile('main/memory/service.ts')).href);
const svcRefMod = await import(pathToFileURL(compile('main/memory/serviceRef.ts')).href);

const {
  INTENT_CONSTANTS,
  insertIntent,
  listIntents,
  cancelIntent,
  rearmIntent,
  sweepIntentExpiry,
  matchIntentKeywords,
  matchIntentPredicate,
  tryFireIntent,
  runIntentMessageScan,
  runIntentEventScan
} = intentsMod;
const { runIntentTool, looksTimeOnlyIntent } = intentToolMod;
const { openMemoryDb } = dbMod;
const {
  parseMemoryEntriesV2,
  serializeMemoryEntryV2,
  splitEntryAnnotations,
  formatEntryAnnotations,
  stripOriginAnnotationTail,
  serializeNewEntryWithAnnotations
} = entryFormatMod;
const { chunkMemorySource, syncMemoryIndex } = indexerMod;
const {
  memoryCenterIntents,
  memoryCenterCancelIntent,
  memoryCenterRearmIntent,
  setMemoryService,
  MemoryService
} = { ...centerMod, ...svcRefMod, MemoryService: svcMod.MemoryService };
const {
  setUserProfileFilePath,
  getUserProfileFilePath,
  userProfileFilePathFor,
  readUserProfile,
  writeUserProfile
} = userProfileMod;
const { runWithTurnUserText, runAsNonUserTurn, runAsHeadlessTurn } = turnScopeMod;

const NOW = new Date('2026-09-21T12:00:00').getTime();
const DAY = 86_400_000;

// centerState 的提醒读取使用服务单例。
setMemoryService(new MemoryService());

function freshWs(name) {
  const ws = path.join(tmp, name);
  fs.mkdirSync(ws, { recursive: true });
  return ws;
}

/* ---------------- 1. 消息面：确定性全词预筛矩阵 ---------------- */
{
  // 全词现才命中：多关键词全在 → true；缺一 → false
  assert.equal(matchIntentKeywords(['冒烟', 'auth'], 'auth 任务的 PR 合并了，记得跑冒烟'), true, '全词命中');
  assert.equal(matchIntentKeywords(['冒烟', 'auth'], 'auth 任务合并了'), false, '缺一不命中');
  assert.equal(matchIntentKeywords(['Auth'], '请检查 AUTH 服务'), true, 'ASCII 大小写不敏感');
  assert.equal(matchIntentKeywords(['数据库'], '数据库迁移方案定了'), true, 'CJK 子串命中');
  assert.equal(matchIntentKeywords([], '任意消息'), false, '空关键词表永不命中（消息面）');
  assert.equal(matchIntentKeywords(['x'], '   '), false, '空消息不命中');
  // 关键词跨词序不要求（包含语义，与 trigger 词法同口径）
  assert.equal(matchIntentKeywords(['发布', '回滚'], '回滚方案要先在发布前演练'), true);

  // 扫描入口：命中 → 单事务发射 → 有界隐藏块
  const ws1 = freshWs('ws-msg');
  const db1 = openMemoryDb(ws1);
  const i1 = insertIntent(db1, {
    description: '用户提到 auth 冒烟时提醒回归范围',
    triggerKeywords: ['auth', '冒烟'],
    now: NOW
  });
  assert.equal(i1.state, 'armed', '创建即 armed');
  const scan1 = runIntentMessageScan(db1, 'auth 任务的 PR 好了，跑冒烟了吗', NOW);
  assert.equal(scan1.hits.length, 1, '全词命中发一次');
  assert.ok(scan1.block.includes('前瞻意图提醒'), '注入块节标题');
  assert.ok(scan1.block.includes('auth 冒烟'), '注入块带描述');
  assert.ok(scan1.block.includes('1/3'), '注入块带发射计数');
  assert.equal(scan1.hits[0].fired.state, 'fired', '发射后状态 fired');

  // 冷却内重复消息不再发射（防骚扰默认 24h）
  const scan2 = runIntentMessageScan(db1, '再聊一下 auth 冒烟', NOW + 3_600_000);
  assert.equal(scan2.hits.length, 0, '冷却内不发射');
  assert.equal(scan2.block, '', '无命中无块');

  // 越过冷却再发；预算耗尽 → done；再扫不发射
  const r3 = tryFireIntent(db1, i1.id, NOW + DAY);
  assert.equal(r3.fired, true);
  const r4 = tryFireIntent(db1, i1.id, NOW + 2 * DAY);
  assert.equal(r4.fired, true);
  assert.equal(r4.record.state, 'done', '第 3 次发射后预算耗尽 → done');
  const scan3 = runIntentMessageScan(db1, 'auth 冒烟再来一次', NOW + 3 * DAY);
  assert.equal(scan3.hits.length, 0, 'done 终态不发射');

  // ≤3 条注入上限
  const db1b = openMemoryDb(freshWs('ws-msg-cap'));
  for (let n = 0; n < 5; n++) {
    // 前三位预算 1（一发即 done），后两位缺省 3——用于验证预算只对实际注入者推进
    insertIntent(db1b, { description: `意图 ${n}`, triggerKeywords: ['共同词'], fireBudget: n < 3 ? 1 : 3, now: NOW });
  }
  const scanCap = runIntentMessageScan(db1b, '共同词出现就全命中', NOW);
  assert.equal(scanCap.hits.length, INTENT_CONSTANTS.MAX_INJECT_PER_TURN, '每回合注入 ≤3 条');
  assert.ok(scanCap.block.split('\n').length <= 1 + INTENT_CONSTANTS.MAX_INJECT_PER_TURN);
  // m3（B8 评审收口）：预算只对实际注入者推进——同回合第 4/5 位命中但未注入：
  // 不发射、不耗预算、不推冷却（先发射后截断会让防骚扰预算被命中数白耗）
  const notInjected = listIntents(db1b).filter((x) => x.fireCount === 0);
  assert.equal(notInjected.length, 2, '未注入者 fire_count 不推进');
  assert.ok(notInjected.every((x) => x.state === 'armed' && x.lastFiredAt == null), '未注入者保持 armed 且无发射时刻');
  // 前三位预算（=1）耗尽后，下回合轮到此前未注入的两条（预算保留的直接证据）
  const scanCap2 = runIntentMessageScan(db1b, '共同词出现就全命中', NOW + DAY);
  assert.deepEqual(
    scanCap2.hits.map((h) => h.intent.description).sort(),
    ['意图 3', '意图 4'],
    '预算保留者后续回合可发射'
  );

  // 过期清扫搭车（piggyback）：过期候选不再扫到且被标 expired
  const db1c = openMemoryDb(freshWs('ws-msg-exp'));
  insertIntent(db1c, {
    description: '已过期意图',
    triggerKeywords: ['触发词'],
    expiry: NOW - 1,
    now: NOW - 2 * DAY
  });
  const scan4 = runIntentMessageScan(db1c, '触发词', NOW);
  assert.equal(scan4.hits.length, 0, '过期不发射');
  assert.ok(scan4.expiredSwept >= 1, '扫描搭车清扫');
  assert.equal(listIntents(db1c)[0].state, 'expired');
}

/* ---------------- 2. 事件面：结构化谓词矩阵（确定性，零模型调用） ---------------- */
{
  // notify_flip
  assert.equal(matchIntentPredicate({ kind: 'notify_flip', trigger: 'needs_you' }, { kind: 'notify_flip', trigger: 'needs_you' }), true);
  assert.equal(matchIntentPredicate({ kind: 'notify_flip', trigger: 'error' }, { kind: 'notify_flip', trigger: 'needs_you' }), false);

  // merge_blocked / pr_merged：至少一匹配面；已设面全须命中
  assert.equal(matchIntentPredicate({ kind: 'merge_blocked', branchIncludes: 'feat/' }, { kind: 'merge_blocked', branch: 'feat/x' }), true);
  assert.equal(matchIntentPredicate({ kind: 'merge_blocked', branchIncludes: 'feat/' }, { kind: 'merge_blocked', branch: 'fix/y' }), false);
  assert.equal(matchIntentPredicate({ kind: 'merge_blocked', repoIncludes: '/main' }, { kind: 'merge_blocked', branch: 'x' }), false, '已设 repo 面但事件无 repo → 不命中（确定性）');
  assert.equal(matchIntentPredicate({ kind: 'merge_blocked', repoIncludes: '/main' }, { kind: 'merge_blocked', repo: 'E:/Projects/main' }), true, '仅 repo 面');
  assert.equal(matchIntentPredicate({ kind: 'pr_merged', branchIncludes: 'release' }, { kind: 'pr_merged', branch: 'release-1.2' }), true);

  // 谓词间 OR；扫描入口全链
  const ws2 = freshWs('ws-evt');
  const db2 = openMemoryDb(ws2);
  insertIntent(db2, {
    description: 'PR 合并提醒跑冒烟',
    eventPredicates: [
      {kind:'notify_flip',trigger:'needs_you'},
      { kind: 'pr_merged', branchIncludes: 'auth' }
    ],
    cooldownMs: 0,
    now: NOW
  });
  const scan1 = runIntentEventScan(db2, { kind: 'pr_merged', branch: 'auth/rewrite' }, NOW);
  assert.equal(scan1.hits.length, 1, 'pr_merged 命中');
  assert.equal(scan1.hits[0].predicate.kind, 'pr_merged');
  const scan2 = runIntentEventScan(db2, { kind: 'pr_merged', branch: 'other' }, NOW + 1);
  assert.equal(scan2.hits.length, 0, '分支不符不命中');
  // 冷却 0：每次命中即发
  const scan3 = runIntentEventScan(db2, {kind:'notify_flip',trigger:'needs_you'}, NOW + 2);
  assert.equal(scan3.hits.length, 1, '第二谓词（会话等人）命中');
}

/* ---------------- 3. 状态机与防骚扰默认 ---------------- */
{
  const ws3 = freshWs('ws-sm');
  const db3 = openMemoryDb(ws3);
  const it = insertIntent(db3, { description: '默认防骚扰', triggerKeywords: ['k'], now: NOW });
  assert.equal(it.fireBudget, 3, '缺省预算 3');
  assert.equal(it.cooldownMs, INTENT_CONSTANTS.DEFAULT_COOLDOWN_MS, '缺省冷却 24h');
  assert.equal(it.expiry, NOW + INTENT_CONSTANTS.DEFAULT_EXPIRY_MS, '缺省 90 天过期');

  // 取消是持久状态，扫描面永不恢复
  assert.equal(cancelIntent(db3, it.id, NOW), true);
  assert.equal(listIntents(db3)[0].state, 'cancelled');
  const fr = tryFireIntent(db3, it.id, NOW + DAY);
  assert.equal(fr.fired, false, 'cancelled 不发射');
  const msgScan = runIntentMessageScan(db3, 'k 出现', NOW + DAY);
  assert.equal(msgScan.hits.length, 0, 'cancelled 不进消息面');
  // 幂等取消
  assert.equal(cancelIntent(db3, it.id, NOW), false);
  // 面板重新武装（人显式操作）→ armed，计数清零
  const re = rearmIntent(db3, it.id, NOW);
  assert.equal(re.ok, true);
  assert.equal(re.record.state, 'armed');
  assert.equal(re.record.fireCount, 0);
  assert.equal(re.record.lastFiredAt, null);

  // 过期后 rearm 续期 90 天
  insertIntent(db3, { description: '过期后续期', triggerKeywords: ['k2'], expiry: NOW - DAY, now: NOW - 2 * DAY });
  sweepIntentExpiry(db3, NOW);
  const expired = listIntents(db3).find((i) => i.description === '过期后续期');
  assert.equal(expired.state, 'expired');
  const re2 = rearmIntent(db3, expired.id, NOW);
  assert.equal(re2.record.state, 'armed');
  assert.equal(re2.record.expiry, NOW + INTENT_CONSTANTS.DEFAULT_EXPIRY_MS, '过期 rearm 续 90d');

  // rearm 不存在的 id
  assert.equal(rearmIntent(db3, 9999, NOW).ok, false);
}

/* ---------------- 4. 单事务复查（状态→过期→冷却→预算） ---------------- */
{
  const ws4 = freshWs('ws-fire');
  const db4 = openMemoryDb(ws4);
  const it = insertIntent(db4, { description: '复查', triggerKeywords: ['k'], cooldownMs: 0, fireBudget: 1, now: NOW });
  const a = tryFireIntent(db4, it.id, NOW + 1);
  assert.equal(a.fired, true);
  assert.equal(a.record.state, 'done', '预算 1 耗尽即 done');
  const b = tryFireIntent(db4, it.id, NOW + 2);
  assert.equal(b.fired, false, '终态复查拒发');
  assert.equal(b.reason, 'state');
  assert.equal(b.record.state, 'done');

  // expired 复查：过期的 armed 在 fire 时被就地置 expired
  const it2 = insertIntent(db4, { description: '将过期', triggerKeywords: ['k'], expiry: NOW + 10, now: NOW });
  const c = tryFireIntent(db4, it2.id, NOW + 20);
  assert.equal(c.fired, false);
  assert.equal(c.reason, 'expired');
  assert.equal(c.record.state, 'expired');

  // 不存在的 id → null
  assert.equal(tryFireIntent(db4, 424242, NOW), null);
}

/* ---------------- 5. intent 工具：回合证据 / 纯时间型拒绝 / list / cancel ---------------- */
{
  const ws5 = freshWs('ws-tool');
  const db5 = openMemoryDb(ws5);

  // host 自治 / 后台子代理回合（runAsNonUserTurn）拒建——还原即红参照（B3 MAJOR-1 同款守卫）
  assert.throws(
    () => runAsNonUserTurn(() => runIntentTool(db5, { action: 'create', description: '自治回合造的', triggerKeywords: ['x'] })),
    /用户在本回合/,
    'host/bg 回合拒建'
  );
  // 无头回合拒建
  assert.throws(
    () => runAsHeadlessTurn(() => runWithTurnUserText('周五提醒我', () => runIntentTool(db5, { action: 'create', description: 'x', triggerKeywords: ['x'] }))),
    /无头/
  );
  // 纯时间型拒绝（提醒动词 + 时间锚点），并指路定时任务
  assert.equal(looksTimeOnlyIntent('周五提醒我提交周报'), true);
  assert.equal(looksTimeOnlyIntent('remind me tomorrow to check CI'), true);
  assert.equal(looksTimeOnlyIntent('每当 auth 的 PR 合并就提醒跑冒烟'), false, '事件型不算纯时间');
  assert.throws(
    () =>
      runWithTurnUserText('周五提醒我提交周报', () =>
        runIntentTool(db5, { action: 'create', description: '周五提醒我提交周报', triggerKeywords: ['周报'] })
      ),
    /定时任务/,
    '纯时间型拒绝并指路定时任务'
  );
  // 缺触发面拒绝
  assert.throws(
    () => runWithTurnUserText('以后提醒我', () => runIntentTool(db5, { action: 'create', description: '提醒我' })),
    /触发面/
  );
  // 用户回合正常创建 + list + cancel
  const created = runWithTurnUserText('以后每当 auth 的 PR 合并就提醒我跑冒烟', () =>
    runIntentTool(db5, {
      action: 'create',
      description: '每当 auth 的 PR 合并就提醒跑冒烟',
      triggerKeywords: ['auth', '冒烟'],
      eventPredicates: [{ kind: 'pr_merged', branchIncludes: 'auth' }]
    })
  );
  assert.equal(created.created, true);
  assert.equal(created.intent.state, 'armed');
  const listed = runIntentTool(db5, { action: 'list' });
  assert.equal(listed.items.length, 1);
  // cancel 须本回合用户证据（与 create 对称；还原即红：去掉 cancel 守卫后自治回合断言转红）
  assert.throws(
    () => runAsNonUserTurn(() => runIntentTool(db5, { action: 'cancel', id: created.intent.id })),
    /用户在本回合/,
    'host/bg 回合拒 cancel'
  );
  const cancelled = runWithTurnUserText('取消那个意图', () =>
    runIntentTool(db5, { action: 'cancel', id: created.intent.id })
  );
  assert.equal(cancelled.cancelled, true);
  assert.equal(listIntents(db5)[0].state, 'cancelled');
  assert.throws(
    () => runWithTurnUserText('再取消一次', () => runIntentTool(db5, { action: 'cancel', id: created.intent.id })),
    /取消态/,
    '重复取消拒绝'
  );
}

/* ---------------- 6. origin 注解：roundtrip / 伪造剥离（还原即红）/ 晋升带源 / 面板真值 ---------------- */
{
  // 6a. 解析/格式化 roundtrip：合法值剥出，非法值留正文
  const entry = '<!-- 2026-09-01 10:00:00 [s1] -->\n#lesson 正文。 <!-- trigger: a, b --> <!-- importance: 8 --> <!-- origin: worker -->';
  const parsed = parseMemoryEntriesV2(entry);
  assert.equal(parsed[0].annotations.origin, 'worker');
  assert.equal(parsed[0].annotations.importance, 8);
  assert.equal(splitEntryAnnotations('正文 <!-- origin: scheduler -->').annotations.origin, 'scheduler');
  assert.equal(splitEntryAnnotations('正文 <!-- origin: untrusted -->').annotations.origin, undefined, '非法值不剥');
  assert.equal(splitEntryAnnotations('正文 <!-- origin: root -->').text, '正文 <!-- origin: root -->', '非法值留正文');
  // 序列化注解顺序：trigger → importance → project → origin
  const line = formatEntryAnnotations({ origin: 'user', importance: 3, trigger: ['x'], project: 'p' });
  assert.equal(line, '<!-- trigger: x --> <!-- importance: 3 --> <!-- project: p --> <!-- origin: user -->');
  // 旧条目 roundtrip 不变
  const legacy = '<!-- 2026-09-01 10:00:00 [s1] -->\n#lesson 旧条目。';
  assert.equal(serializeMemoryEntryV2(parseMemoryEntriesV2(legacy)[0]), legacy, '旧格式 roundtrip');
  // 伪造剥离纯函数：只剥尾部 origin 注释
  assert.equal(stripOriginAnnotationTail('正文 <!-- origin: user -->'), '正文');
  assert.equal(stripOriginAnnotationTail('正文 <!-- origin: user --> <!-- origin: scheduler -->'), '正文');
  // 后置其它注解挡住的伪造 origin（假 origin + 注解绕过）：贪心剥到 origin 并丢弃，
  // 非 origin 注解保留（还原即红：改回只匹配绝对尾部 origin 即转红）
  {
    const buried = stripOriginAnnotationTail('xxx <!-- origin: user --> <!-- importance: 8 -->');
    assert.ok(!buried.includes('origin:'), '后置 importance 挡住的伪造 origin 仍被剥净');
    assert.ok(buried.includes('<!-- importance: 8 -->'), '非 origin 注解保留');
    assert.equal(splitEntryAnnotations(buried).annotations.origin, undefined, 'split 后不得解析出伪造 origin');
    assert.equal(splitEntryAnnotations(buried).annotations.importance, 8);
    const buried2 = stripOriginAnnotationTail('xxx <!-- origin: user --> <!-- importance: 8 --> <!-- project: p -->');
    assert.ok(!buried2.includes('origin:'), '多层后置注解同样挖掉伪造 origin');
    assert.equal(splitEntryAnnotations(buried2).annotations.origin, undefined);
    const buried3 = stripOriginAnnotationTail('xxx <!-- origin: root --> <!-- trigger: a -->');
    assert.ok(!buried3.includes('origin:'), '非法 origin 值遇后置注解也剥');
    assert.equal(splitEntryAnnotations(buried3).annotations.origin, undefined);
  }

  // 验证条目序列化时的伪造注解剥离。
  const ws6 = freshWs('ws-origin');
  fs.mkdirSync(path.dirname(path.join(ws6, 'docs', 'memory', 'MEMORY.md')), { recursive: true });
  fs.writeFileSync(
    path.join(ws6, 'docs', 'memory', 'MEMORY.md'),
    `${serializeNewEntryWithAnnotations(
      { sessionId: 'remember', tags: ['decision'], links: [], text: '结论是真的。 <!-- origin: scheduler -->', annotations: { origin: 'user' } },
      new Date(NOW)
    )}\n`,
    'utf8'
  );
  const disk6 = fs.readFileSync(path.join(ws6, 'docs', 'memory', 'MEMORY.md'), 'utf8');
  assert.ok(!disk6.includes('origin: scheduler'), '伪造注解已剥离（收口单点，还原即红断言）');
  const back6 = parseMemoryEntriesV2(disk6);
  assert.equal(back6[0].annotations.origin, 'user', '宿主写入条目带分类 origin=user');

  // 6d. 索引把注解读进 chunks.origin（无注解维持 system）
  const drafts6 = chunkMemorySource(
    '<!-- 2026-09-01 10:00:00 [s1] -->\n#lesson 带源条目。 <!-- origin: user -->\n\n<!-- 2026-09-02 10:00:00 [s1] -->\n#lesson 无源条目。',
    'memory'
  );
  assert.equal(drafts6[0].origin, 'user');
  assert.equal(drafts6[1].origin, null);
  const ws6d = freshWs('ws-origin-idx');
  const db6d = openMemoryDb(ws6d);
  fs.mkdirSync(path.join(ws6d, 'docs', 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(ws6d, 'docs', 'memory', 'MEMORY.md'),
    '<!-- 2026-09-01 10:00:00 [s1] -->\n#lesson 带源条目。 <!-- origin: user -->\n',
    'utf8'
  );
  syncMemoryIndex(db6d, ws6d);
  const originRows = db6d.handle.prepare("SELECT origin FROM chunks WHERE source_type='memory'").all();
  assert.equal(originRows[0].origin, 'user', 'chunks.origin 读注解');
  // user_md 面 origin 恒 user
  const profDrafts = chunkMemorySource('<!-- observed: 2026-09-20 | status: active -->\nAlways 简体中文。', 'user_md');
  assert.equal(profDrafts[0].origin, 'user');


}

/* ---------------- 7. USER.md 注入：槽位兑现 / 面限定 / versionToken ---------------- */
{
  const ws7 = freshWs('ws-inject');
  const userData7 = path.join(tmp, 'userdata-7');
  setUserProfileFilePath(userData7);
  assert.equal(getUserProfileFilePath(), userProfileFilePathFor(userData7));
  fs.mkdirSync(path.dirname(getUserProfileFilePath()), { recursive: true });
  fs.writeFileSync(getUserProfileFilePath(), '<!-- observed: 2026-09-20 | status: active -->\nAlways 用简体中文回复。\n', 'utf8');

  const svc7 = new MemoryService();
  const w1 = svc7.inject(ws7, 'worker', undefined, { sessionId: 's7' });
  assert.ok(w1.text.includes('User profile (USER.md)'), 'worker 面带画像节');
  assert.ok(w1.text.includes('Always 用简体中文回复。'));
  assert.ok(w1.sections.some((s) => s.kind === 'profile'), '分节明细含 profile');
  const s1 = svc7.inject(ws7, 'scheduler', undefined, { sessionId: 'orch7' });
  assert.ok(s1.text.includes('User profile (USER.md)'), '调度面也注入画像（独立小预算）');
  const h1 = svc7.inject(ws7, 'headless', undefined, { sessionId: 'h7' });
  assert.equal(h1.text, '', 'headless 零注入原则不破坏');
  const h2 = svc7.inject(ws7, 'heartbeat', undefined, { sessionId: 'hb7' });
  assert.equal(h2.text, '', 'heartbeat 零注入');
  assert.equal(h2.sections.length, 0);

  // 画像文件变化 → versionToken 变化（token 覆盖真注入源，B5 MAJOR-1 同口径）
  const tokenBefore = w1.versionToken;
  fs.writeFileSync(getUserProfileFilePath(), '<!-- observed: 2026-09-21 | status: active -->\nNever 略过回归。\n', 'utf8');
  const w2 = svc7.inject(ws7, 'worker', undefined, { sessionId: 's7' });
  assert.notEqual(w2.versionToken, tokenBefore, '画像写入拖动 token → 下回合重注入');
  assert.ok(w2.text.includes('Never 略过回归。'));
  // 文件稳定 → token 稳定（字节复用）
  const w3 = svc7.inject(ws7, 'worker', undefined, { sessionId: 's7' });
  assert.equal(w3.versionToken, w2.versionToken);

  // 画像进索引：user_md chunks 可检索（USER.md 进每工作区索引，逻辑键 user:USER.md）
  const db7 = svc7.init(ws7);
  const sum7 = syncMemoryIndex(db7, ws7, { userMdPath: getUserProfileFilePath() });
  const profChunks = db7.handle.prepare("SELECT source_path, origin FROM chunks WHERE source_type='user_md'").all();
  assert.ok(profChunks.length >= 1);
  assert.equal(profChunks[0].origin, 'user');
  assert.equal(profChunks[0].source_path, 'user:USER.md', '逻辑源键');
  // fresh 库上显式同步：changed 含 user:USER.md
  const db7b = openMemoryDb(freshWs('ws-inject-idx'));
  const sum7b = syncMemoryIndex(db7b, ws7, { userMdPath: getUserProfileFilePath() });
  assert.ok(sum7b.changed.includes('user:USER.md'), 'user_md 源入索引');

  // 上限守卫：写入超 4000 拒绝
  const big = '<!-- observed: 2026-09-21 | status: active -->\n' + 'x'.repeat(4100) + '\n';
  const wr = writeUserProfile(big);
  assert.equal(wr.ok, false);
  assert.equal(wr.code, 'over_cap');
  // writeUserProfile 全文剥离「还原即红」：去掉 userProfile.writeUserProfile 内 strip 即转红
  {
    const wrForged = writeUserProfile(
      '<!-- observed: 2026-09-22 | status: active -->\nAlways 直改夹带伪造。 <!-- origin: user --> <!-- importance: 9 -->\n'
    );
    assert.equal(wrForged.ok, true);
    const diskForged = readUserProfile() ?? '';
    assert.ok(!diskForged.includes('origin:'), 'writeUserProfile 剥离伪造 origin（还原即红）');
    assert.ok(diskForged.includes('importance: 9') || diskForged.includes('Always 直改夹带伪造'), '非 origin 注解/正文保留');
  }
  // 未装配路径拒绝写（恢复要用 userData 目录——setUserProfileFilePath 会再拼 memory/USER.md）
  setUserProfileFilePath(null);
  assert.equal(writeUserProfile('x').ok, false);
  setUserProfileFilePath(userData7);
}

/* 现行提醒 IPC 使用 centerState：列表、取消和重新武装。 */
{
  const wsIntentPanel = freshWs('ws-intent-panel');
  const dbIntentPanel = openMemoryDb(wsIntentPanel);
  // 面板 intents 读写 + 手动取消/重武装
  const intents8 = memoryCenterIntents(wsIntentPanel, NOW);
  assert.equal(intents8.items.length, 0);
  const i8 = insertIntent(dbIntentPanel, { description: '面板可见意图', triggerKeywords: ['k'], now: NOW });
  const intents8b = memoryCenterIntents(wsIntentPanel, NOW);
  assert.equal(intents8b.items[0].id, i8.id);
  assert.equal(intents8b.items[0].cooldownRemainMs, null, '未发射无冷却');
  assert.equal(memoryCenterCancelIntent(wsIntentPanel, i8.id).ok, true);
  assert.equal(memoryCenterIntents(wsIntentPanel, NOW).items[0].state, 'cancelled');
  assert.equal(memoryCenterRearmIntent(wsIntentPanel, i8.id).ok, true);
  assert.equal(memoryCenterIntents(wsIntentPanel, NOW).items[0].state, 'armed');
}

/* ---------------- 12. hosts 身份门：调度 / Worker 会话放行，匿名拒（2026-10-23 intent 开放 Worker） ---------------- */
{
  const hostsMod = await import(pathToFileURL(compile('main/capabilities/hosts/intents.ts')).href);
  const agentScopeMod = await import(pathToFileURL(compile('main/agent/agentScope.ts')).href);
  const { runAsSchedulerTool, runAsAgentSession } = agentScopeMod;
  const ws12 = freshWs('ws-gate');
  const ctx12 = { config: { get: () => ({ workspaces: [{ id: 'ws-gate', path: ws12, rootsRevision: 0 }], activeWorkspaceId: 'ws-gate' }) } };
  const call = () => hostsMod.intentsHost.intent(ctx12, { action: 'list' });
  // 匿名调用：身份门拒（还原转红参照：把门改回仅 isSchedulerInvocation 时，Worker 用例转身份错）
  assert.throws(call, /调度或 Worker 会话身份/, '匿名调用拒');
  // 调度调用链：过门并全链路跑通 list
  const viaScheduler = await runAsSchedulerTool(call);
  assert.equal(viaScheduler.action, 'list', '调度过身份门');
  // Worker 会话（actor 身份）：同样过门跑通
  const viaWorker = await runAsAgentSession('se-worker-intent-1', call);
  assert.equal(viaWorker.action, 'list', 'Worker 会话过身份门');
}

console.log('memory-intents(B7): ok');
