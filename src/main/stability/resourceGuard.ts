/**
 * 进程级资源看护器（跨平台零外部依赖）：
 * 定期低成本巡检主进程内存、Electron 各子进程（Renderer / Utility / GPU）及受管进程指标：
 * - 主进程 RSS 持续高于软阈值（默认 1536 MiB）或子进程工作集高于 2048 MiB 时，
 *   按冷却窗口写入黑匣子诊断、触发告警回调，并向 backpressure 总线上报独立 `'resource'` 压力源
 *   （普通超限 -> `elevated`，严重超限如 ≥1.5× 阈值 -> `critical`，全部指标连续回落低于滞回阈值后恢复 `normal`）；
 * - 某个子进程连续 N 次采样 CPU 占满（默认 ≥95% 连续 3 个采样周期），触发 runaway-cpu 告警并上报 `elevated`；
 * - 每次采样修剪已退出 PID 的 `cpuStreaks` 与 `lastAlertAt` 记录，防止长期运行内存缓慢泄漏；
 * - 绝不静默强杀用户会话或丢弃未保存数据；仅记录证据、通知宿主/用户并配合反压机制降载。
 */
import { setResourcePressure, type PressureLevel } from './backpressure';

export interface ProcessMetricSample {
  pid: number;
  type: string;
  name?: string;
  /** Working set / RSS in MiB */
  memoryMb: number;
  /** 0..100+ CPU percentage over the sampling interval */
  cpuPercent: number;
}

export type ResourceAlertKind = 'main-memory' | 'process-memory' | 'process-cpu';

export interface ResourceAlert {
  kind: ResourceAlertKind;
  pid: number;
  processType: string;
  processName?: string;
  value: number;
  threshold: number;
  consecutiveSamples: number;
  timestamp: number;
}

export interface ResourceGuardOptions {
  /** 巡检间隔（默认 15_000 ms） */
  intervalMs?: number;
  /** 主进程 RSS 告警阈值（默认 1536 MiB） */
  mainRssWarnMb?: number;
  /** 子进程工作集告警阈值（默认 2048 MiB） */
  processMemoryWarnMb?: number;
  /** 单进程 CPU 持续占满阈值（默认 95%） */
  processCpuWarnPercent?: number;
  /** 连续多少次超过 CPU 阈值才触发告警（默认 3 次，防瞬时编译/构建误报） */
  cpuStreakCount?: number;
  /** 同类目标的告警冷却时间（默认 5 分钟，防日志刷屏） */
  cooldownMs?: number;
  /** 严重超限倍数（默认 1.5：如主进程 RSS 或子进程内存达到 1.5× 告警阈值时上报 critical） */
  criticalMultiplier?: number;
  /** 恢复滞回比例（默认 0.8：全部指标低于 80% 阈值才计入健康回落，避免边界抖动） */
  hysteresisRatio?: number;
  /** 连续多少个健康回落采样后恢复 normal（默认 2 次） */
  healthySamplesToRecover?: number;
  /** 主进程内存采集器（默认 process.memoryUsage().rss / MiB） */
  readMainRssMb?: () => number;
  /** 子进程指标采集器（宿主接入 Electron app.getAppMetrics()） */
  readProcessMetrics?: () => readonly ProcessMetricSample[];
  /** 告警回调（写 hang.log / 上报宿主诊断） */
  onAlert?: (alert: ResourceAlert) => void;
  /** 资源压力档位变化回调（测试/诊断观测用） */
  onPressureChange?: (level: PressureLevel) => void;
  /** 时钟注入（测试用） */
  now?: () => number;
}

export interface ResourceGuardHandle {
  /** 主动执行一次巡检（便于测试与诊断面板按需触发） */
  sampleOnce(): ResourceAlert[];
  /** 返回最近一次快照摘要 */
  lastSnapshot(): {
    sampledAt: number;
    mainRssMb: number;
    processCount: number;
    alertsEmitted: number;
    pressure: PressureLevel;
    trackedAlertKeys: number;
  };
  stop(): void;
}

function parsePositiveMb(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 64 ? Math.floor(n) : fallback;
}

export function startResourceGuard(options: ResourceGuardOptions = {}): ResourceGuardHandle {
  const intervalMs = Math.max(1000, options.intervalMs ?? 15_000);
  const mainRssWarnMb = options.mainRssWarnMb ?? parsePositiveMb(process.env.MUSTER_MAIN_RSS_WARN_MB, 1536);
  const processMemoryWarnMb = options.processMemoryWarnMb ?? parsePositiveMb(process.env.MUSTER_PROCESS_MEM_WARN_MB, 2048);
  const processCpuWarnPercent = options.processCpuWarnPercent ?? 95;
  const cpuStreakThreshold = Math.max(1, options.cpuStreakCount ?? 3);
  const cooldownMs = Math.max(0, options.cooldownMs ?? 5 * 60 * 1000);
  const criticalMultiplier = Math.max(1, options.criticalMultiplier ?? 1.5);
  const hysteresisRatio = Math.min(0.99, Math.max(0.1, options.hysteresisRatio ?? 0.8));
  const healthySamplesToRecover = Math.max(1, options.healthySamplesToRecover ?? 2);
  const readMainRssMb = options.readMainRssMb ?? (() => Math.round(process.memoryUsage().rss / (1024 * 1024)));
  const readProcessMetrics = options.readProcessMetrics ?? (() => []);
  const nowFn = options.now ?? (() => Date.now());

  const mainRssCriticalMb = mainRssWarnMb * criticalMultiplier;
  const processMemoryCriticalMb = processMemoryWarnMb * criticalMultiplier;
  const mainRssRecoverMb = mainRssWarnMb * hysteresisRatio;
  const processMemoryRecoverMb = processMemoryWarnMb * hysteresisRatio;
  const processCpuRecoverPercent = processCpuWarnPercent * hysteresisRatio;
  const mainRssCriticalRecoverMb = mainRssCriticalMb * hysteresisRatio;
  const processMemoryCriticalRecoverMb = processMemoryCriticalMb * hysteresisRatio;

  const cpuStreaks = new Map<number, number>();
  const lastAlertAt = new Map<string, number>();
  let sampledAt = 0;
  let mainRssMb = 0;
  let processCount = 0;
  let alertsEmitted = 0;
  let currentPressure: PressureLevel = 'normal';
  let healthyStreak = 0;
  let criticalCooldownStreak = 0;
  let stopped = false;

  const applyPressure = (next: PressureLevel): void => {
    if (next === currentPressure) return;
    currentPressure = next;
    setResourcePressure(next);
    try {
      options.onPressureChange?.(next);
    } catch {
      /* 压力回调异常不得中断看护器 */
    }
  };

  const shouldEmit = (key: string, ts: number): boolean => {
    const prev = lastAlertAt.get(key);
    if (prev !== undefined && ts - prev < cooldownMs) return false;
    lastAlertAt.set(key, ts);
    return true;
  };

  const sampleOnce = (): ResourceAlert[] => {
    if (stopped) return [];
    const ts = nowFn();
    sampledAt = ts;
    const alerts: ResourceAlert[] = [];
    let observedCritical = false;
    let observedElevated = false;
    let allBelowHysteresis = true;
    let allBelowCriticalHysteresis = true;

    try {
      mainRssMb = Math.max(0, Math.round(readMainRssMb()));
      if (mainRssMb >= mainRssCriticalMb) {
        observedCritical = true;
      } else if (mainRssMb >= mainRssWarnMb) {
        observedElevated = true;
      }
      if (mainRssMb >= mainRssRecoverMb) {
        allBelowHysteresis = false;
      }
      if (mainRssMb >= mainRssCriticalRecoverMb) {
        allBelowCriticalHysteresis = false;
      }
      if (mainRssMb >= mainRssWarnMb && shouldEmit('main-memory', ts)) {
        alerts.push({
          kind: 'main-memory',
          pid: process.pid,
          processType: 'Browser',
          value: mainRssMb,
          threshold: mainRssWarnMb,
          consecutiveSamples: 1,
          timestamp: ts
        });
      }
    } catch {
      /* 指标采样异常不影响业务 */
    }

    let metrics: readonly ProcessMetricSample[] = [];
    let metricsReadOk = false;
    try {
      metrics = readProcessMetrics() ?? [];
      metricsReadOk = true;
    } catch {
      metrics = [];
    }
    processCount = metrics.length;
    const seenPids = new Set<number>();

    for (const item of metrics) {
      if (!Number.isSafeInteger(item.pid) || item.pid <= 0) continue;
      seenPids.add(item.pid);

      if (item.memoryMb >= processMemoryCriticalMb) {
        observedCritical = true;
      } else if (item.memoryMb >= processMemoryWarnMb) {
        observedElevated = true;
      }
      if (item.memoryMb >= processMemoryRecoverMb) {
        allBelowHysteresis = false;
      }
      if (item.memoryMb >= processMemoryCriticalRecoverMb) {
        allBelowCriticalHysteresis = false;
      }

      if (item.memoryMb >= processMemoryWarnMb && shouldEmit(`mem:${item.pid}`, ts)) {
        alerts.push({
          kind: 'process-memory',
          pid: item.pid,
          processType: item.type,
          processName: item.name,
          value: Math.round(item.memoryMb),
          threshold: processMemoryWarnMb,
          consecutiveSamples: 1,
          timestamp: ts
        });
      }

      if (item.cpuPercent >= processCpuRecoverPercent) {
        allBelowHysteresis = false;
      }

      if (item.cpuPercent >= processCpuWarnPercent) {
        const streak = (cpuStreaks.get(item.pid) ?? 0) + 1;
        cpuStreaks.set(item.pid, streak);
        if (streak >= cpuStreakThreshold) {
          observedElevated = true;
          if (shouldEmit(`cpu:${item.pid}`, ts)) {
            alerts.push({
              kind: 'process-cpu',
              pid: item.pid,
              processType: item.type,
              processName: item.name,
              value: Math.round(item.cpuPercent),
              threshold: processCpuWarnPercent,
              consecutiveSamples: streak,
              timestamp: ts
            });
          }
        }
      } else {
        cpuStreaks.delete(item.pid);
      }
    }

    // 清理已退出 PID 的状态与冷却键，防止 Map 随长会话无限增长
    if (metricsReadOk) {
      for (const pid of [...cpuStreaks.keys()]) {
        if (!seenPids.has(pid)) cpuStreaks.delete(pid);
      }
      for (const key of [...lastAlertAt.keys()]) {
        if (key.startsWith('mem:') || key.startsWith('cpu:')) {
          const pid = Number(key.slice(4));
          if (!seenPids.has(pid)) lastAlertAt.delete(key);
        }
      }
    }

    // 更新独立 resource 反压源（滞回防抖：先更新压力总线，再触发 onAlert 以便诊断上下文读到最新压力档）
    if (observedCritical) {
      healthyStreak = 0;
      criticalCooldownStreak = 0;
      applyPressure('critical');
    } else if (observedElevated) {
      healthyStreak = 0;
      if (currentPressure === 'normal') {
        criticalCooldownStreak = 0;
        applyPressure('elevated');
      } else if (currentPressure === 'critical') {
        if (allBelowCriticalHysteresis) {
          criticalCooldownStreak += 1;
          if (criticalCooldownStreak >= healthySamplesToRecover) {
            criticalCooldownStreak = 0;
            applyPressure('elevated');
          }
        } else {
          criticalCooldownStreak = 0;
        }
      }
    } else if (currentPressure !== 'normal') {
      criticalCooldownStreak = 0;
      if (allBelowHysteresis) {
        healthyStreak += 1;
        if (healthyStreak >= healthySamplesToRecover) {
          healthyStreak = 0;
          applyPressure('normal');
        }
      } else {
        healthyStreak = 0;
      }
    }

    for (const alert of alerts) {
      alertsEmitted += 1;
      try {
        options.onAlert?.(alert);
      } catch {
        /* 回调异常不得中断看护器 */
      }
    }
    return alerts;
  };

  const timer = setInterval(sampleOnce, intervalMs);
  timer.unref?.();

  return {
    sampleOnce,
    lastSnapshot: () => ({
      sampledAt,
      mainRssMb,
      processCount,
      alertsEmitted,
      pressure: currentPressure,
      trackedAlertKeys: lastAlertAt.size
    }),
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      cpuStreaks.clear();
      lastAlertAt.clear();
      healthyStreak = 0;
      criticalCooldownStreak = 0;
      applyPressure('normal');
    }
  };
}
