/**
 * 主进程事件循环看门狗与卡顿黑匣子（logs/hang.log）：
 * - 优先使用 Node 内置 perf_hooks.monitorEventLoopDelay({ resolution: 20 })，
 *   不支持或初始化异常时自动降级为定时器漂移检测；
 * - 每 1000ms 采样一次（unref，不阻进程退出）：
 *   * maxMs >= warnMs（默认 250ms）→ setMainLoopPressured(true)（elevated 反压）；
 *   * 连续 3 个健康窗口（maxMs < 100ms）→ setMainLoopPressured(false) 恢复；
 *   * maxMs >= logMs（默认 500ms）→ 异步追加结构化黑匣子记录到 logs/hang.log（1MB 轮转 .old）；
 * - 提供 recordHangEvent(userDataDir, kind, detail) 供窗口 unresponsive/responsive 复用。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as perfHooks from 'node:perf_hooks';
import { getPressureLevel, setMainLoopPressured } from './backpressure';

export const HANG_LOG_NAME = 'hang.log';
export const HANG_LOG_MAX_BYTES = 1024 * 1024;

export const DEFAULT_WATCHDOG_INTERVAL_MS = 1000;
export const DEFAULT_WATCHDOG_RESOLUTION_MS = 20;
export const DEFAULT_WATCHDOG_WARN_MS = 250;
export const DEFAULT_WATCHDOG_RECOVER_MS = 100;
export const DEFAULT_WATCHDOG_HEALTHY_WINDOWS = 3;
export const DEFAULT_WATCHDOG_LOG_MS = 500;

export interface EventLoopSample {
  maxMs: number;
  p99Ms: number;
}

export interface EventLoopMonitorLike {
  sample(): EventLoopSample;
  stop(): void;
}

export interface MainMemorySnapshot {
  rssMB: number;
  heapUsedMB: number;
  externalMB: number;
}

export interface EventLoopWatchdogOptions {
  /** 采样间隔（ms，默认 1000） */
  intervalMs?: number;
  /** monitorEventLoopDelay 分辨率（ms，默认 20） */
  resolutionMs?: number;
  /** 触发反压的 maxMs 阈值（默认 250） */
  warnMs?: number;
  /** 判定健康窗口的 maxMs 上限（默认 100，严格小于） */
  recoverMs?: number;
  /** 恢复 normal 所需的连续健康窗口数（默认 3） */
  healthyWindowsToRecover?: number;
  /** 触发写 hang.log 的 maxMs 阈值（默认 500） */
  logMs?: number;
  /** hang.log 单文件轮转上限字节数（默认 1MB） */
  maxLogBytes?: number;
  /** 采集活动上下文（活跃 Worker、busy 会话等）；异常将被静默吸收 */
  describeContext?: () => Record<string, unknown> | undefined;
  /** 可选采样观测钩子（诊断/测试用） */
  onSample?: (info: EventLoopSample & { pressured: boolean; logged: boolean }) => void;
  /** 可选监控源构造器（测试注入或模拟不支持时返回 null 触发漂移降级） */
  createMonitor?: (resolutionMs: number, intervalMs: number) => EventLoopMonitorLike | null;
}

export interface EventLoopWatchdogHandle {
  stop(): void;
}

/** 按目标文件串行化异步日志写入，避免并发轮转/追加竞态（单条失败静默且不阻塞后续） */
const pendingLogWrites = new Map<string, Promise<void>>();

export function hangLogPath(userDataDir: string): string {
  return path.join(userDataDir, 'logs', HANG_LOG_NAME);
}

function round1(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
}

export function snapshotMainMemory(): MainMemorySnapshot {
  const mem = process.memoryUsage();
  const toMB = (bytes: number): number => round1(bytes / (1024 * 1024));
  return {
    rssMB: toMB(mem.rss),
    heapUsedMB: toMB(mem.heapUsed),
    externalMB: toMB(mem.external)
  };
}

function enqueueHangLogWrite(file: string, line: string, maxBytes: number): Promise<void> {
  const prev = pendingLogWrites.get(file) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        try {
          const st = await fs.promises.stat(file);
          if (st.size >= maxBytes) {
            const old = `${file}.old`;
            try {
              await fs.promises.unlink(old);
            } catch {
              /* 无旧 .old 文件 */
            }
            await fs.promises.rename(file, old);
          }
        } catch {
          /* 文件尚未创建或 stat 失败，直接尝试追加 */
        }
        await fs.promises.appendFile(file, line, 'utf8');
      } catch {
        /* 写日志失败静默，绝不反噬主线程 */
      }
    });
  const tracked = next.finally(() => {
    if (pendingLogWrites.get(file) === tracked) pendingLogWrites.delete(file);
  });
  pendingLogWrites.set(file, tracked);
  return tracked;
}

/**
 * 异步追加一条结构化黑匣子事件到 `<userDataDir>/logs/hang.log`（1MB 轮转 `.old`）。
 * 写入失败静默，永不抛异常或 reject。
 */
export function recordHangEvent(
  userDataDir: string,
  kind: string,
  detail: Record<string, unknown> = {},
  options?: { maxBytes?: number; timestamp?: number }
): Promise<void> {
  try {
    const ts = options?.timestamp ?? Date.now();
    const maxBytes =
      typeof options?.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? options.maxBytes
        : HANG_LOG_MAX_BYTES;
    const mem = snapshotMainMemory();
    const payload: Record<string, unknown> = {
      ts: new Date(ts).toISOString(),
      kind,
      pressure: getPressureLevel(),
      rssMB: mem.rssMB,
      heapUsedMB: mem.heapUsedMB,
      externalMB: mem.externalMB,
      ...detail
    };
    const file = hangLogPath(userDataDir);
    return enqueueHangLogWrite(file, `${JSON.stringify(payload)}\n`, maxBytes);
  } catch {
    return Promise.resolve();
  }
}

/** 等待所有在途的 hang.log 异步写入完成（测试/退出收尾用） */
export async function flushHangLogWrites(): Promise<void> {
  while (pendingLogWrites.size > 0) {
    await Promise.allSettled([...pendingLogWrites.values()]);
  }
}

function nsToMs(ns: number): number {
  return Number.isFinite(ns) && ns > 0 ? ns / 1e6 : 0;
}

function createHistogramMonitor(resolutionMs: number): EventLoopMonitorLike | null {
  try {
    if (typeof perfHooks.monitorEventLoopDelay !== 'function') return null;
    const histogram = perfHooks.monitorEventLoopDelay({ resolution: resolutionMs });
    histogram.enable();
    return {
      sample(): EventLoopSample {
        if (histogram.count <= 0) {
          histogram.reset();
          return { maxMs: 0, p99Ms: 0 };
        }
        const maxMs = nsToMs(histogram.max);
        const p99Ms = nsToMs(histogram.percentile(99));
        histogram.reset();
        return { maxMs, p99Ms };
      },
      stop(): void {
        try {
          histogram.disable();
        } catch {
          /* ignore */
        }
      }
    };
  } catch {
    return null;
  }
}

function createDriftMonitor(intervalMs: number): EventLoopMonitorLike {
  const now = (): number =>
    typeof perfHooks.performance?.now === 'function' ? perfHooks.performance.now() : Date.now();
  let lastTick = now();
  return {
    sample(): EventLoopSample {
      const current = now();
      const driftMs = Math.max(0, current - lastTick - intervalMs);
      lastTick = current;
      return { maxMs: driftMs, p99Ms: driftMs };
    },
    stop(): void {
      /* no external resource */
    }
  };
}

export function startEventLoopWatchdog(
  userDataDir: string,
  options: EventLoopWatchdogOptions = {}
): EventLoopWatchdogHandle {
  const intervalMs =
    typeof options.intervalMs === 'number' && options.intervalMs > 0
      ? options.intervalMs
      : DEFAULT_WATCHDOG_INTERVAL_MS;
  const resolutionMs =
    typeof options.resolutionMs === 'number' && options.resolutionMs >= 1
      ? Math.floor(options.resolutionMs)
      : DEFAULT_WATCHDOG_RESOLUTION_MS;
  const warnMs =
    typeof options.warnMs === 'number' && options.warnMs > 0
      ? options.warnMs
      : DEFAULT_WATCHDOG_WARN_MS;
  const recoverMs =
    typeof options.recoverMs === 'number' && options.recoverMs > 0
      ? options.recoverMs
      : DEFAULT_WATCHDOG_RECOVER_MS;
  const healthyWindowsToRecover =
    typeof options.healthyWindowsToRecover === 'number' && options.healthyWindowsToRecover >= 1
      ? Math.floor(options.healthyWindowsToRecover)
      : DEFAULT_WATCHDOG_HEALTHY_WINDOWS;
  const logMs =
    typeof options.logMs === 'number' && options.logMs > 0
      ? options.logMs
      : DEFAULT_WATCHDOG_LOG_MS;
  const maxLogBytes =
    typeof options.maxLogBytes === 'number' && options.maxLogBytes > 0
      ? options.maxLogBytes
      : HANG_LOG_MAX_BYTES;

  const customMonitor = options.createMonitor
    ? options.createMonitor(resolutionMs, intervalMs)
    : createHistogramMonitor(resolutionMs);
  const monitor = customMonitor ?? createDriftMonitor(intervalMs);

  let stopped = false;
  let pressured = false;
  let healthyStreak = 0;

  const sampleOnce = (): void => {
    if (stopped) return;
    let raw: EventLoopSample;
    try {
      raw = monitor.sample();
    } catch {
      return;
    }
    const maxMs = Number.isFinite(raw.maxMs) && raw.maxMs > 0 ? raw.maxMs : 0;
    const p99Ms = Number.isFinite(raw.p99Ms) && raw.p99Ms > 0 ? raw.p99Ms : 0;

    if (maxMs >= warnMs) {
      healthyStreak = 0;
      if (!pressured) {
        pressured = true;
        setMainLoopPressured(true);
      }
    } else if (pressured) {
      if (maxMs < recoverMs) {
        healthyStreak += 1;
        if (healthyStreak >= healthyWindowsToRecover) {
          pressured = false;
          healthyStreak = 0;
          setMainLoopPressured(false);
        }
      } else {
        healthyStreak = 0;
      }
    }

    const shouldLog = maxMs >= logMs;
    if (shouldLog) {
      let context: Record<string, unknown> | undefined;
      if (options.describeContext) {
        try {
          context = options.describeContext();
        } catch {
          context = undefined;
        }
      }
      void recordHangEvent(
        userDataDir,
        'event-loop-stall',
        {
          eventLoop: {
            maxMs: round1(maxMs),
            p99Ms: round1(p99Ms)
          },
          ...(context !== undefined ? { context } : {})
        },
        { maxBytes: maxLogBytes }
      );
    }

    if (options.onSample) {
      try {
        options.onSample({ maxMs, p99Ms, pressured, logged: shouldLog });
      } catch {
        /* 观测回调异常不得影响看门狗 */
      }
    }
  };

  const timer = setInterval(sampleOnce, intervalMs);
  timer.unref?.();

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      try {
        monitor.stop();
      } catch {
        /* ignore */
      }
      pressured = false;
      healthyStreak = 0;
      setMainLoopPressured(false);
    }
  };
}
