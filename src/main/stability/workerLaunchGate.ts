/**
 * Worker 冷启动并发闸门（零外部依赖）：
 * 仅在引擎冷启动 driver.connect(...) 阶段限流，防止多个 Worker 同时拉起子进程/加载模型
 * 目录瞬间打满 CPU、内存与主进程事件循环；connect 完成、失败或取消后立刻释放槽位，
 * 不占用整个回合执行期。
 */

export const DEFAULT_WORKER_LAUNCH_CONCURRENCY = 2;
export const DEFAULT_WORKER_CONNECT_TIMEOUT_MS = 45_000;

export interface WorkerLaunchGateStats {
  active: number;
  queued: number;
  maxConcurrent: number;
}

export interface BoundedConnectOptions<T> {
  /** 宿主取消信号（停止 / 关闭 / epoch 切换） */
  signal?: AbortSignal;
  /** 连接超时上限（毫秒；默认 45s，可通过 MUSTER_WORKER_CONNECT_TIMEOUT_MS 或单测覆盖） */
  timeoutMs?: number;
  /** 自定义超时错误工厂 */
  timeoutError?: (timeoutMs: number) => Error;
  /** 取消或超时后，若底层 connect 在后台迟到 resolve，立即执行资源回收（如 conn.close()） */
  onLateResolve?: (value: T) => void | Promise<unknown>;
  /** 可选 unref 超时定时器（Electron 常驻事件循环不影响超时触发，测试结束时避免被孤立 mock 连接钉死退出）。 */
  unrefTimer?: boolean;
}

interface QueuedWaiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  cleanup: () => void;
  settled: boolean;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined;
}

export function resolveWorkerLaunchConcurrency(
  override?: number,
  envValue: string | undefined = process.env.MUSTER_WORKER_LAUNCH_CONCURRENCY
): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return parsePositiveInt(envValue) ?? DEFAULT_WORKER_LAUNCH_CONCURRENCY;
}

export function resolveWorkerConnectTimeoutMs(
  override?: number,
  envValue: string | undefined = process.env.MUSTER_WORKER_CONNECT_TIMEOUT_MS
): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return parsePositiveInt(envValue) ?? DEFAULT_WORKER_CONNECT_TIMEOUT_MS;
}

function toAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason.trim() ? reason : 'Worker launch aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * 将引擎 connect Promise 与宿主取消信号、有界超时竞态：
 * - 取消或超时后立即 reject，调用方可立即幂等释放闸门槽位；
 * - 底层 connect 若迟到 resolve，后台立即调用 onLateResolve 回收连接，防止进程泄漏；
 * - 底层 connect 若迟到 reject，静默消化，避免触发 unhandledRejection。
 */
export function raceBoundedConnect<T>(
  connectPromise: Promise<T>,
  options: BoundedConnectOptions<T> = {}
): Promise<T> {
  const { signal, onLateResolve } = options;
  const timeoutMs = resolveWorkerConnectTimeoutMs(options.timeoutMs);
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const reclaimLate = (value: T): void => {
    if (!onLateResolve) return;
    try {
      Promise.resolve(onLateResolve(value)).catch(() => {
        /* 后台迟到连接回收失败不得触发未处理拒绝 */
      });
    } catch {
      /* 同步回收异常静默消化 */
    }
  };

  return new Promise<T>((resolve, reject) => {
    let onAbort: (() => void) | null = null;
    const teardown = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
        onAbort = null;
      }
    };

    const finishResolve = (value: T): void => {
      if (settled) {
        reclaimLate(value);
        return;
      }
      settled = true;
      teardown();
      resolve(value);
    };

    const finishReject = (err: unknown): void => {
      if (settled) return;
      settled = true;
      teardown();
      reject(err);
    };

    // 先挂载回调，确保即使 signal 已提前 aborted，迟到的 resolve/reject 也能被安全回收与吞掉
    connectPromise.then(finishResolve, finishReject);

    if (signal?.aborted) {
      finishReject(toAbortError(signal));
      return;
    }

    if (signal) {
      onAbort = () => finishReject(toAbortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      const err = options.timeoutError
        ? options.timeoutError(timeoutMs)
        : new Error(`Worker connection timed out after ${timeoutMs}ms`);
      finishReject(err);
    }, timeoutMs);
    if (options.unrefTimer) timer.unref?.();
  });
}

export class WorkerLaunchGate {
  private readonly maxConcurrent: number;
  private active = 0;
  private readonly queue: QueuedWaiter[] = [];

  constructor(maxConcurrent?: number) {
    this.maxConcurrent = resolveWorkerLaunchConcurrency(maxConcurrent);
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseSlot();
    };
  }

  private releaseSlot(): void {
    // 直接把槽位交接给队首未取消的等待者（不先减 active），防止新到达的 acquire 插队破坏 FIFO
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.settled) continue;
      next.settled = true;
      next.cleanup();
      if (next.signal?.aborted) {
        next.reject(toAbortError(next.signal));
        continue;
      }
      next.resolve(this.createRelease());
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(toAbortError(signal));
    }
    if (this.active < this.maxConcurrent && this.queue.length === 0) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        resolve,
        reject,
        signal,
        cleanup: () => {},
        settled: false
      };
      if (signal) {
        const onAbort = (): void => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          waiter.cleanup();
          reject(toAbortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.queue.push(waiter);
    });
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async runBounded<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    options: BoundedConnectOptions<T> = {}
  ): Promise<T> {
    const release = await this.acquire(options.signal);
    try {
      const controller = new AbortController();
      const forwardAbort = (): void => {
        if (!controller.signal.aborted) controller.abort(options.signal?.reason);
      };
      if (options.signal) {
        if (options.signal.aborted) forwardAbort();
        else options.signal.addEventListener('abort', forwardAbort, { once: true });
      }
      try {
        const pending = fn(controller.signal);
        return await raceBoundedConnect(pending, {
          signal: controller.signal,
          timeoutMs: options.timeoutMs,
          timeoutError: options.timeoutError,
          onLateResolve: options.onLateResolve
        });
      } catch (err) {
        if (!controller.signal.aborted) controller.abort(err);
        throw err;
      } finally {
        options.signal?.removeEventListener('abort', forwardAbort);
      }
    } finally {
      release();
    }
  }

  stats(): WorkerLaunchGateStats {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.maxConcurrent
    };
  }
}

export const workerLaunchGate = new WorkerLaunchGate();
