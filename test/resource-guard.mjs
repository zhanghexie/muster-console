/**
 * 进程级资源看护器回归测试：
 * 1. 主进程 RSS 超阈值触发 main-memory 告警并受冷却期限频；
 * 2. 子进程工作集超阈值触发 process-memory 告警；
 * 3. 瞬时 CPU 尖峰不误报，仅连续 N 次超阈值才触发 process-cpu，且退出 PID 自动清理；
 * 4. P1-12：RSS 超限驱动 backpressure 独立 `'resource'` 源 elevated/critical、滞回恢复 normal、三源互不覆盖清零；
 * 5. P1-12：已退出 PID 的 `lastAlertAt` 冷却键自动淘汰，防止长期运行内存泄漏；
 * 6. stop() 停止后不再采样或回调，并复位 `'resource'` 反压源。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-guard-'));
try {
  const compile = createSharedCompiler(process.cwd(), tmp);
  const bp = await import(pathToFileURL(compile('main/stability/backpressure.ts')).href);
  const { startResourceGuard } = await import(pathToFileURL(compile('main/stability/resourceGuard.ts')).href);

  bp.resetBackpressureForTest();

  let clock = 10_000;
  let mainRss = 400;
  let metrics = [];
  const emitted = [];
  const pressureTransitions = [];

  const guard = startResourceGuard({
    intervalMs: 60_000,
    mainRssWarnMb: 1000,
    processMemoryWarnMb: 1500,
    processCpuWarnPercent: 90,
    cpuStreakCount: 3,
    cooldownMs: 60_000,
    criticalMultiplier: 1.5,
    hysteresisRatio: 0.8,
    healthySamplesToRecover: 2,
    readMainRssMb: () => mainRss,
    readProcessMetrics: () => metrics,
    onAlert: (a) => emitted.push(a),
    onPressureChange: (lvl) => pressureTransitions.push(lvl),
    now: () => clock
  });

  // 正常态零告警 & 零反压
  assert.deepEqual(guard.sampleOnce(), []);
  assert.equal(bp.getResourcePressure(), 'normal');
  assert.equal(bp.getPressureLevel(), 'normal');

  // 主进程内存超限 (>= 1000) -> 触发告警 & 反压 elevated；冷却期内不重复刷屏
  mainRss = 1200;
  const a1 = guard.sampleOnce();
  assert.equal(a1.length, 1);
  assert.equal(a1[0].kind, 'main-memory');
  assert.equal(bp.getResourcePressure(), 'elevated');
  assert.equal(bp.getPressureLevel(), 'elevated');
  clock += 10_000;
  assert.equal(guard.sampleOnce().length, 0, '冷却期内不重复刷屏');

  // 严重超限 (>= 1.5× 阈值 = 1500) -> 即使仍在告警冷却期内，反压也必须立刻升至 critical
  mainRss = 1550;
  assert.equal(guard.sampleOnce().length, 0, '仍在冷却期内不刷告警');
  assert.equal(bp.getResourcePressure(), 'critical', 'RSS 达 1.5× 阈值应上报 critical 反压');
  assert.equal(bp.getPressureLevel(), 'critical');

  // 冷却过期后再次上报 main-memory
  clock += 60_000;
  assert.equal(guard.sampleOnce().length, 1, '冷却过期后再次上报');

  // 滞回区间（900 ∈ [800, 1000)）不误恢复 normal
  mainRss = 900;
  guard.sampleOnce();
  guard.sampleOnce();
  assert.equal(bp.getResourcePressure(), 'critical', '未低于 80% 滞回阈值不得恢复 normal');

  // 连续 2 次回落低于 80% 阈值 (< 800) 后恢复 normal
  mainRss = 700;
  guard.sampleOnce(); // 1/2
  assert.equal(bp.getResourcePressure(), 'critical', '单次回落尚未达到连续恢复次数');
  guard.sampleOnce(); // 2/2
  assert.equal(bp.getResourcePressure(), 'normal', '连续回落低于滞回阈值后应恢复 normal');
  assert.equal(bp.getPressureLevel(), 'normal');

  // 三源独立互不覆盖清零：eventLoop 活跃时 resource 恢复不得清零综合反压
  bp.setMainLoopPressured(true);
  mainRss = 1600;
  guard.sampleOnce();
  assert.equal(bp.getPressureLevel(), 'critical');
  bp.setMainLoopPressured(false);
  assert.equal(bp.getPressureLevel(), 'critical', 'eventLoop 恢复不得覆盖 resource 的 critical');
  bp.setMainLoopPressured(true);
  mainRss = 400;
  guard.sampleOnce();
  guard.sampleOnce();
  assert.equal(bp.getResourcePressure(), 'normal');
  assert.equal(bp.getPressureLevel(), 'elevated', 'resource 恢复 normal 不得清零 eventLoop 的 elevated');
  bp.setMainLoopPressured(false);
  assert.equal(bp.getPressureLevel(), 'normal');

  // CPU 瞬时尖峰（2 次）不误报，回落后清零；连续 3 次超阈值才告警并触发 elevated
  metrics = [{ pid: 4242, type: 'Tab', name: 'widget', memoryMb: 200, cpuPercent: 99 }];
  assert.equal(guard.sampleOnce().length, 0);
  assert.equal(guard.sampleOnce().length, 0);
  assert.equal(bp.getResourcePressure(), 'normal');
  metrics = [{ pid: 4242, type: 'Tab', name: 'widget', memoryMb: 200, cpuPercent: 10 }];
  assert.equal(guard.sampleOnce().length, 0);

  metrics = [{ pid: 4242, type: 'Tab', name: 'widget', memoryMb: 1800, cpuPercent: 98 }];
  const mAlert = guard.sampleOnce();
  assert.equal(mAlert.length, 1);
  assert.equal(mAlert[0].kind, 'process-memory');
  assert.equal(bp.getResourcePressure(), 'elevated');
  assert.equal(guard.sampleOnce().length, 0); // streak = 2
  const cpuAlert = guard.sampleOnce(); // streak = 3
  assert.equal(cpuAlert.length, 1);
  assert.equal(cpuAlert[0].kind, 'process-cpu');
  assert.equal(cpuAlert[0].consecutiveSamples, 3);

  // P1-12: 死 PID 从 lastAlertAt 淘汰，防止长期运行 Map 泄漏
  // 当前 lastAlertAt 包含 main-memory、mem:4242、cpu:4242 共 3 个键
  assert.equal(guard.lastSnapshot().trackedAlertKeys, 3);
  // 再新增一个短命进程 9901 触发内存告警 -> 共 4 个键
  metrics = [
    { pid: 4242, type: 'Tab', name: 'widget', memoryMb: 1800, cpuPercent: 98 },
    { pid: 9901, type: 'Utility', name: 'ephemeral', memoryMb: 2000, cpuPercent: 10 }
  ];
  assert.equal(guard.sampleOnce().length, 1);
  assert.equal(guard.lastSnapshot().trackedAlertKeys, 4);

  // 进程 4242 与 9901 退出后，采样必须把 mem:4242、cpu:4242、mem:9901 全部淘汰，只保留 main-memory
  metrics = [];
  guard.sampleOnce();
  assert.equal(guard.lastSnapshot().trackedAlertKeys, 1, '已退出 PID 必须从 lastAlertAt 淘汰');

  // 若在冷却窗口内 PID 9901 被 OS 复用，因旧记录已被淘汰，必须立即正常告警（不会误受旧 PID 冷却屏蔽）
  clock += 5_000;
  metrics = [{ pid: 9901, type: 'Utility', name: 'reused-pid', memoryMb: 1900, cpuPercent: 5 }];
  const reusedAlert = guard.sampleOnce();
  assert.equal(reusedAlert.length, 1);
  assert.equal(reusedAlert[0].kind, 'process-memory');
  assert.equal(reusedAlert[0].pid, 9901);

  // stop 后不再触发，且复位 resource 反压源为 normal
  assert.equal(bp.getResourcePressure(), 'elevated');
  guard.stop();
  assert.equal(bp.getResourcePressure(), 'normal', 'stop() 必须复位 resource 反压为 normal');
  assert.equal(bp.getPressureLevel(), 'normal');
  clock += 120_000;
  mainRss = 2000;
  assert.deepEqual(guard.sampleOnce(), []);
  assert.equal(guard.lastSnapshot().alertsEmitted, emitted.length);
  assert.ok(pressureTransitions.includes('elevated') && pressureTransitions.includes('critical'));

  bp.resetBackpressureForTest();
  console.log('resource-guard: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
