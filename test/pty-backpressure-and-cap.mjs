/**
 * PTY 输出硬熔断与真实内核背压回归测试（Phase 1D）：
 * 1. 单帧推送字节上限 ≤ 64KB（含多拍分帧拼接完整、UTF-16 代理对边界完整）
 * 2. 超 512KB 高水位触发 proc.pause()，排空回落至 ≤ 128KB 低水位触发 proc.resume()
 * 3. 无 pause/resume 方法的 mock/平台优雅降级
 * 4. 联动 backpressure.ts：setRendererUnresponsive(true) 放宽合批（120ms），切回 false 立即排空
 * 5. onExit 按 ≤ 64KB 切片先于 pty:exit 排空并清定时器；kill/close 清定时器无泄漏
 * 6. scrollback 与输出游标契约保持不变
 *
 * 运行: node test/pty-backpressure-and-cap.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = createFixtureDirectory(root, 'pty-backpressure-');
const compile = createSharedCompiler(root, dir);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(label, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(5);
  }
}

try {
  // 先编译 manager.ts 与 backpressure.ts，并种 fake node-pty shim
  const managerEntry = compile('main/pty/manager.ts');
  const bpEntry = compile('main/stability/backpressure.ts');
  const ptyDir = path.join(dir, 'node_modules/node-pty');
  fs.mkdirSync(ptyDir, { recursive: true });
  fs.writeFileSync(path.join(ptyDir, 'package.json'), '{"type":"module","exports":"./index.js"}');
  fs.writeFileSync(path.join(ptyDir, 'index.js'), 'export const spawn = (...args) => globalThis.__ptyBackpressureSpawn(...args);');

  const {
    PtyManager,
    PTY_DATA_FLUSH_MS,
    PTY_DATA_FLUSH_ELEVATED_MS,
    PTY_DATA_FLUSH_CRITICAL_MS,
    MAX_PTY_PUSH_CHUNK_CHARS,
    PTY_HIGH_WATER_CHARS,
    PTY_LOW_WATER_CHARS,
    ptyFlushIntervalMs,
    takeBoundedPtyChunk
  } = await import(pathToFileURL(managerEntry).href);
  const {
    getPressureLevel,
    setRendererUnresponsive,
    setMainLoopPressured,
    resetBackpressureForTest
  } = await import(pathToFileURL(bpEntry).href);

  // ---------- 1. 常量与切片纯函数契约 ----------
  assert.equal(PTY_DATA_FLUSH_MS, 8);
  assert.equal(PTY_DATA_FLUSH_ELEVATED_MS, 32);
  assert.equal(PTY_DATA_FLUSH_CRITICAL_MS, 120);
  assert.equal(MAX_PTY_PUSH_CHUNK_CHARS, 64 * 1024);
  assert.equal(PTY_HIGH_WATER_CHARS, 512 * 1024);
  assert.equal(PTY_LOW_WATER_CHARS, 128 * 1024);
  assert.equal(ptyFlushIntervalMs('normal'), 8);
  assert.equal(ptyFlushIntervalMs('elevated'), 32);
  assert.equal(ptyFlushIntervalMs('critical'), 120);

  {
    const emoji = '😀'; // 2 个 UTF-16 码元
    const raw = 'a'.repeat(9) + emoji + 'b'.repeat(5);
    const q = { chunks: [raw], headOffset: 0, totalChars: raw.length };
    const first = takeBoundedPtyChunk(q, 10);
    assert.equal(first, 'a'.repeat(9), '切点落在高代理码元时退回 1 码元，不撕裂代理对');
    const second = takeBoundedPtyChunk(q, 10);
    assert.equal(second, emoji + 'b'.repeat(5));
    assert.equal(q.totalChars, 0);
    assert.equal(q.chunks.length, 0);
  }

  let nextFakeOptions = { withPause: true };
  const spawnedProcs = [];
  globalThis.__ptyBackpressureSpawn = () => {
    const dataListeners = [];
    const exitListeners = [];
    const opts = nextFakeOptions;
    const proc = {
      pid: 1000 + spawnedProcs.length,
      pauseCalls: 0,
      resumeCalls: 0,
      onData: (fn) => { dataListeners.push(fn); return { dispose() {} }; },
      onExit: (fn) => { exitListeners.push(fn); return { dispose() {} }; },
      write() {},
      kill() {},
      resize() {},
      emitData: (value) => { for (const fn of dataListeners) fn(value); },
      emitExit: (code = 0) => { for (const fn of exitListeners) fn({ exitCode: code }); }
    };
    if (opts.withPause) {
      proc.pause = () => { proc.pauseCalls += 1; };
      proc.resume = () => { proc.resumeCalls += 1; };
    }
    spawnedProcs.push(proc);
    return proc;
  };

  const makeFixture = () => {
    const sent = [];
    let onSendHook = null;
    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => {
          sent.push({ channel, payload, at: Date.now() });
          onSendHook?.(channel, payload);
        }
      }
    };
    const manager = new PtyManager(() => fakeWin, ({ launch, spawn }) => {
      const proc = spawn(launch);
      let exited = false;
      const completed = new Promise((resolve) => proc.onExit(() => { exited = true; resolve(); }));
      return {
        ready: Promise.resolve(),
        completed,
        close: async () => { if (!exited) proc.emitExit(0); }
      };
    });
    const spawnSession = async (id, withPause = true) => {
      nextFakeOptions = { withPause };
      await manager.spawn(id, { command: 'fixture', args: [] }, process.cwd());
      return spawnedProcs.at(-1);
    };
    return {
      manager,
      sent,
      setOnSendHook: (fn) => { onSendHook = fn; },
      spawnSession
    };
  };

  // ---------- 2. 单帧 ≤ 64KB 切片 + scrollback / 输出游标契约 ----------
  {
    resetBackpressureForTest();
    const { manager, sent, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-cap');
      const payload = 'A'.repeat(70_000) + 'B'.repeat(70_000) + 'C'.repeat(60_000); // 200,000 chars
      const cursorBefore = manager.getOutputCursor('s-cap');
      proc.emitData(payload);

      // 游标与 scrollback 同步即时更新，不受 IPC 切片延迟影响
      const cursorAfter = manager.getOutputCursor('s-cap');
      assert.notEqual(cursorAfter, cursorBefore);
      assert.ok(cursorAfter.endsWith(`:${payload.length}`), '输出游标计数保持精确同步');
      assert.ok(manager.getBuffer('s-cap').endsWith('C'.repeat(1000)), 'scrollback 保持即时追加');
      assert.equal(proc.pauseCalls, 0, '200KB 未达 512KB 高水位，不应触发 pause');

      await waitUntil('200KB 分帧排空', () => manager.getPendingDataChars('s-cap') === 0 && !manager.hasPendingFlushTimer('s-cap'));
      const dataFrames = sent.filter((item) => item.channel === 'pty:data');
      assert.ok(dataFrames.length >= 4, `200KB 按 64KB 切片应至少分 4 帧，实际 ${dataFrames.length}`);
      for (const frame of dataFrames) {
        assert.ok(
          frame.payload.data.length <= MAX_PTY_PUSH_CHUNK_CHARS,
          `单帧长度 ${frame.payload.data.length} 不得超过 64KB 上限`
        );
      }
      assert.equal(
        dataFrames.map((item) => item.payload.data).join(''),
        payload,
        '全部切片拼接必须与原始输出一字不差'
      );
    } finally {
      await manager.killAllAndWait();
    }
  }

  // ---------- 3. 高水位 512KB 触发 proc.pause()，低水位 128KB 触发 proc.resume() ----------
  {
    resetBackpressureForTest();
    const { manager, sent, setOnSendHook, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-water');
      const chunkA = 'X'.repeat(300 * 1024);
      const chunkB = 'Y'.repeat(300 * 1024);
      const chunkC = 'Z'.repeat(10 * 1024);
      proc.emitData(chunkA);
      assert.equal(proc.pauseCalls, 0, '300KB 未超 512KB 高水位');
      proc.emitData(chunkB);
      assert.equal(proc.pauseCalls, 1, '600KB 超过 512KB 高水位必须立刻调用 proc.pause()');
      assert.equal(manager.isPtyPaused('s-water'), true);
      proc.emitData(chunkC);
      assert.equal(proc.pauseCalls, 1, '已处于 pause 态时不重复调用 proc.pause()');

      const waterMarksOnSend = [];
      setOnSendHook((channel) => {
        if (channel !== 'pty:data') return;
        const remaining = manager.getPendingDataChars('s-water');
        waterMarksOnSend.push({ remaining, resumeCalls: proc.resumeCalls });
        if (remaining > PTY_LOW_WATER_CHARS) {
          assert.equal(proc.resumeCalls, 0, `剩余 ${remaining} > 128KB 时不得提前 resume`);
        }
      });

      await waitUntil('610KB 排空并 resume', () => manager.getPendingDataChars('s-water') === 0 && !manager.hasPendingFlushTimer('s-water'));
      assert.equal(proc.resumeCalls, 1, '排空回落至 128KB 以下必须调用一次 proc.resume()');
      assert.equal(manager.isPtyPaused('s-water'), false);
      assert.ok(waterMarksOnSend.some((m) => m.remaining > PTY_LOW_WATER_CHARS && m.resumeCalls === 0), '应观测到低水位之上的背压保持态');
      const dataFrames = sent.filter((item) => item.channel === 'pty:data');
      assert.ok(dataFrames.every((f) => f.payload.data.length <= MAX_PTY_PUSH_CHUNK_CHARS));
      assert.equal(dataFrames.map((f) => f.payload.data).join(''), chunkA + chunkB + chunkC);
    } finally {
      await manager.killAllAndWait();
    }
  }

  // ---------- 4. 兼容无 pause/resume 方法的 mock / 平台 ----------
  {
    resetBackpressureForTest();
    const { manager, sent, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-nopause', false);
      assert.equal(typeof proc.pause, 'undefined');
      const big = 'N'.repeat(550 * 1024);
      proc.emitData(big);
      await waitUntil('无 pause mock 排空', () => manager.getPendingDataChars('s-nopause') === 0);
      assert.equal(sent.filter((f) => f.channel === 'pty:data').map((f) => f.payload.data).join(''), big);
    } finally {
      await manager.killAllAndWait();
    }
  }

  // ---------- 5. 联动 backpressure.ts（elevated / critical 放宽合批，切回 normal 立即排空） ----------
  {
    resetBackpressureForTest();
    const { manager, sent, spawnSession } = makeFixture();
    try {
      setMainLoopPressured(true);
      assert.equal(getPressureLevel(), 'elevated');
      assert.equal(ptyFlushIntervalMs(), 32);

      setRendererUnresponsive(true);
      assert.equal(getPressureLevel(), 'critical');
      assert.equal(ptyFlushIntervalMs(), 120);

      const proc = await spawnSession('s-bp');
      proc.emitData('deferred-while-critical');
      // 等 30ms：远超 normal(8ms)，仍小于 critical(120ms) —— 不应被发出
      await sleep(30);
      assert.equal(
        sent.filter((f) => f.channel === 'pty:data').length,
        0,
        'critical 态必须放宽合批至 120ms，30ms 内不应过早刷出'
      );

      // 切回 normal（先清 elevated 再清 unresponsive）后立即排空
      setMainLoopPressured(false);
      setRendererUnresponsive(false);
      assert.equal(getPressureLevel(), 'normal');
      const afterRecover = sent.filter((f) => f.channel === 'pty:data');
      assert.equal(afterRecover.length, 1, '切回 normal 必须立即排空暂缓数据');
      assert.equal(afterRecover[0].payload.data, 'deferred-while-critical');
      assert.equal(manager.hasPendingFlushTimer('s-bp'), false);

      // critical 态 + 高水位：源头 pause 止血，恢复 normal 后立即排空首帧并最终 resume
      sent.length = 0;
      setRendererUnresponsive(true);
      const flood = 'F'.repeat(560 * 1024);
      proc.emitData(flood);
      assert.equal(proc.pauseCalls, 1, 'critical 态达到高水位必须立即 proc.pause() 源头止血');
      assert.equal(sent.filter((f) => f.channel === 'pty:data').length, 0);

      setRendererUnresponsive(false);
      assert.equal(
        sent.filter((f) => f.channel === 'pty:data').length,
        1,
        '恢复 normal 时立即同步发出第一帧（≤64KB），随后以 8ms 排空剩余'
      );
      assert.equal(sent[0].payload.data.length, MAX_PTY_PUSH_CHUNK_CHARS);
      await waitUntil('critical 恢复后全部排空', () => manager.getPendingDataChars('s-bp') === 0);
      assert.equal(proc.resumeCalls, 1);
      assert.equal(sent.filter((f) => f.channel === 'pty:data').map((f) => f.payload.data).join(''), flood);
    } finally {
      resetBackpressureForTest();
      await manager.killAllAndWait();
    }
  }

  // ---------- 6. onExit 切片排空尾部先于 pty:exit 且清理定时器 ----------
  {
    resetBackpressureForTest();
    const { manager, sent, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-exit');
      const tail = 'E'.repeat(150 * 1024);
      proc.emitData(tail);
      assert.equal(manager.hasPendingFlushTimer('s-exit'), true);
      proc.emitExit(0);

      assert.equal(manager.hasPendingFlushTimer('s-exit'), false, 'onExit 必须立即清理排队定时器');
      assert.equal(manager.getPendingDataChars('s-exit'), 0);
      const exitIdx = sent.findIndex((f) => f.channel === 'pty:exit');
      assert.ok(exitIdx >= 3, '150KB 尾部必须按 ≤64KB 分帧且全部先于 pty:exit 送达');
      const beforeExit = sent.slice(0, exitIdx).filter((f) => f.channel === 'pty:data');
      assert.ok(beforeExit.every((f) => f.payload.data.length <= MAX_PTY_PUSH_CHUNK_CHARS));
      assert.equal(beforeExit.map((f) => f.payload.data).join(''), tail);

      const countAtExit = sent.length;
      await sleep(30);
      assert.equal(sent.length, countAtExit, 'onExit 后不得有延迟泄漏的定时器继续发送');
    } finally {
      await manager.killAllAndWait();
    }
  }

  // ---------- 7. kill / close 清理定时器无泄漏 ----------
  {
    resetBackpressureForTest();
    const { manager, sent, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-kill');
      proc.emitData('K'.repeat(200 * 1024));
      assert.equal(manager.hasPendingFlushTimer('s-kill'), true);
      assert.equal(manager.getPendingDataChars('s-kill'), 200 * 1024);

      await manager.killAndWait('s-kill');
      assert.equal(manager.hasPendingFlushTimer('s-kill'), false, 'killAndWait 必须清空排队定时器');
      assert.equal(manager.getPendingDataChars('s-kill'), 0, 'killAndWait 必须清空待推缓冲');

      const countAfterKill = sent.filter((f) => f.channel === 'pty:data').length;
      await sleep(40);
      assert.equal(
        sent.filter((f) => f.channel === 'pty:data').length,
        countAfterKill,
        'kill/close 后不应有任何残余定时器触发延迟 pty:data 推送'
      );
    } finally {
      await manager.killAllAndWait();
    }
  }

  // ---------- 8. P2-1：剩 1 码元落在大字符代理对上绝不拆对 ----------
  {
    const queue = {
      chunks: ['x'.repeat(MAX_PTY_PUSH_CHUNK_CHARS - 1), '😀tail'],
      headOffset: 0,
      totalChars: MAX_PTY_PUSH_CHUNK_CHARS - 1 + '😀tail'.length
    };
    const first = takeBoundedPtyChunk(queue, MAX_PTY_PUSH_CHUNK_CHARS);
    assert.equal(first.length, MAX_PTY_PUSH_CHUNK_CHARS - 1, '剩 1 码元遇高代理必须把整对延后下一帧');
    assert.ok(!/[\uD800-\uDBFF]$/.test(first), '首帧末尾不得出现孤立高代理');
    const second = takeBoundedPtyChunk(queue, MAX_PTY_PUSH_CHUNK_CHARS);
    assert.equal(second, '😀tail', '下一帧必须完整保留表情代理对');
    assert.equal(queue.totalChars, 0);
  }

  // ---------- 9. P1-5：IPC send 抛错不卡死已暂停 PTY、不中断续调度与退出清理 ----------
  {
    resetBackpressureForTest();
    let shouldThrow = true;
    let exitListenerCalled = false;
    const { manager, setOnSendHook, spawnSession } = makeFixture();
    setOnSendHook((channel) => {
      if (shouldThrow && channel === 'pty:data') {
        throw new Error('simulated IPC send error');
      }
    });
    manager.addExitListener(() => { exitListenerCalled = true; });
    try {
      const proc = await spawnSession('s-err', true);
      // 推入 520KiB 触发 pause() 背压
      proc.emitData('E'.repeat(520 * 1024));
      assert.equal(manager.isPtyPaused('s-err'), true, '超 512KiB 应进入 pause 态');

      // 即使 IPC 抛错：队列也必须继续消化、定时器续调度，待降到低水位以下必须恢复 resume()
      await waitUntil('即使 IPC 抛错也必须排空队列并 resume', () => manager.getPendingDataChars('s-err') === 0, 2000);
      assert.equal(manager.isPtyPaused('s-err'), false, '排空后必须调用 resume 解除背压');
      assert.ok(proc.resumeCalls >= 1, 'proc.resume 必须被调用');

      // 退出时即使 drain 发送抛错，也必须完成全部退出清理与监听器回调
      proc.emitData('Z'.repeat(80 * 1024));
      proc.emitExit(0);
      assert.equal(exitListenerCalled, true, 'drain 抛错不得阻断退出清理与 exitListener');
      assert.equal(manager.hasPendingFlushTimer('s-err'), false);
    } finally {
      shouldThrow = false;
      await manager.killAllAndWait();
    }
  }

  // ---------- 10. P1-6：积压期间重挂快照 + pty:data 区间去重不重复回放 ----------
  {
    resetBackpressureForTest();
    const { dedupPtyDataChunk } = await import(pathToFileURL(compile('renderer/src/terminalRegistry.ts')).href);
    const { manager, sent, spawnSession } = makeFixture();
    try {
      const proc = await spawnSession('s-dedup');
      const burst = `${'A'.repeat(90 * 1024)}${'B'.repeat(90 * 1024)}`;
      proc.emitData(burst);

      // 立刻模拟终端重挂读取快照（此时 200KB 全部在 scrollback 里，但 pty:data 一帧都还没发！）
      const snap = manager.getBufferSnapshot('s-dedup');
      assert.ok(snap);
      assert.equal(snap.data, burst);
      assert.equal(snap.endOffset, burst.length);

      // 模拟渲染层写入快照后，陆续收到积压的所有 pty:data 帧 + 后续新增尾部
      const cursor = { generation: snap.generation, endOffset: snap.endOffset };
      let written = snap.data;

      await waitUntil('积压帧全部分帧发出', () => manager.getPendingDataChars('s-dedup') === 0, 2000);
      for (const frame of sent.filter((f) => f.channel === 'pty:data')) {
        written += dedupPtyDataChunk(frame.payload.data, frame.payload, cursor);
      }
      assert.equal(written.length, burst.length, '积压帧必须全部被区间去重跳过，零重复写入');

      // 后续新到达的增量必须正常写入（无丢失）
      const sentBeforeTail = sent.length;
      proc.emitData('NEW_TAIL_AFTER_SNAP');
      await waitUntil('新尾部发出', () => sent.length > sentBeforeTail, 1000);
      for (const frame of sent.slice(sentBeforeTail).filter((f) => f.channel === 'pty:data')) {
        written += dedupPtyDataChunk(frame.payload.data, frame.payload, cursor);
      }
      assert.equal(written, `${burst}NEW_TAIL_AFTER_SNAP`);

      // 验证部分重叠裁剪与新代际重置
      const partial = dedupPtyDataChunk('12345', { generation: snap.generation, startOffset: cursor.endOffset - 2, endOffset: cursor.endOffset + 3 }, cursor);
      assert.equal(partial, '345');
      const nextGen = dedupPtyDataChunk('FRESH', { generation: 'gen-2', startOffset: 0, endOffset: 5 }, cursor);
      assert.equal(nextGen, 'FRESH');
      assert.equal(cursor.generation, 'gen-2');
      assert.equal(cursor.endOffset, 5);
    } finally {
      await manager.killAllAndWait();
    }
  }

  console.log('pty-backpressure-and-cap: 10 组断言全过');
} finally {
  delete globalThis.__ptyBackpressureSpawn;
  fs.rmSync(dir, { recursive: true, force: true });
}
