/**
 * 运行期稳定性回归测试（Phase 1C）：
 * - WorkerLaunchGate：并发上限 ≤ 2、FIFO 顺序、AbortSignal 取消排队不漏槽、
 *   异常释放槽位、重复 release 幂等、环境变量覆盖
 * - backpressure.ts 状态机：normal / elevated / critical 优先级、订阅通知与异常隔离
 * - eventLoopWatchdog：可控模拟采样触发 elevated / 连续 3 个健康窗口恢复 normal、
 *   hang.log 结构化写入与 1MB 轮转、失败静默、漂移降级、stop() 彻底清理
 * - 静态核查：src/main/index.ts 与 src/main/agentSession/host/connection.ts 接线
 *
 * 运行: node test/runtime-watchdog-and-gate.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-watchdog-gate-'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(label, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

try {
  const compile = createSharedCompiler(root, tmp);
  const bp = await import(pathToFileURL(compile('main/stability/backpressure.ts')).href);
  const gateMod = await import(pathToFileURL(compile('main/stability/workerLaunchGate.ts')).href);
  const watchdogMod = await import(pathToFileURL(compile('main/stability/eventLoopWatchdog.ts')).href);

  // ── 1. WorkerLaunchGate ──────────────────────────────────────────────────
  {
    const {
      WorkerLaunchGate,
      DEFAULT_WORKER_CONNECT_TIMEOUT_MS,
      resolveWorkerLaunchConcurrency,
      resolveWorkerConnectTimeoutMs,
      raceBoundedConnect,
      workerLaunchGate
    } = gateMod;
    assert.equal(workerLaunchGate.stats().maxConcurrent >= 1, true, '全局默认实例已初始化');
    assert.equal(resolveWorkerLaunchConcurrency(undefined, undefined), 2, '默认并发上限为 2');
    assert.equal(resolveWorkerLaunchConcurrency(undefined, '4'), 4, '环境变量可覆盖并发上限');
    assert.equal(resolveWorkerLaunchConcurrency(3, '5'), 3, '构造参数优先于环境变量');
    assert.equal(resolveWorkerLaunchConcurrency(undefined, '0'), 2, '非法环境变量回退默认 2');
    assert.equal(resolveWorkerLaunchConcurrency(undefined, 'abc'), 2, '非数字环境变量回退默认 2');
    assert.equal(DEFAULT_WORKER_CONNECT_TIMEOUT_MS, 45_000, '默认连接超时上限为 45s');
    assert.equal(resolveWorkerConnectTimeoutMs(undefined, undefined), 45_000);
    assert.equal(resolveWorkerConnectTimeoutMs(undefined, '12000'), 12_000);
    assert.equal(resolveWorkerConnectTimeoutMs(250, '12000'), 250);
    assert.equal(resolveWorkerConnectTimeoutMs(undefined, '0'), 45_000);
    assert.equal(resolveWorkerConnectTimeoutMs(undefined, 'bad'), 45_000);

    // 1a. 并发 5 个启动任务，上限 2：并行数恒 ≤ 2 且严格按 FIFO 顺序进入
    const gate = new WorkerLaunchGate(2);
    let inFlight = 0;
    let peakInFlight = 0;
    const enterOrder = [];
    const resolvers = [];
    const tasks = [0, 1, 2, 3, 4].map((idx) =>
      gate.run(async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        enterOrder.push(idx);
        await new Promise((resolve) => {
          resolvers[idx] = resolve;
        });
        inFlight -= 1;
        return idx * 10;
      })
    );

    await waitUntil('first two tasks enter', () => enterOrder.length === 2);
    assert.deepEqual(enterOrder, [0, 1], '前 2 个任务立即进入');
    assert.deepEqual(gate.stats(), { active: 2, queued: 3, maxConcurrent: 2 });

    // 放行任务 0 → 必须按 FIFO 唤醒任务 2
    resolvers[0]();
    await waitUntil('task 2 enters', () => enterOrder.length === 3);
    assert.deepEqual(enterOrder, [0, 1, 2], '按 FIFO 唤醒第 3 个任务');
    assert.equal(peakInFlight, 2, '最大并行数恒 ≤ 2');
    assert.deepEqual(gate.stats(), { active: 2, queued: 2, maxConcurrent: 2 });

    // 放行其余任务
    resolvers[1]();
    await waitUntil('task 3 enters', () => enterOrder.length === 4);
    resolvers[2]();
    await waitUntil('task 4 enters', () => enterOrder.length === 5);
    resolvers[3]();
    resolvers[4]();

    const results = await Promise.all(tasks);
    assert.deepEqual(results, [0, 10, 20, 30, 40]);
    assert.deepEqual(enterOrder, [0, 1, 2, 3, 4], '5 个任务严格按 FIFO 顺序进入');
    assert.equal(peakInFlight, 2, '全程最大并行数恒为 2');
    assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 });

    // 1b. AbortSignal 取消排队（立即摘除并 reject，不泄漏槽位）+ 已取消 signal 不占槽
    const preAborted = new AbortController();
    preAborted.abort(new Error('already cancelled'));
    await assert.rejects(() => gate.acquire(preAborted.signal), /already cancelled/);
    assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 }, '已取消 signal 不占槽');

    const r1 = await gate.acquire();
    const r2 = await gate.acquire();
    assert.deepEqual(gate.stats(), { active: 2, queued: 0, maxConcurrent: 2 });

    const abortB = new AbortController();
    const waiterB = gate.acquire(abortB.signal);
    const waiterC = gate.acquire();
    assert.deepEqual(gate.stats(), { active: 2, queued: 2, maxConcurrent: 2 });

    abortB.abort(new Error('cancel waiter B'));
    await assert.rejects(() => waiterB, /cancel waiter B/);
    assert.deepEqual(gate.stats(), { active: 2, queued: 1, maxConcurrent: 2 }, '取消排队立刻从队列摘除');

    // 1c. 重复 release 幂等：r1 调用 3 次只释放 1 个槽位，只唤醒 waiterC，不会让 active 下溢
    r1();
    r1();
    r1();
    const rC = await waiterC;
    assert.deepEqual(gate.stats(), { active: 2, queued: 0, maxConcurrent: 2 }, '重复 release 幂等且仅交接 1 槽');
    r2();
    r2();
    assert.deepEqual(gate.stats(), { active: 1, queued: 0, maxConcurrent: 2 });
    rC();
    rC();
    assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 });

    // 1d. run() 内抛异常必须释放槽位，不饿死后续排队者
    const s1 = await gate.acquire();
    let secondEntered = false;
    const failing = gate.run(async () => {
      await sleep(15);
      throw new Error('connect boom');
    });
    const queuedAfterFail = gate.run(async () => {
      secondEntered = true;
      return 'recovered';
    });
    await assert.rejects(() => failing, /connect boom/);
    assert.equal(await queuedAfterFail, 'recovered', '异常释放槽位后排队任务正常执行');
    assert.equal(secondEntered, true);
    s1();
    assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 });

    // 1e. P1-9 回归：2 个永不 settle 的 connect 被取消后槽位立刻释放，第 3 个排队任务立即放行；
    //     迟到 resolve 的连接被 onLateResolve 回收，迟到 reject 不产生 unhandledRejection
    let unhandledCount = 0;
    const onUnhandled = () => { unhandledCount += 1; };
    process.on('unhandledRejection', onUnhandled);
    try {
      const abort1 = new AbortController();
      const abort2 = new AbortController();
      let resolveLate1;
      let rejectLate2;
      let lateClosedCount = 0;
      const neverConnect1 = new Promise((resolve) => { resolveLate1 = resolve; });
      const neverConnect2 = new Promise((_resolve, reject) => { rejectLate2 = reject; });

      const c1 = gate.runBounded(() => neverConnect1, {
        signal: abort1.signal,
        timeoutMs: 60_000,
        onLateResolve: (conn) => conn?.close?.()
      });
      const c2 = gate.runBounded(() => neverConnect2, {
        signal: abort2.signal,
        timeoutMs: 60_000,
        onLateResolve: (conn) => conn?.close?.()
      });

      let thirdEntered = false;
      const c3 = gate.runBounded(async () => {
        thirdEntered = true;
        return { id: 'third-conn', close: () => {} };
      }, { timeoutMs: 5_000 });

      await waitUntil('both hung connects hold slots and 3rd queues', () => {
        const st = gate.stats();
        return st.active === 2 && st.queued === 1;
      });
      assert.equal(thirdEntered, false, '前 2 个未 settle 时第 3 个必须排队');

      // 取消前两个永不 settle 的连接 → 槽位立刻释放，第 3 个立即放行
      abort1.abort(new Error('user stopped #1'));
      abort2.abort(new Error('session closed #2'));
      await assert.rejects(() => c1, /user stopped #1/);
      await assert.rejects(() => c2, /session closed #2/);

      const thirdConn = await c3;
      assert.equal(thirdEntered, true, '2 个永不 settle 的 connect 被取消后第 3 个排队任务立即放行');
      assert.equal(thirdConn.id, 'third-conn');
      assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 });

      // 迟到 resolve 的连接必须自动调用 close() 回收；迟到 reject 不得触发 unhandledRejection
      resolveLate1({
        close() {
          lateClosedCount += 1;
        }
      });
      rejectLate2(new Error('late connect failure'));
      await sleep(20);
      assert.equal(lateClosedCount, 1, '取消后迟到 resolve 的连接必须被回收关闭');
      assert.equal(unhandledCount, 0, '迟到 reject 不得泄漏 unhandledRejection');

      // 1f. P1-9 超时回归：2 个永不 settle 的 connect 命中超时上限后释放槽位，第 3 个排队任务立即放行
      let resolveTimedOut;
      let timedOutClosed = 0;
      const t1 = gate.runBounded(
        () => new Promise((resolve) => { resolveTimedOut = resolve; }),
        {
          timeoutMs: 35,
          onLateResolve: async (conn) => { await conn?.close?.(); }
        }
      );
      const t2 = gate.runBounded(
        () => new Promise(() => {}),
        { timeoutMs: 35 }
      );
      const t3 = gate.runBounded(async () => 'passed-after-timeout', { timeoutMs: 2_000 });
      await assert.rejects(() => t1, /timed out after 35ms/);
      await assert.rejects(() => t2, /timed out after 35ms/);
      assert.equal(await t3, 'passed-after-timeout', '超时释放槽位后第 3 个任务立即放行');
      assert.deepEqual(gate.stats(), { active: 0, queued: 0, maxConcurrent: 2 });

      resolveTimedOut({
        async close() {
          timedOutClosed += 1;
        }
      });
      await sleep(20);
      assert.equal(timedOutClosed, 1, '超时后迟到 resolve 的连接必须被后台回收');

      // 1g. raceBoundedConnect 在 signal 已预先 aborted 时立即 reject 且仍回收迟到 resolve
      const alreadyAborted = new AbortController();
      alreadyAborted.abort(new Error('pre-aborted'));
      let preAbortLateResolve;
      let preAbortClosed = 0;
      await assert.rejects(
        () => raceBoundedConnect(new Promise((resolve) => { preAbortLateResolve = resolve; }), {
          signal: alreadyAborted.signal,
          timeoutMs: 5_000,
          onLateResolve: (conn) => { conn.close(); }
        }),
        /pre-aborted/
      );
      preAbortLateResolve({ close: () => { preAbortClosed += 1; } });
      await sleep(10);
      assert.equal(preAbortClosed, 1);
      assert.equal(unhandledCount, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }

  // ── 2. backpressure.ts 状态机 ────────────────────────────────────────────
  {
    bp.resetBackpressureForTest();
    assert.equal(bp.getPressureLevel(), 'normal');
    assert.equal(bp.isBackpressured(), false);
    assert.equal(bp.isRendererUnresponsive(), false);

    const seen = [];
    const unsubGood = bp.subscribePressure((level) => seen.push(level));
    const unsubBad = bp.subscribePressure(() => {
      throw new Error('listener boom');
    });

    // normal -> elevated
    bp.setMainLoopPressured(true);
    assert.equal(bp.getPressureLevel(), 'elevated');
    assert.equal(bp.isBackpressured(), true);
    assert.equal(bp.isRendererUnresponsive(), false);
    // 幂等置同值不重复通知
    bp.setMainLoopPressured(true);
    assert.deepEqual(seen, ['elevated']);

    // elevated -> critical（renderer unresponsive 优先级更高）
    bp.setRendererUnresponsive(true);
    assert.equal(bp.getPressureLevel(), 'critical');
    assert.equal(bp.isRendererUnresponsive(), true);
    assert.deepEqual(seen, ['elevated', 'critical']);

    // critical 期间 mainLoop 恢复，仍保持 critical 且不误通知
    bp.setMainLoopPressured(false);
    assert.equal(bp.getPressureLevel(), 'critical');
    assert.deepEqual(seen, ['elevated', 'critical']);

    // renderer 恢复 -> 直接回 normal
    bp.setRendererUnresponsive(false);
    assert.equal(bp.getPressureLevel(), 'normal');
    assert.equal(bp.isBackpressured(), false);
    assert.deepEqual(seen, ['elevated', 'critical', 'normal']);

    // critical -> elevated（当 mainLoop 仍高压而 renderer 恢复）
    bp.setMainLoopPressured(true);
    bp.setRendererUnresponsive(true);
    bp.setRendererUnresponsive(false);
    assert.equal(bp.getPressureLevel(), 'elevated');
    assert.deepEqual(seen, ['elevated', 'critical', 'normal', 'elevated', 'critical', 'elevated']);

    // 退订后不再接收
    unsubGood();
    unsubBad();
    bp.setMainLoopPressured(false);
    assert.equal(bp.getPressureLevel(), 'normal');
    assert.equal(seen.length, 6, '退订后不再收到新通知');

    // P1-12: 独立第 3 源 resource 与 renderer/eventLoop 互不覆盖清零，综合取 max
    bp.resetBackpressureForTest();
    assert.equal(bp.getResourcePressure(), 'normal');
    bp.setResourcePressure('elevated');
    assert.equal(bp.getPressureLevel(), 'elevated');
    assert.equal(bp.isBackpressured(), true);
    assert.equal(bp.isRendererUnresponsive(), false);
    // eventLoop 清零不覆盖 resource
    bp.setMainLoopPressured(true);
    bp.setMainLoopPressured(false);
    assert.equal(bp.getPressureLevel(), 'elevated');
    // resource 升 critical，renderer 清零不覆盖 resource
    bp.setResourcePressure('critical');
    assert.equal(bp.getPressureLevel(), 'critical');
    bp.setRendererUnresponsive(true);
    bp.setRendererUnresponsive(false);
    assert.equal(bp.getPressureLevel(), 'critical');
    // resource 恢复 normal 时，若 eventLoop 仍 elevated 则保留 elevated
    bp.setMainLoopPressured(true);
    bp.setResourcePressure('normal');
    assert.equal(bp.getPressureLevel(), 'elevated');
    bp.setMainLoopPressured(false);
    assert.equal(bp.getPressureLevel(), 'normal');

    bp.resetBackpressureForTest();
  }

  // ── 3. eventLoopWatchdog ─────────────────────────────────────────────────
  {
    const {
      startEventLoopWatchdog,
      recordHangEvent,
      flushHangLogWrites,
      hangLogPath
    } = watchdogMod;

    // 3a. 可控模拟采样：触发 elevated、中间非健康窗口清零连胜、连续 3 个健康窗口恢复 normal、超 500ms 写 hang.log
    bp.resetBackpressureForTest();
    const ud1 = path.join(tmp, 'wd-sim');
    const script = [
      { maxMs: 25, p99Ms: 20 },   // 0: normal
      { maxMs: 300, p99Ms: 280 }, // 1: >= 250 -> elevated（不写日志 < 500）
      { maxMs: 40, p99Ms: 30 },   // 2: healthy 1/3 -> 仍 elevated
      { maxMs: 50, p99Ms: 40 },   // 3: healthy 2/3 -> 仍 elevated
      { maxMs: 120, p99Ms: 110 }, // 4: >= 100 清零连胜 -> 仍 elevated
      { maxMs: 35, p99Ms: 25 },   // 5: healthy 1/3 -> 仍 elevated
      { maxMs: 30, p99Ms: 20 },   // 6: healthy 2/3 -> 仍 elevated
      { maxMs: 20, p99Ms: 15 },   // 7: healthy 3/3 -> 恢复 normal
      { maxMs: 640, p99Ms: 590 }  // 8: >= 500 -> elevated + 写 hang.log
    ];
    let cursor = 0;
    let monitorStopped = false;
    const observed = [];

    const wd = startEventLoopWatchdog(ud1, {
      intervalMs: 15,
      warnMs: 250,
      recoverMs: 100,
      healthyWindowsToRecover: 3,
      logMs: 500,
      describeContext: () => ({ activeWorkers: 3, busySessions: ['s1', 's2'] }),
      onSample: (info) => observed.push({ ...info, level: bp.getPressureLevel() }),
      createMonitor: () => ({
        sample() {
          const item = script[cursor] ?? { maxMs: 10, p99Ms: 10 };
          cursor += 1;
          return item;
        },
        stop() {
          monitorStopped = true;
        }
      })
    });

    await waitUntil('all 9 simulated samples processed', () => observed.length >= script.length);
    // 校验每一步状态机
    assert.equal(observed[0].level, 'normal');
    assert.equal(observed[1].level, 'elevated');
    assert.equal(observed[1].logged, false);
    assert.equal(observed[2].level, 'elevated');
    assert.equal(observed[3].level, 'elevated');
    assert.equal(observed[4].level, 'elevated', '120ms 清零健康计数');
    assert.equal(observed[5].level, 'elevated');
    assert.equal(observed[6].level, 'elevated');
    assert.equal(observed[7].level, 'normal', '连续 3 个 <100ms 窗口后恢复 normal');
    assert.equal(observed[8].level, 'elevated', '640ms 再次触发 elevated');
    assert.equal(observed[8].logged, true, '640ms 触发黑匣子落盘');

    // stop() 清理：关闭监控器、停止定时器、复位 mainLoopPressured
    const countBeforeStop = observed.length;
    wd.stop();
    wd.stop(); // 幂等
    assert.equal(monitorStopped, true, 'stop() 调用了 monitor.stop()');
    assert.equal(bp.getPressureLevel(), 'normal', 'stop() 复位 mainLoopPressured 为 normal');
    await sleep(60);
    assert.equal(observed.length, countBeforeStop, 'stop() 后不再触发新采样');

    await flushHangLogWrites();
    const logFile = hangLogPath(ud1);
    assert.equal(fs.existsSync(logFile), true, 'hang.log 已生成');
    const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 1, '只有 >= 500ms 的采样落盘');
    assert.equal(lines[0].kind, 'event-loop-stall');
    assert.equal(lines[0].pressure, 'elevated');
    assert.deepEqual(lines[0].eventLoop, { maxMs: 640, p99Ms: 590 });
    assert.equal(typeof lines[0].ts, 'string');
    assert.equal(typeof lines[0].rssMB, 'number');
    assert.equal(typeof lines[0].heapUsedMB, 'number');
    assert.equal(typeof lines[0].externalMB, 'number');
    assert.deepEqual(lines[0].context, { activeWorkers: 3, busySessions: ['s1', 's2'] });

    // 3b. hang.log 轮转 (.old) 与 recordHangEvent 写入失败静默
    const udRotate = path.join(tmp, 'wd-rotate');
    await recordHangEvent(udRotate, 'renderer-unresponsive', { url: 'app://main', pad: 'a'.repeat(160) }, { maxBytes: 120 });
    await recordHangEvent(udRotate, 'renderer-responsive', { durationMs: 420 }, { maxBytes: 120 });
    await flushHangLogWrites();

    const rotFile = hangLogPath(udRotate);
    const oldFile = `${rotFile}.old`;
    assert.equal(fs.existsSync(oldFile), true, '超阈值时应轮转生成 hang.log.old');
    const oldEntry = JSON.parse(fs.readFileSync(oldFile, 'utf8').trim());
    const newEntry = JSON.parse(fs.readFileSync(rotFile, 'utf8').trim());
    assert.equal(oldEntry.kind, 'renderer-unresponsive');
    assert.equal(newEntry.kind, 'renderer-responsive');
    assert.equal(newEntry.durationMs, 420);

    // 不可写路径（userData 指向普通文件）：必须静默不抛错
    const blockedPath = path.join(tmp, 'blocked-file');
    fs.writeFileSync(blockedPath, 'not a dir', 'utf8');
    await assert.doesNotReject(() => recordHangEvent(blockedPath, 'renderer-unresponsive', { note: 'must not throw' }));

    // 3c. monitorEventLoopDelay 不可用时降级为定时器漂移检测
    const udDrift = path.join(tmp, 'wd-drift');
    let driftTicks = 0;
    const driftWd = startEventLoopWatchdog(udDrift, {
      intervalMs: 15,
      createMonitor: () => null,
      onSample: () => {
        driftTicks += 1;
      }
    });
    await waitUntil('drift fallback ticks', () => driftTicks >= 2);
    driftWd.stop();

    // 3d. 真实 perf_hooks.monitorEventLoopDelay 冒烟
    const udReal = path.join(tmp, 'wd-real');
    let realTicks = 0;
    const realWd = startEventLoopWatchdog(udReal, {
      intervalMs: 30,
      resolutionMs: 20,
      onSample: () => {
        realTicks += 1;
      }
    });
    await waitUntil('real monitorEventLoopDelay ticks', () => realTicks >= 2);
    realWd.stop();
    bp.resetBackpressureForTest();
  }

  // ── 4. 静态接线核查（index.ts & connection.ts） ──────────────────────────
  {
    const indexSrc = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
    assert.match(indexSrc, /startEventLoopWatchdog\(/, 'index.ts 已启动事件循环看门狗');
    assert.match(indexSrc, /eventLoopWatchdogRef\?\.stop\(\)/, 'index.ts 在退出清理时停止看门狗');
    assert.match(indexSrc, /win\.on\(\s*['"]unresponsive['"]/, 'index.ts 已监听主窗口 unresponsive');
    assert.match(indexSrc, /win\.on\(\s*['"]responsive['"]/, 'index.ts 已监听主窗口 responsive');
    assert.match(indexSrc, /setRendererUnresponsive\(\s*true\s*\)/, 'unresponsive 时置位 critical 反压');
    assert.match(indexSrc, /setRendererUnresponsive\(\s*false\s*\)/, 'responsive/closed/render-process-gone 时复位反压');
    assert.match(indexSrc, /recordHangEvent\(/, 'index.ts 记录无响应/恢复黑匣子日志');
    assert.match(indexSrc, /resetUnresponsiveState\(\s*['"]render-process-gone['"]\s*\)/, 'render-process-gone 时复位无响应状态与定时器');
    assert.match(indexSrc, /resetUnresponsiveState\(\s*['"]closed['"]\s*\)/, 'closed 时复位无响应状态与定时器');

    const connSrc = fs.readFileSync(path.join(root, 'src/main/agentSession/host/connection.ts'), 'utf8');
    assert.match(connSrc, /workerLaunchGate\.acquire\(/, 'connection.ts 已接入 workerLaunchGate');
    assert.match(connSrc, /finally\s*\{\s*releaseLaunchSlot\(\);/, 'driver.connect 结束/异常后立刻释放闸门槽位');
    assert.match(connSrc, /raceBoundedConnect\(/, 'connection.ts 必须对 driver.connect 施加取消与超时竞态');
    assert.match(connSrc, /resolveWorkerConnectTimeoutMs\(/, 'connection.ts 必须使用有界连接超时');
    assert.match(connSrc, /onLateResolve:/, 'connection.ts 必须回收取消/超时后迟到 resolve 的连接');
    assert.match(connSrc, /entry\.workerSwitch !== launchWorkerSwitch/, 'connection.ts 必须监听 workerSwitch epoch 变更');
    assert.match(connSrc, /clearInterval\(cancelPoll\)/, 'connection.ts 必须在连接全程结束后才清理取消轮询');
  }

  console.log('runtime-watchdog-and-gate: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
