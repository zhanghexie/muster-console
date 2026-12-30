/**
 * GUI 会话 part 级增量推送自测（2026-09-14 性能专项回归）。
 *
 * 背景：一个回合的所有工具卡都挂在同一条 assistant 消息的 parts 上（真机 277 个
 * 工具卡 / 2.29MB 工具输出 / 消息只有 4 条），所以旧实现在每个 tool-start 与
 * tool-result 都推全量 messages——一个回合 554 次、每次渲染层固定开销实测 3.39ms，
 * 主进程另有同量克隆。改为只推变化的那一个 part。
 *
 * 运行: node test/gui-part-push.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = createFixtureDirectory(root, 'gui-part-');
const compile = createSharedCompiler(root, tmp);
const { applyGuiMessageMeta, applyGuiMessagePart, applyGuiToolOutputDelta } = await import(pathToFileURL(compile('shared/guiWorker.ts')).href);

const toolPart = (id, status, output) => ({
  kind: 'tool',
  tool: { id, name: 'Shell', input: { cmd: 'ls' }, status, ...(output ? { output } : {}) }
});
const baseMessages = () => [
  { id: 'm-user', role: 'user', parts: [{ kind: 'text', text: 'hi' }], ts: 1 },
  {
    id: 'm-asst',
    role: 'assistant',
    parts: [{ kind: 'text', text: 'ok' }, toolPart('t1', 'running')],
    ts: 2
  }
];

// ---------- 1. 引用契约：只有目标消息与目标 part 换引用 ----------
{
  const before = baseMessages();
  const after = applyGuiMessagePart(before, 'm-asst', 1, toolPart('t1', 'ok', 'done'));
  assert.ok(after, '正常路径不应返回 null');
  assert.notEqual(after, before, '列表本身必须换引用（否则 setState 不触发）');
  assert.equal(after[0], before[0], '其他消息必须保持原引用，否则那行白重渲');
  assert.notEqual(after[1], before[1], '目标消息必须换引用，否则该行不重渲');
  assert.equal(after[1].parts[0], before[1].parts[0], '同消息内未变的 part 也要保持引用');
  assert.equal(after[1].parts[1].tool.status, 'ok');
  assert.equal(after[1].parts[1].tool.output, 'done');
  assert.equal(before[1].parts[1].tool.status, 'running', '不得原地改传入的旧对象');
}

// ---------- 2. 追加：partIndex === parts.length 是 tool-start 的正常路径 ----------
{
  const before = baseMessages();
  const after = applyGuiMessagePart(before, 'm-asst', 2, toolPart('t2', 'running'));
  assert.ok(after, 'partIndex 等于长度是追加，不是不同步');
  assert.equal(after[1].parts.length, 3);
  assert.equal(after[1].parts[2].tool.id, 't2');
  assert.equal(before[1].parts.length, 2, '旧列表不受影响');
}

// ---------- 3. 不同步：必须返回 null 让调用方回退全量 ----------
{
  const before = baseMessages();
  assert.equal(
    applyGuiMessagePart(before, 'm-not-here', 0, toolPart('t9', 'ok')),
    null,
    '消息不在本地（已清空/fork 走）→ 回退全量'
  );
  assert.equal(
    applyGuiMessagePart(before, 'm-asst', 5, toolPart('t9', 'ok')),
    null,
    'partIndex 跳号（错过前序推送）→ 回退全量，静默丢会让工具卡永久缺块'
  );
  assert.equal(
    applyGuiMessagePart(before, 'm-asst', -1, toolPart('t9', 'ok')),
    null,
    '负下标 → 回退全量'
  );
}

// ---------- 4. host 接线：工具事件走 part，消息级变化仍走全量 sync ----------
// 2026-09-26 host 拆分：事件泵在 host/events.ts，审批/提问处理在 host/approvals.ts
{
  const src = fs.readFileSync(path.join(root, 'src/main/agentSession/host/events.ts'), 'utf8');
  assert.equal(
    (src.match(/syncPart\(host, entry, entry\.assistant/g) ?? []).length,
    2,
    'tool-start 与 tool-result 两处都必须走 syncPart（否则全量 sync 回归）'
  );
  assert.match(
    src,
    /export function appendToolProgress\([\s\S]*?syncToolDelta\(host, entry, assistant, hit, part\.tool\.id, delta\)/,
    '子代理 tool-progress 必须走 syncToolDelta（增量追加工具输出，不再每次克隆全量 output）'
  );
  // 两条退路：挂了计划卡（消息级变化）、找不到对应工具卡（driver 违约）
  assert.match(
    src,
    /entry\.assistant\.plan\) syncEntry\(host, entry\)/,
    '挂计划卡是消息级变化，必须退回全量 sync'
  );
  assert.match(
    src,
    /if \(hit >= 0\) syncPart\(host, entry, entry\.assistant, hit\);\s*else \{ persistEntry\(host, entry, \[entry\.assistant\]\); syncEntry\(host, entry\); \}/,
    '找不到工具卡时必须先保存消息再退回全量 sync'
  );
  // 审批/提问是消息级变化，仍通过全量 sync 发布完整交互状态。
  const approvalsSrc = fs.readFileSync(
    path.join(root, 'src/main/agentSession/host/approvals.ts'),
    'utf8'
  );
  const approvalAt = approvalsSrc.search(/export (async )?function handleApprovalRequest/);
  const questionAt = approvalsSrc.search(/export (async )?function handleUserQuestionRequest/);
  assert.ok(approvalAt > 0 && questionAt > 0, '审批/提问处理函数应存在');
  assert.match(
    approvalsSrc.slice(approvalAt, questionAt),
    /syncEntry\(host, entry\)/,
    '审批卡必须走全量 sync 发布完整状态'
  );
  assert.match(
    approvalsSrc.slice(questionAt, questionAt + 2500),
    /syncEntry\(host, entry\)/,
    '提问卡必须走全量 sync 发布完整状态'
  );
}

// ---------- 5. 渲染层接线：先排干正文增量，缺少已加载的目标时重同步 ----------
{
  const surfaceSrc = fs.readFileSync(
    path.join(root, 'src/renderer/src/chatSurface/agentSessionSurface.tsx'),
    'utf8'
  );
  assert.match(surfaceSrc, /payload\.kind === 'part'/, '必须处理 part 推送');
  assert.match(surfaceSrc, /applyGuiMessagePart\(/, '应复用共享纯函数，不要在 surface 里另写一份');
  assert.match(
    surfaceSrc,
    /if \(!next\) \{(?:\s*\/\/[^\r\n]*)*\s*if \(this\.historyHasEarlier && typeof window\.api\.agentSession\.historyRange === 'function'\) return;\s*this\.resync\(\);/,
    '未加载的历史由分页读取补齐，其他找不到目标的情况必须 resync'
  );
  assert.match(
    surfaceSrc,
    /this\.batcher\.flush\(\);\s*const next = applyGuiMessagePart/,
    'part 落定前必须排干 delta 队列（同消息 partIndex 定位顺序敏感）'
  );
  assert.match(surfaceSrc, /payload\.kind === 'tool-delta'/, '必须处理 tool-delta 增量工具输出');
  assert.match(surfaceSrc, /payload\.kind === 'message-meta'/, '必须处理 message-meta 单消息元数据补丁');
}

// ---------- 6. tool-delta 与 message-meta 增量工具函数契约 ----------
{
  const before = baseMessages();
  const after = applyGuiToolOutputDelta(before, 'm-asst', 1, 't1', 'chunk-1');
  assert.ok(after);
  assert.equal(after[0], before[0], 'tool-delta 不应新建其他消息引用');
  assert.equal(after[1].parts[0], before[1].parts[0], 'tool-delta 不应新建同消息其他 part 引用');
  assert.equal(after[1].parts[1].tool.output, 'chunk-1');
  const after2 = applyGuiToolOutputDelta(after, 'm-asst', 1, 't1', '+chunk-2');
  assert.equal(after2[1].parts[1].tool.output, 'chunk-1+chunk-2');
  assert.equal(applyGuiToolOutputDelta(before, 'm-asst', 1, 'wrong-id', 'x'), null, 'toolId 不匹配必须返回 null 触发 resync');
  assert.equal(applyGuiToolOutputDelta(before, 'm-asst', 0, 't1', 'x'), null, '非工具 part 下标必须返回 null');
  assert.equal(applyGuiToolOutputDelta(before, 'missing', 1, 't1', 'x'), null, '消息不存在必须返回 null');

  const metaPatch = { turnChanges: { id: 'tc-1', state: 'ready', files: [], warnings: [] } };
  const withMeta = applyGuiMessageMeta(before, 'm-asst', metaPatch);
  assert.ok(withMeta);
  assert.equal(withMeta[0], before[0], 'message-meta 只更新目标消息');
  assert.equal(withMeta[1].turnChanges, metaPatch.turnChanges);
  assert.equal(applyGuiMessageMeta(withMeta, 'm-asst', metaPatch), withMeta, '相同引用补丁不重建数组');
  assert.equal(applyGuiMessageMeta(before, 'missing', metaPatch), null, '缺失目标消息返回 null 触发 resync');
}

// ---------- 7. capToolOutput 首尾截断纯函数与边界 ----------
const {
  capToolOutput,
  appendToolProgress,
  handleEvent,
  MAX_TOOL_OUTPUT_CHARS,
  TOOL_OUTPUT_HEAD_CHARS,
  TOOL_OUTPUT_TAIL_CHARS
} = await import(pathToFileURL(compile('main/agentSession/host/events.ts')).href);
const {
  push,
  syncEntry,
  syncPart,
  syncToolDelta,
  syncMessageMeta,
  cancelStreamingPersist,
  flushPendingDeltaPush,
  GUI_DELTA_BATCH_MS,
  GUI_DELTA_BATCH_ELEVATED_MS,
  GUI_DELTA_BATCH_CRITICAL_MS,
  guiDeltaBatchIntervalMs
} = await import(pathToFileURL(compile('main/agentSession/host/base.ts')).href);
const {
  setRendererUnresponsive,
  setMainLoopPressured,
  resetBackpressureForTest
} = await import(pathToFileURL(compile('main/stability/backpressure.ts')).href);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(label, predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(5);
  }
}

try {
  {
    assert.equal(MAX_TOOL_OUTPUT_CHARS, 256 * 1024);
    assert.equal(TOOL_OUTPUT_HEAD_CHARS, 64 * 1024);
    assert.equal(TOOL_OUTPUT_TAIL_CHARS, 192 * 1024);

    assert.equal(capToolOutput('short'), 'short');
    const exact = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS);
    assert.equal(capToolOutput(exact), exact, '恰好等于 256KB 上限时原样返回');

    const headBlock = 'H'.repeat(100_000);
    const midBlock = 'M'.repeat(200_000);
    const tailBlock = 'T'.repeat(300_000);
    const huge = headBlock + midBlock + tailBlock; // 600,000 chars
    const capped = capToolOutput(huge);
    assert.ok(capped.length <= MAX_TOOL_OUTPUT_CHARS, `截断结果 ${capped.length} 必须 ≤ 256KB`);
    assert.ok(capped.startsWith('H'.repeat(60_000)), '必须保留约 64KB 头部内容');
    assert.ok(capped.endsWith('T'.repeat(190_000)), '必须保留约 192KB 尾部内容');
    assert.ok(!capped.includes('M'), '被省略的中间段不得出现在结果中');
    assert.match(capped, /原总计 600000 字符/, '截断标记必须标明原总字符数');
    const omittedMatch = /已省略中间 (\d+) 字符/.exec(capped);
    assert.ok(omittedMatch, '截断标记必须标明已省略字符数');
    const omittedCount = Number(omittedMatch[1]);
    assert.ok(omittedCount > 300_000 && omittedCount < 350_000, `省略字符数 ${omittedCount} 应准确对应中间部分`);

    // 自定义小 maxChars 与代理对边界不撕裂
    const smallEmoji = 'A'.repeat(40) + '😀'.repeat(100) + 'Z'.repeat(80);
    const smallCapped = capToolOutput(smallEmoji, 220);
    assert.ok(smallCapped.length <= 220);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(smallCapped), '不得留下孤立高代理码元');
    assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(smallCapped), '不得留下孤立低代理码元');
    assert.equal(capToolOutput('0123456789abcdef', 8), '01234567', '极小 maxChars 安全截断兜底');
  }

  // ---------- 8. events.ts tool-result 与 appendToolProgress 防 OOM 熔断 ----------
  {
    resetBackpressureForTest();
    const published = [];
    const recordedTools = [];
    const assistant = {
      id: 'm-oom',
      role: 'assistant',
      parts: [{ kind: 'tool', tool: { id: 'call-1', name: 'Shell', input: { cmd: 'spam' }, status: 'running', output: '' } }],
      ts: 10
    };
    const entry = {
      sessionId: 's-oom',
      runtimeId: 'pi',
      cwd: root,
      messages: [assistant],
      assistant,
      busy: true,
      closed: false,
      clearing: false,
      queue: [],
      injections: [],
      injectionUpdates: new Map(),
      compactions: [],
      compactionSeq: 0,
      openCompaction: null,
      lastClosedCompaction: null,
      lastSteeredTexts: []
    };
    const host = {
      entries: new Map([[entry.sessionId, entry]]),
      pushSubs: new Set([(ev) => published.push(ev)]),
      streamPersistTimers: new Map(),
      ctx: {
        config: { get: () => ({ liveThinkingOnly: true }) },
        getWindow: () => null,
        sendToAuxiliaryRenderers: () => {},
        sessions: { get: () => undefined, setBoardReplyPreview: () => {} }
      },
      store: {
        recordDelta: () => {},
        recordToolPart: (_sid, _mid, part, delta) => recordedTools.push({ outputLen: part.tool.output?.length ?? 0, delta }),
        save: () => {}
      }
    };

    try {
      // 8a. 持续灌入 2MB tool-progress（20 × 100KB）：首次超限降级 syncPart，后续内存严守 ≤256KB
      for (let i = 0; i < 20; i++) {
        const tag = i === 0 ? 'HEAD_START_' : i === 19 ? '_FINAL_TAIL_MARKER' : '';
        const chunk = tag + String(i % 10).repeat(100 * 1024 - tag.length);
        appendToolProgress(host, entry, 'call-1', chunk);
        const curLen = assistant.parts[0].tool.output.length;
        assert.ok(curLen <= MAX_TOOL_OUTPUT_CHARS, `第 ${i + 1} 批 progress 后内存长度 ${curLen} 必须 ≤ 256KB`);
      }
      // 首次超限（第 3 批达 300KB）应触发 syncPart（kind: 'part'）
      const partPushes = published.filter((e) => e.kind === 'part');
      assert.ok(partPushes.length >= 1, '首次触发截断必须降级 syncPart 刷新一次受控结果');
      assert.ok(partPushes.length <= 4, `连续 2MB 喷涌时应节流 syncPart，实际仅 ${partPushes.length} 次`);
      assert.ok(assistant.parts[0].tool.output.startsWith('HEAD_START_'), '受控窗口保留头部');
      assert.ok(assistant.parts[0].tool.output.includes('输出过长已截断'), '受控窗口含截断标记');

      // 8b. 首次超限后且在预留窗口内的小块追加仍走 syncToolDelta
      const smallTool = { id: 'call-small', name: 'Shell', input: {}, status: 'running', output: 'A'.repeat(250 * 1024) };
      assistant.parts.push({ kind: 'tool', tool: smallTool });
      published.length = 0;
      appendToolProgress(host, entry, 'call-small', 'B'.repeat(20 * 1024)); // 270KB -> 触发首次截断 syncPart（收敛到 240KB）
      assert.equal(published.at(-1)?.kind, 'part', '首次越界应立即降级 syncPart');
      assert.ok(smallTool.output.length <= MAX_TOOL_OUTPUT_CHARS - 1024);
      published.length = 0;
      appendToolProgress(host, entry, 'call-small', 'TAIL_DELTA_1'); // 240KB + 12B <= 256KB -> 走 syncToolDelta
      assert.equal(published[0]?.kind, 'tool-delta', '预留窗口内后续小块追加应走轻量 syncToolDelta');
      assert.equal(published[0]?.delta, 'TAIL_DELTA_1');

      // 8c. 空 ev.output 的 tool-result 保留最新尾部并收敛到 ≤256KB
      handleEvent(host, entry, { type: 'tool-result', toolCallId: 'call-1', toolName: 'Shell', ok: true, output: '' });
      assert.ok(assistant.parts[0].tool.output.length <= MAX_TOOL_OUTPUT_CHARS);
      assert.ok(assistant.parts[0].tool.output.includes('_FINAL_TAIL_MARKER'), '空 tool-result 必须保留最后节流窗内的最新尾部');

      // 8d. tool-result 自身超 256KB 也会首尾截断
      const bigResult = 'START_RES_' + 'R'.repeat(400 * 1024) + '_END_RES';
      handleEvent(host, entry, { type: 'tool-result', toolCallId: 'call-small', toolName: 'Shell', ok: true, output: bigResult });
      assert.ok(smallTool.output.length <= MAX_TOOL_OUTPUT_CHARS);
      assert.ok(smallTool.output.startsWith('START_RES_'));
      assert.ok(smallTool.output.endsWith('_END_RES'));
      assert.ok(smallTool.output.includes('输出过长已截断'));
    } finally {
      cancelStreamingPersist(host, entry.sessionId);
    }
  }

  // ---------- 9. base.ts leading+trailing delta 合批、liveSeq 严格连续、硬保序冲刷与反压 ----------
  {
    resetBackpressureForTest();
    assert.equal(GUI_DELTA_BATCH_MS, 16);
    assert.equal(GUI_DELTA_BATCH_ELEVATED_MS, 40);
    assert.equal(GUI_DELTA_BATCH_CRITICAL_MS, 120);
    assert.equal(guiDeltaBatchIntervalMs('normal'), 16);
    assert.equal(guiDeltaBatchIntervalMs('elevated'), 40);
    assert.equal(guiDeltaBatchIntervalMs('critical'), 120);

    const emitted = [];
    const diskDeltas = [];
    const diskTools = [];
    const msg = {
      id: 'm1',
      role: 'assistant',
      parts: [
        { kind: 'thinking', text: '' },
        { kind: 'text', text: '' },
        { kind: 'tool', tool: { id: 'tool-a', name: 'Shell', input: {}, status: 'running', output: '' } },
        { kind: 'tool', tool: { id: 'tool-b', name: 'Shell', input: {}, status: 'running', output: '' } }
      ],
      ts: 100
    };
    const entry = {
      sessionId: 's-batch',
      runtimeId: 'pi',
      cwd: root,
      messages: [msg],
      assistant: msg,
      busy: true,
      closed: false,
      clearing: false,
      queue: [],
      injections: [],
      injectionUpdates: new Map(),
      compactions: [],
      compactionSeq: 0,
      openCompaction: null,
      lastClosedCompaction: null,
      lastSteeredTexts: []
    };
    const host = {
      entries: new Map([[entry.sessionId, entry]]),
      pushSubs: new Set([(ev) => emitted.push(ev)]),
      streamPersistTimers: new Map(),
      ctx: {
        getWindow: () => null,
        sendToAuxiliaryRenderers: () => {},
        sessions: { get: () => undefined, setBoardReplyPreview: () => {} }
      },
      store: {
        recordDelta: (_sid, mid, dk, delta) => diskDeltas.push({ mid, dk, delta }),
        recordToolPart: (_sid, mid, part, delta) => diskTools.push({ mid, toolId: part.tool.id, delta }),
        save: () => {}
      }
    };

    const assertLiveSeqContiguous = (events, label) => {
      const seqs = events.filter((e) => typeof e.liveSeq === 'number').map((e) => e.liveSeq);
      assert.ok(seqs.length > 0, `${label}: 应存在带 liveSeq 的消息事件`);
      for (let i = 0; i < seqs.length; i++) {
        assert.equal(seqs[i], i + 1, `${label}: liveSeq 必须从 1 严格单调连续（无跳号），实际 [${seqs.join(', ')}]`);
      }
    };

    try {
      // 9a. Leading + Trailing 合批：首条同步立刻发，窗内 4 条合为 1 条，落盘逐条保真
      for (const ch of ['a', 'b', 'c', 'd', 'e']) {
        push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: ch });
      }
      assert.deepEqual(
        diskDeltas.map((d) => d.delta),
        ['a', 'b', 'c', 'd', 'e'],
        '落盘必须先于发布且逐条保真，不受 IPC 合批影响'
      );
      assert.equal(emitted.length, 1, '首条 delta 必须同步 leading 发出，后续同窗增量暂存合批');
      assert.equal(emitted[0].kind, 'delta');
      assert.equal(emitted[0].delta, 'a');
      assert.equal(emitted[0].liveSeq, 1);

      await waitUntil('trailing delta 窗末发出', () => emitted.length >= 2);
      assert.equal(emitted.length, 2, '4 条同窗 delta 必须合为 1 条发出');
      assert.equal(emitted[1].kind, 'delta');
      assert.equal(emitted[1].delta, 'bcde');
      assert.equal(emitted[1].liveSeq, 2, '合并后的单条事件只分配一次 liveSeq');

      // 等冷却窗完全回归空闲
      await sleep(30);

      // 9b. 切换 deltaKind/partIndex 与 toolId 硬保序冲刷
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 0, deltaKind: 'thinking', delta: 't1' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 0, deltaKind: 'thinking', delta: 't2' });
      // 此时 't1' 已发（seq 3），'t2' 仍在 pending；切换至 text 必须先同步冲刷 't2'（seq 4）
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'x1' });
      assert.equal(emitted.at(-1).deltaKind, 'thinking');
      assert.equal(emitted.at(-1).delta, 't2');
      assert.equal(emitted.at(-1).liveSeq, 4);
      // 紧接着切到 tool-a，同步冲刷 'x1'（seq 5）
      syncToolDelta(host, entry, msg, 2, 'tool-a', 'ta1');
      assert.equal(emitted.at(-1).kind, 'delta');
      assert.equal(emitted.at(-1).delta, 'x1');
      assert.equal(emitted.at(-1).liveSeq, 5);
      // 同 key tool-a 合并
      syncToolDelta(host, entry, msg, 2, 'tool-a', '+ta2');
      // 切到 tool-b，同步冲刷 'ta1+ta2'（seq 6）
      syncToolDelta(host, entry, msg, 3, 'tool-b', 'tb1');
      assert.equal(emitted.at(-1).kind, 'tool-delta');
      assert.equal(emitted.at(-1).toolId, 'tool-a');
      assert.equal(emitted.at(-1).delta, 'ta1+ta2');
      assert.equal(emitted.at(-1).liveSeq, 6);

      // 9c. 非 delta 事件（part / message-meta / sync / busy）前同步冲刷，绝不乱序
      syncPart(host, entry, msg, 3);
      assert.equal(emitted.at(-2).kind, 'tool-delta', 'part 前必须先同步冲刷 pending tool-delta');
      assert.equal(emitted.at(-2).toolId, 'tool-b');
      assert.equal(emitted.at(-2).delta, 'tb1');
      assert.equal(emitted.at(-1).kind, 'part');

      // 发 leading + pending delta，再发 message-meta
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'm-lead' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'm-pend' });
      syncMessageMeta(host, entry, msg, { turnChanges: { id: 'tc1', state: 'ready', files: [], warnings: [] } });
      assert.equal(emitted.at(-2).kind, 'delta', 'message-meta 前必须同步冲刷 pending delta');
      assert.equal(emitted.at(-2).delta, 'm-pend');
      assert.equal(emitted.at(-1).kind, 'message-meta');

      // 发 leading + pending delta，再发 sync
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 's-lead' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 's-pend' });
      syncEntry(host, entry);
      assert.equal(emitted.at(-2).kind, 'delta', 'sync 前必须同步冲刷 pending delta');
      assert.equal(emitted.at(-2).delta, 's-pend');
      assert.equal(emitted.at(-1).kind, 'sync');

      // 发 leading + pending delta，再发非消息事件 busy（busy 不应递增 liveSeq）
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'b-lead' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'b-pend' });
      push(host, { kind: 'busy', sessionId: entry.sessionId, busy: false, queued: 0 });
      assert.equal(emitted.at(-2).kind, 'delta', 'busy 前必须同步冲刷 pending delta');
      assert.equal(emitted.at(-2).delta, 'b-pend');
      assert.equal(emitted.at(-1).kind, 'busy');
      assert.equal(emitted.at(-1).liveSeq, undefined, '非消息事件 busy 不消耗 liveSeq');

      // 9d. 联动 backpressure：critical 放宽至 120ms，恢复 normal 立即排空
      setMainLoopPressured(true);
      assert.equal(guiDeltaBatchIntervalMs(), 40);
      setRendererUnresponsive(true);
      assert.equal(guiDeltaBatchIntervalMs(), 120);

      const countBeforeBp = emitted.length;
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'bp0' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'bp1' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'bp2' });
      assert.equal(emitted.length, countBeforeBp + 1, 'leading bp0 立即发出');
      await sleep(35);
      assert.equal(emitted.length, countBeforeBp + 1, 'critical 态 35ms 内不应触发 trailing 推送');

      setMainLoopPressured(false);
      setRendererUnresponsive(false);
      assert.equal(emitted.length, countBeforeBp + 2, '恢复 normal 后必须立即同步排空合批中的 bp1bp2');
      assert.equal(emitted.at(-1).delta, 'bp1bp2');

      // 9e. flushPendingDeltaPush 与 cancelStreamingPersist（含 clearing 丢弃）
      await sleep(30);
      const countBeforeCancel = emitted.length;
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'c0' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'c1' });
      assert.equal(flushPendingDeltaPush(host, entry), true);
      assert.equal(emitted.length, countBeforeCancel + 2);
      assert.equal(emitted.at(-1).delta, 'c1');

      const countBeforeClear = emitted.length;
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'drop0' });
      push(host, { kind: 'delta', sessionId: entry.sessionId, messageId: 'm1', partIndex: 1, deltaKind: 'text', delta: 'drop1' });
      entry.clearing = true;
      cancelStreamingPersist(host, entry.sessionId);
      await sleep(35);
      assert.equal(emitted.length, countBeforeClear + 1, 'clearing 时 cancelStreamingPersist 必须丢弃未发 pending 且清定时器');

      // 全链路 liveSeq 严格单调连续 1..N 校验
      assertLiveSeqContiguous(emitted, '全链路 delta/tool-delta/part/message-meta/sync');
    } finally {
      resetBackpressureForTest();
      cancelStreamingPersist(host, entry.sessionId);
    }
  }

  // ---------- 10. 审阅回归：JSON 截断保合法结构 + 工具尾刷定时器 + 历史快照对齐 liveSeq ----------
  {
    const { capToolPayloadText } = await import(pathToFileURL(compile('main/stability/toolPayloadCap.ts')).href);
    const { appendDelta, appendToolProgress, capToolOutput, MAX_TOOL_OUTPUT_CHARS } = await import(
      pathToFileURL(compile('main/agentSession/host/events.ts')).href
    );
    const { cancelStreamingPersist, flushEntryToolCaps, flushPendingDeltaPush } = await import(
      pathToFileURL(compile('main/agentSession/host/base.ts')).href
    );
    const { getHistory, getHistoryRange } = await import(
      pathToFileURL(compile('main/agentSession/host/settings.ts')).href
    );

    // 10a. JSON 工具参数/结果超限时必须保持合法 JSON、保留关键字段，且总长度严格 <= maxChars
    const hugeArgs = JSON.stringify({
      file_path: 'src/demo.ts',
      old_string: 'A'.repeat(160 * 1024),
      new_string: 'B'.repeat(160 * 1024)
    });
    const cappedArgs = capToolPayloadText(hugeArgs, 128 * 1024);
    assert.ok(cappedArgs.length <= 128 * 1024, `JSON 参数截断后不得超预算，实际 ${cappedArgs.length}`);
    const parsedArgs = JSON.parse(cappedArgs);
    assert.equal(parsedArgs.file_path, 'src/demo.ts', '关键字段 file_path 必须保留');

    const hugeResult = JSON.stringify({
      ok: true,
      box: 'inbox',
      link: 'ui/1-chart.inline.html',
      messages: [
        { id: 'm1', subject: 'hello', text: 'Z'.repeat(320 * 1024) }
      ]
    });
    const cappedResult = capToolOutput(hugeResult, MAX_TOOL_OUTPUT_CHARS);
    assert.ok(cappedResult.length <= MAX_TOOL_OUTPUT_CHARS, `JSON 结果截断后不得超预算，实际 ${cappedResult.length}`);
    const parsedResult = JSON.parse(cappedResult);
    assert.equal(parsedResult.ok, true);
    assert.equal(parsedResult.box, 'inbox');
    assert.equal(parsedResult.link, 'ui/1-chart.inline.html');

    // 10b. 首次截断后 250ms 窗内继续追加并停流：尾刷定时器必须把最新尾部同步落盘并广播 syncPart
    const tool = { id: 'tool-tail', name: 'bash', status: 'running', input: {}, output: '' };
    const assistant = { id: 'm-tail', role: 'assistant', parts: [{ kind: 'tool', tool }], ts: 1 };
    const tailEmitted = [];
    const entry = {
      sessionId: 's-tail',
      runtimeId: 'pi',
      cwd: '.',
      mode: 'auto',
      busy: true,
      messages: [assistant],
      assistant,
      injections: [],
      compactions: [],
      slashCommands: [],
      queue: [],
      closed: false,
      clearing: false,
      eventWriteFlush: null,
      messagesVersion: 'v0',
      liveSeq: 0
    };
    const host = {
      entries: new Map([[entry.sessionId, entry]]),
      pushSubs: new Set([(ev) => tailEmitted.push(ev)]),
      streamPersistTimers: new Map(),
      ctx: {
        getWindow: () => null,
        sendToAuxiliaryRenderers: () => {},
        sessions: { get: () => undefined, setBoardReplyPreview: () => {} },
        config: { get: () => ({ llm: { providers: [] } }) }
      },
      store: {
        recordDelta: () => {},
        recordToolPart: () => {},
        save: () => {},
        metadataForMessages: () => ({ injections: [], compactions: [], metadataStatus: 'ready' })
      }
    };

    try {
      appendToolProgress(host, entry, 'tool-tail', 'H'.repeat(300_000));
      const syncPartsAfterFirst = tailEmitted.filter((e) => e.kind === 'part').length;
      assert.equal(syncPartsAfterFirst, 1);
      // 紧接着在 250ms 内再塞 20_000 字符（带明确尾部哨兵）然后彻底停流
      appendToolProgress(host, entry, 'tool-tail', `${'T'.repeat(19_980)}FINAL_TAIL_SENTINEL!`);
      assert.equal(tailEmitted.filter((e) => e.kind === 'part').length, 1, '节流窗内不立即重发 syncPart');

      // 等尾刷定时器触发（250ms 窗 + 余量）
      await new Promise((r) => setTimeout(r, 340));
      const partEvents = tailEmitted.filter((e) => e.kind === 'part');
      assert.equal(partEvents.length, 2, '停流后单一尾刷定时器必须触发第 2 次 syncPart');
      assert.ok(partEvents[1].part.tool.output.includes('FINAL_TAIL_SENTINEL!'), '尾刷广播必须包含最新尾部');
      assert.ok(tool.output.includes('FINAL_TAIL_SENTINEL!'), '内存投影必须包含最新尾部');

      // 10c. 中途冷读 getHistoryRange / getHistory：必须先排空 pending delta，快照内容与 liveSeq 严格一致（防 ABB 重复追加）
      assistant.parts.push({ kind: 'text', text: '' });
      const beforeSeqCount = tailEmitted.length;
      appendDelta(host, entry, 'text', 'A');
      appendDelta(host, entry, 'text', 'B');
      // 此时 'B' 原本在 pending 合批窗里；调用 getHistoryRange 必须先同步冲刷 'B' 再返回快照
      const page = getHistoryRange(host, entry.sessionId, undefined, 50);
      assert.ok(page);
      const snapText = page.messages[0].parts[1].text;
      assert.equal(snapText, 'AB');
      const flushedEvents = tailEmitted.slice(beforeSeqCount);
      assert.equal(flushedEvents.length, 2, 'getHistoryRange 前必须同步冲刷 pending delta B');
      assert.equal(page.liveSeq, flushedEvents[1].liveSeq, '快照 liveSeq 必须已覆盖 B，防止渲染层再追加一次 B');

      // 等待冷却窗结束，确认不会再次发出重复的 B
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(tailEmitted.length, beforeSeqCount + 2, '快照返回后绝不能再补发已含于快照的 B');

      // getHistory 同理
      appendDelta(host, entry, 'text', 'C');
      appendDelta(host, entry, 'text', 'D');
      const hist = getHistory(host, entry.sessionId);
      assert.equal(hist.messages[0].parts[1].text, 'ABCD');
      assert.equal(hist.liveSeq, tailEmitted.at(-1).liveSeq);
      assert.equal(flushPendingDeltaPush(host, entry), false);
      flushEntryToolCaps(host, entry, false);
    } finally {
      cancelStreamingPersist(host, entry.sessionId);
    }
  }
} finally {
  resetBackpressureForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('gui-part-push: 10 组断言全过');
