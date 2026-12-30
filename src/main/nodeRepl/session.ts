/**
 * NodeReplSession：每会话一个持久 Node 代码执行内核（zcode-adopt-batch-d S2.2/T2）。
 * - 执行内核跑在独立受控 OS 子进程里（ELECTRON_RUN_AS_NODE=1 + --max-old-space-size 硬上限，
 *   `-e` 内嵌源码免打包额外文件）：
 *   1) 与 Electron 主进程地址空间彻底隔离——V8 堆 OOM、大 Buffer 分配、原生崩溃或死循环
 *      只终结该隔离内核子进程，绝不拖垮主进程；
 *   2) 超时/取消/意外退出/销毁时按平台强杀整棵进程树并加有界退出屏障：
 *      - Windows：在 spawn 后立即将子进程纳入匿名 Win32 Job Object（NativeWindowsJob，含
 *        KILL_ON_JOB_CLOSE 与资源限额），即使根进程已先 `process.exit()` 也能通过
 *        `reclaim()`（TerminateJobObject）原子清空所有后代（含 detached 孙进程）并释放句柄；
 *        若原生 Job 不可用则降级 `taskkill /PID <pid> /T /F`（根已退出时仍尝试清理并校验）。
 *      - POSIX (macOS/Linux)：`spawn(..., { detached: true })` 建立独立进程组；无论根子进程
 *        是否已退出，均向 `-pid` 发送 `SIGKILL`（忽略 `ESRCH`）并轮询 `process.kill(-pid, 0)`
 *        直到确认 `ESRCH`。已知 POSIX 边界：主动调用 `setsid()` / `setpgid()` 脱离进程组的后代
 *        不在进程组信号覆盖范围内。
 * - 跨调用 globalThis：同一 session 复用同一子进程全局；var/function/全局赋值保留，
 *   顶层 const/let 经 instrument 改写为 globalThis 赋值后同样保留。
 *   terminate 后子进程重建，旧绑定/定时器随进程消失（即「上下文已整体重建」语义）。
 * - generation 单调递增防 ABA：reset 后旧 generation 的迟到回包一律无效。
 * - 并发串行化：同 session 的并发 run 排队执行，避免共享全局互相污染。
 * - console 输出在内核侧行数/字节双上限截断，且所有终态路径都带回（error 不残留串台）。
 * 只依赖 Node 内置模块（及 Windows 下按需加载的原生 Job 绑定），无 electron；
 * test/node-repl.mjs 与 test/node-repl-disposal.mjs 转译直测。
 */
import { execFile, spawn, type ChildProcess, type ExecFileException } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  NativeWindowsJob,
  tryLoadNativeWindowsJobApi
} from '../agentSession/process/nativeWindowsJob';
import {
  formatNodeReplValue,
  isNodeReplStaleGeneration,
  nodeReplKernelResetNote,
  resolveNodeReplTimeoutMs,
  truncateNodeReplOutput,
  type NodeReplResetReason,
  type NodeReplRunResult
} from '../../shared/nodeRepl';

export const NODE_REPL_DEFAULT_MAX_OLD_SPACE_MB = 512;
const NODE_REPL_MIN_MAX_OLD_SPACE_MB = 64;
const NODE_REPL_MAX_OLD_SPACE_MB = 4096;

export const NODE_REPL_DEFAULT_TERMINATE_TIMEOUT_MS = 5_000;
const NODE_REPL_PROCESS_POLL_INTERVAL_MS = 20;

export function resolveNodeReplMaxOldSpaceMb(overrideMb?: number): number {
  const raw = overrideMb ?? Number(process.env.MUSTER_NODE_REPL_MAX_OLD_SPACE_MB);
  if (!Number.isFinite(raw) || raw <= 0) return NODE_REPL_DEFAULT_MAX_OLD_SPACE_MB;
  return Math.max(NODE_REPL_MIN_MAX_OLD_SPACE_MB, Math.min(NODE_REPL_MAX_OLD_SPACE_MB, Math.floor(raw)));
}

function resolveNodeReplTerminateTimeoutMs(overrideMs?: number): number {
  if (overrideMs === undefined || !Number.isFinite(overrideMs) || overrideMs <= 0) {
    return NODE_REPL_DEFAULT_TERMINATE_TIMEOUT_MS;
  }
  return Math.max(1, Math.floor(overrideMs));
}

export interface NodeReplWindowsJobLike {
  open(pid: number): void;
  assign(): void;
  reclaim(timeoutMs?: number): Promise<void>;
  release(): void;
  isClosed(): boolean;
}

export interface NodeReplKernelHandleOptions {
  /** 进程树强杀与退出确认的有界截止时间（毫秒），默认 5000ms（测试可注入缩短）。 */
  terminateTimeoutMs?: number;
  /** 测试用平台覆盖，默认 process.platform。 */
  platform?: NodeJS.Platform;
  /** 测试用 spawn 注入，默认 child_process.spawn。 */
  spawnProcess?: typeof spawn;
  /** 测试用 execFile 注入（Windows taskkill 降级路径），默认 child_process.execFile。 */
  execFileProcess?: typeof execFile;
  /** 测试用 process.kill 注入（POSIX 进程组信号与存活探测），默认 process.kill。 */
  killProcess?: typeof process.kill;
  /**
   * 测试用 Windows Job 工厂覆盖：
   * - 省略：win32 默认按需使用 NativeWindowsJob（原生不可用时降级 taskkill）
   * - 返回 null：显式走 taskkill 降级分支
   * - 返回自定义对象：注入可观测或故障模拟的 Job 句柄
   */
  createWindowsJob?: () => NodeReplWindowsJobLike | null;
  /** 测试用时钟与睡眠注入。 */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface NodeReplSessionOptions extends NodeReplKernelHandleOptions {
  /** 隔离内核子进程的 V8 老生代堆内存上限（MB），默认 512MB */
  maxOldSpaceMb?: number;
}

/**
 * 顶层声明改写：var/let/const 单绑定、function、class → globalThis 赋值。
 * 仅在花括号深度 0 的行生效（嵌套块内声明不改写）；扫描器跳过字符串/模板/注释。
 * 多绑定与解构不改写（仍为脚本作用域，下次调用不可见——合同里写明）。
 */
export function instrumentNodeReplTopLevel(code: string): string {
  const out: string[] = [];
  let depth = 0;
  let lineDepth = 0;
  let i = 0;
  let line = '';
  const flushLine = (raw: string): void => {
    out.push(lineDepth === 0 ? rewriteTopLevelLine(raw) : raw);
    line = '';
    lineDepth = depth;
  };
  while (i < code.length) {
    const ch = code[i];
    // 注释
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i);
      const end = nl === -1 ? code.length : nl + 1;
      line += code.slice(i, end);
      if (nl !== -1) {
        flushLine(line.replace(/\n$/, ''));
        out.push('');
        i = end;
        continue;
      }
      i = end;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      line += code.slice(i, stop);
      i = stop;
      continue;
    }
    // 字符串
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === '\\') {
          j += 2;
          continue;
        }
        if (code[j] === quote) break;
        if (quote === '`' && code[j] === '$' && code[j + 1] === '{') {
          j += 2;
          let inner = 1;
          while (j < code.length && inner > 0) {
            if (code[j] === '{') inner++;
            else if (code[j] === '}') inner--;
            j++;
          }
          continue;
        }
        j++;
      }
      line += code.slice(i, Math.min(j + 1, code.length));
      i = j + 1;
      continue;
    }
    if (ch === '\n') {
      flushLine(line);
      out.push('');
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    line += ch;
    i++;
  }
  if (line.length > 0) flushLine(line);
  return out.join('\n');
}

function rewriteTopLevelLine(raw: string): string {
  const decl = raw.match(/^(\s*)(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(=|;|$)(.*)$/);
  if (decl) {
    const [, indent, , name, sep, rest] = decl;
    if (sep === '=') return `${indent}globalThis.${name} =${rest}`;
    return `${indent}globalThis.${name} = undefined;${rest}`;
  }
  const fn = raw.match(/^(\s*)(?:export\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)(.*)$/);
  if (fn) {
    const [, indent, asyncKw = '', name, rest] = fn;
    return `${indent}globalThis.${name} = ${asyncKw}function ${name}${rest}`;
  }
  const cls = raw.match(/^(\s*)(?:export\s+)?class\s+([A-Za-z_$][\w$]*)(.*)$/);
  if (cls) {
    const [, indent, name, rest] = cls;
    return `${indent}globalThis.${name} = class ${name}${rest}`;
  }
  return raw;
}

export interface NodeReplRunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * 隔离内核子进程源码（`-e` 内嵌，避免打包额外文件）。
 * 职责：console 截断捕获、间接 eval 进子进程全局（跨调用状态即子进程全局）、
 * 异步完成值 await、结果/错误经 Node IPC 通道回传。超时/取消由主进程按进程树
 * 硬杀兜底——内核内不做任何超时（同步/异步死循环都靠硬杀）。
 * 回包防伪：bootstrap 即捕获 bind 过的 process.send（用户代码替换
 * process.send 方法无效），回包带主进程 per-run secret（闭包内，
 * 执行中的代码不可见）；父进程断开 IPC 时立即自退避免孤儿进程。
 */
const WORKER_SOURCE = [
  "'use strict';",
  'const util = require("node:util");',
  'const rawSend = typeof process.send === "function" ? process.send.bind(process) : () => {};',
  'const post = (payload) => { try { rawSend(payload); } catch {} };',
  'process.on("disconnect", () => { process.exit(0); });',
  'const MAX_LINES = 500;',
  'const MAX_BYTES = 64 * 1024;',
  'let lines = [];',
  'let bytes = 0;',
  'let truncated = false;',
  'function capture(args) {',
  '  if (lines.length >= MAX_LINES || bytes >= MAX_BYTES) { truncated = true; return; }',
  '  const s = util.formatWithOptions({ depth: 2 }, ...args);',
  '  bytes += s.length;',
  '  lines.push(s);',
  '}',
  "for (const m of ['log', 'info', 'warn', 'error']) { console[m] = (...a) => capture(a); }",
  'function takeLines() {',
  '  const out = lines;',
  "  if (truncated) out.push('[console \\u8f93\\u51fa\\u5df2\\u622a\\u65ad]');",
  '  lines = []; bytes = 0; truncated = false;',
  '  return out;',
  '}',
  'process.on("message", (msg) => {',
  '  if (!msg || typeof msg !== "object") return;',
  '  const id = msg.id;',
  '  const secret = msg.secret;',
  '  Promise.resolve()',
  '    .then(() => {',
  '      const value = (0, eval)(msg.code);',
  '      if (value !== null && typeof value === "object" && typeof value.then === "function") return value;',
  '      return value;',
  '    })',
  '    .then(',
  '      (value) => {',
  '        const text = value === undefined ? "" : util.formatWithOptions({ depth: 2, breakLength: 80 }, value).replace(/\\n$/, "");',
  '        post({ id, secret, ok: true, text, hasValue: value !== undefined, lines: takeLines() });',
  '      },',
  '      (err) => {',
  '        const name = err && typeof err === "object" && typeof err.name === "string" && err.name ? err.name : "Error";',
  '        const message = err && typeof err === "object" && typeof err.message === "string" && err.message ? err.message : String(err);',
  '        post({ id, secret, ok: false, name, message, lines: takeLines() });',
  '      }',
  '    );',
  '});'
].join('\n');

interface WorkerReply {
  id: number;
  secret?: string;
  ok: boolean;
  text?: string;
  /** 求值是否有返回值（undefined 时 false）；旧内核缺省视为有值 */
  hasValue?: boolean;
  name?: string;
  message?: string;
  lines?: string[];
}

/**
 * 隔离内核子进程句柄（兼容 worker_threads.Worker 的事件与 terminate/ref/unref 契约）。
 * 独立 OS 进程 + 显式 `--max-old-space-size` + 跨平台进程树回收与有界退出屏障：
 * - Windows：启动即挂载匿名 Win32 Job Object（NativeWindowsJob，带 KILL_ON_JOB_CLOSE），
 *   即使根子进程已先退出也能通过 `reclaim()` 清空所有后代（含 detached 孙进程）并释放句柄；
 *   原生 Job 不可用时降级 `taskkill /PID <pid> /T /F`。
 * - POSIX (macOS/Linux)：`detached: true` 建立独立进程组；无论根子进程是否已退出均向 `-pid`
 *   发送 `SIGKILL`（忽略 `ESRCH`）并轮询 `kill(-pid, 0)` 至 `ESRCH`。
 *   已知边界：后代主动调用 `setsid()` / `setpgid()` 脱离进程组时不在进程组回收范围内。
 */
export class NodeReplKernelHandle extends EventEmitter {
  private readonly child: ChildProcess;
  private readonly platform: NodeJS.Platform;
  private readonly terminateTimeoutMs: number;
  private readonly execFileProcess: typeof execFile;
  private readonly killProcess: typeof process.kill;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private windowsJob?: NodeReplWindowsJobLike;
  private windowsJobFallbackReason?: string;
  private exited = false;
  private exitCode = 0;
  private reclaimed = false;
  private exitPromise: Promise<number>;
  private terminatePromise?: Promise<number>;

  constructor(maxOldSpaceMb: number, options?: NodeReplKernelHandleOptions) {
    super();
    this.platform = options?.platform ?? process.platform;
    this.terminateTimeoutMs = resolveNodeReplTerminateTimeoutMs(options?.terminateTimeoutMs);
    this.execFileProcess = options?.execFileProcess ?? execFile;
    this.killProcess = options?.killProcess ?? process.kill;
    this.now = options?.now ?? Date.now;
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const spawnProcess = options?.spawnProcess ?? spawn;

    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_OPTIONS;
    const child = spawnProcess(
      process.execPath,
      [`--max-old-space-size=${maxOldSpaceMb}`, '-e', WORKER_SOURCE],
      {
        env,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        detached: this.platform !== 'win32',
        windowsHide: true
      }
    );
    this.child = child;
    this.exitPromise = new Promise<number>((resolve) => {
      const finish = (code: number | null): void => {
        if (this.exited) return;
        this.exited = true;
        this.exitCode = code ?? 1;
        this.emit('exit', this.exitCode);
        resolve(this.exitCode);
      };
      child.once('exit', (code) => finish(code));
      child.once('error', (err) => {
        this.emit('error', err);
        if (!child.pid) finish(1);
      });
    });
    child.on('message', (msg) => {
      this.emit('message', msg);
    });

    if (this.platform === 'win32' && child.pid) {
      this.attachWindowsJob(child.pid, options?.createWindowsJob);
    }
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get hasWindowsJob(): boolean {
    return Boolean(this.windowsJob);
  }

  get isWindowsJobClosed(): boolean {
    return this.windowsJob ? this.windowsJob.isClosed() : true;
  }

  get isReclaimed(): boolean {
    return this.reclaimed;
  }

  postMessage(payload: unknown): void {
    if (this.exited || !this.child.connected) {
      throw new Error('Node execution process IPC channel is closed');
    }
    this.child.send(payload as never);
  }

  ref(): void {
    this.child.ref?.();
    this.child.channel?.ref();
  }

  unref(): void {
    // The message listener keeps a separate IPC handle alive even when the
    // child process itself is unref'ed. Keep the channel open for the next run.
    this.child.channel?.unref();
    this.child.unref?.();
  }

  terminate(): Promise<number> {
    if (this.reclaimed) return Promise.resolve(this.exitCode);
    if (this.terminatePromise) return this.terminatePromise;
    let settled = false;
    let attempt!: Promise<number>;
    attempt = (async () => {
      try {
        const deadline = this.now() + this.terminateTimeoutMs;
        this.ref();
        const pid = this.child.pid;
        if (!pid) {
          this.safeDisconnect();
          await this.waitForExitBounded(deadline);
          this.reclaimed = true;
          return this.exitCode;
        }

        if (this.platform === 'win32') {
          if (this.windowsJob) {
            if (!this.windowsJob.isClosed()) {
              const remainingMs = this.remainingMsOrThrow(
                deadline,
                `Timed out before reclaiming Windows Job for PID ${pid}`
              );
              await this.raceDeadline(
                this.windowsJob.reclaim(remainingMs),
                deadline,
                `Timed out waiting for Windows Job reclamation for PID ${pid} after ${this.terminateTimeoutMs}ms`
              );
            }
            this.safeDisconnect();
            await this.waitForExitBounded(deadline, pid);
          } else {
            await this.reclaimWindowsTaskkill(pid, deadline);
          }
        } else {
          await this.reclaimPosixProcessGroup(pid, deadline);
        }

        this.reclaimed = true;
        return this.exitCode;
      } finally {
        settled = true;
        if (this.terminatePromise === attempt) {
          this.terminatePromise = undefined;
        }
      }
    })();
    if (!settled) this.terminatePromise = attempt;
    return attempt;
  }

  private attachWindowsJob(pid: number, createWindowsJob?: () => NodeReplWindowsJobLike | null): void {
    let job: NodeReplWindowsJobLike | null = null;
    try {
      if (createWindowsJob) {
        job = createWindowsJob();
      } else {
        const api = tryLoadNativeWindowsJobApi();
        if (api) {
          job = new NativeWindowsJob({ api, now: this.now, sleep: this.sleep });
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.windowsJobFallbackReason = `Native Windows Job unavailable: ${detail}`;
      console.warn(`[nodeRepl] ${this.windowsJobFallbackReason}; falling back to taskkill`);
      return;
    }
    if (!job) {
      this.windowsJobFallbackReason = 'Native Windows Job unavailable';
      return;
    }
    try {
      job.open(pid);
      job.assign();
      this.windowsJob = job;
    } catch (error) {
      try { job.release(); } catch { /* best-effort handle release */ }
      const detail = error instanceof Error ? error.message : String(error);
      this.windowsJobFallbackReason = `Native Windows Job attach failed for PID ${pid}: ${detail}`;
      console.warn(`[nodeRepl] ${this.windowsJobFallbackReason}; falling back to taskkill`);
    }
  }

  private safeDisconnect(): void {
    try {
      if (this.child.connected) this.child.disconnect();
    } catch { /* ignore IPC disconnect errors after kill */ }
  }

  private remainingMsOrThrow(deadline: number, message: string): number {
    const remainingMs = deadline - this.now();
    if (remainingMs <= 0) throw new Error(message);
    return remainingMs;
  }

  private isPidGone(pid: number): boolean {
    try {
      this.killProcess(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === 'ESRCH';
    }
  }

  private raceDeadline<T>(promise: Promise<T>, deadline: number, timeoutMessage: string): Promise<T> {
    const remainingMs = deadline - this.now();
    if (remainingMs <= 0) {
      void promise.catch(() => {});
      return Promise.reject(new Error(timeoutMessage));
    }
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(timeoutMessage));
      }, remainingMs);
      void promise.then(
        (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  private waitForExitBounded(deadline: number, pid?: number): Promise<number> {
    if (this.exited) return Promise.resolve(this.exitCode);
    return this.raceDeadline(
      this.exitPromise,
      deadline,
      `Timed out waiting for Node REPL process${pid ? ` ${pid}` : ''} to exit after ${this.terminateTimeoutMs}ms`
    );
  }

  private async reclaimWindowsTaskkill(pid: number, deadline: number): Promise<void> {
    const remainingMs = this.remainingMsOrThrow(
      deadline,
      `Timed out before terminating Windows process tree ${pid} after ${this.terminateTimeoutMs}ms`
    );
    const result = await this.raceDeadline(
      new Promise<{ ok: true } | { ok: false; error: ExecFileException }>((resolve) => {
        this.execFileProcess(
          'taskkill.exe',
          ['/PID', String(pid), '/T', '/F'],
          { windowsHide: true, timeout: remainingMs },
          (error) => {
            if (!error) {
              resolve({ ok: true });
              return;
            }
            resolve({ ok: false, error });
          }
        );
      }),
      deadline,
      `Timed out waiting for Windows taskkill on PID ${pid} after ${this.terminateTimeoutMs}ms`
    );

    if (!result.ok) {
      const code = result.error.code;
      const isNotFound = (code === 128 || code === '128') && !result.error.killed;
      if (isNotFound) {
        if (!this.exited) {
          await this.waitForExitBounded(deadline, pid);
        }
        if (!this.isPidGone(pid)) {
          throw new Error(
            `Windows taskkill reported PID ${pid} not found, but the process is still alive`,
            { cause: result.error }
          );
        }
        if (this.windowsJobFallbackReason) {
          console.warn(
            `[nodeRepl] Root PID ${pid} exited before taskkill cleanup (${this.windowsJobFallbackReason})`
          );
        }
        this.safeDisconnect();
        return;
      }
      throw new Error(
        `Windows taskkill failed for PID ${pid}: ${result.error.message}`,
        { cause: result.error }
      );
    }

    this.safeDisconnect();
    await this.waitForExitBounded(deadline, pid);
  }

  /**
   * POSIX (macOS/Linux) 进程组回收：无论根子进程是否已退出，均向 `-pid` 发送 SIGKILL
   * （忽略 ESRCH），确认根退出后轮询 `kill(-pid, 0)` 直到确认 `ESRCH`。
   * 已知 POSIX 边界：主动调用 `setsid()` / `setpgid()` 脱离进程组的后代无法被 `-pid` 信号覆盖。
   */
  private async reclaimPosixProcessGroup(pid: number, deadline: number): Promise<void> {
    let groupGone = false;
    try {
      this.killProcess(-pid, 'SIGKILL');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ESRCH') {
        groupGone = true;
      } else {
        throw new Error(
          `Failed to kill POSIX process group -${pid}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        );
      }
    }

    // 组信号报 ESRCH 但根进程仍未退出且仍存活时，直接强杀根进程且绝不忽略 false 返回值。
    if (groupGone && !this.exited && !this.isPidGone(pid)) {
      const killed = this.child.kill('SIGKILL');
      if (!killed) {
        throw new Error(`Failed to kill Node REPL process ${pid}: child.kill('SIGKILL') returned false`);
      }
    }

    this.safeDisconnect();
    await this.waitForExitBounded(deadline, pid);

    let lastCheckError: unknown;
    while (!groupGone) {
      try {
        this.killProcess(-pid, 0);
        lastCheckError = undefined;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'ESRCH') {
          groupGone = true;
          break;
        }
        if (code !== 'EPERM') {
          throw new Error(
            `Failed to verify POSIX process group -${pid} exit: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          );
        }
        lastCheckError = error;
      }
      if (this.now() >= deadline) {
        const detail = lastCheckError
          ? ` (${lastCheckError instanceof Error ? lastCheckError.message : String(lastCheckError)})`
          : '';
        throw new Error(
          `Timed out waiting for POSIX process group -${pid} to exit after ${this.terminateTimeoutMs}ms${detail}`
        );
      }
      const delay = Math.min(NODE_REPL_PROCESS_POLL_INTERVAL_MS, Math.max(1, deadline - this.now()));
      await this.sleep(delay);
    }
  }
}

/**
 * 持久 REPL 会话。同一实例跨调用保留上下文（隔离内核子进程全局）；reset/超时/取消后
 * terminate + generation+1，下次调用重建子进程（旧状态清零）。
 */
export class NodeReplSession {
  private worker: NodeReplKernelHandle | null = null;
  private readonly maxOldSpaceMb: number;
  private kernelOptions?: NodeReplKernelHandleOptions;
  private disposed = false;
  private disposal?: Promise<void>;
  private retirements = new Map<NodeReplKernelHandle, Promise<void> | undefined>();
  private _generation = 1;
  private seq = 0;
  private queueTail: Promise<unknown> = Promise.resolve();
  /** 在飞 run 数（0 时内核意外退出由常驻 exit 监听收尸） */
  private activeRuns = 0;

  constructor(options?: NodeReplSessionOptions) {
    this.maxOldSpaceMb = resolveNodeReplMaxOldSpaceMb(options?.maxOldSpaceMb);
    this.kernelOptions = options;
  }

  get generation(): number {
    return this._generation;
  }

  /** 当前 generation 是否仍是 callGeneration（调用方完成时判串线） */
  isCurrentGeneration(callGeneration: number): boolean {
    return !this.disposed && !isNodeReplStaleGeneration(callGeneration, this._generation);
  }

  /** 重建执行内核（terminate）、generation 单调 +1（无 worker 也 +1：取消/复位语义不变）；旧 generation 的迟到回包一并失效 */
  reset(reason: NodeReplResetReason): number {
    void reason;
    if (this.disposed) return this._generation;
    this.killWorker();
    this._generation += 1;
    return this._generation;
  }

  isDisposed(): boolean { return this.disposed; }

  /** Stop admission, terminate every generation, then settle accepted queued calls. */
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    if (!this.disposed) { this.disposed = true; this._generation += 1; }
    this.killWorker();
    const disposal = (async () => {
      // A failed terminate must be reported promptly, rather than waiting on
      // the active run that the still-live worker has not finished.
      await this.drainRetirements();
      await this.queueTail;
    })();
    this.disposal = disposal;
    void disposal.catch(() => { if (this.disposal === disposal) this.disposal = undefined; });
    return disposal;
  }

  private terminate(worker: NodeReplKernelHandle): Promise<void> {
    const pending = this.retirements.get(worker);
    if (pending) return pending;
    const terminating = Promise.resolve().then(() => {
      worker.ref();
      return worker.terminate();
    }).then(() => {
      if (this.retirements.get(worker) === terminating) this.retirements.delete(worker);
    }, error => {
      if (this.retirements.get(worker) === terminating) this.retirements.set(worker, undefined);
      console.error('[nodeRepl] worker termination failed', error);
      throw error;
    });
    this.retirements.set(worker, terminating);
    void terminating.catch(() => {});
    return terminating;
  }

  private killWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    void this.terminate(worker);
  }

  private async drainRetirements(): Promise<void> {
    while (this.retirements.size) {
      const results = await Promise.allSettled([...this.retirements.keys()].map(worker => this.terminate(worker)));
      const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
      if (errors.length) throw new AggregateError(errors, `Node execution worker cleanup failed: ${errors.map(String).join('; ')}`);
    }
  }

  private cancelledResult(): NodeReplRunResult {
    return { status: 'cancel', text: nodeReplKernelResetNote('cancel'), generation: this._generation, kernelReset: true };
  }

  private ensureWorker(): NodeReplKernelHandle {
    if (this.disposed) throw new Error('Node execution session is disposed');
    if (this.worker) return this.worker;
    const w = new NodeReplKernelHandle(this.maxOldSpaceMb, this.kernelOptions);
    // 常驻收尸：空闲期内核自杀（用户代码 setTimeout(()=>process.exit()) 在 run
    // 结算后才生效）必须经标准 reset → retirements → terminate() 回收整个进程树/Job
    // 并释放句柄，避免 detached 孙进程存活或句柄泄漏，同时不留僵尸引用。
    // 在飞 run 的退出由其自身的 exit 监听结算（activeRuns>0 时这里不动）。
    w.on('exit', () => {
      if (this.worker === w && this.activeRuns === 0) {
        this.reset('cancel');
      }
    });
    this.worker = w;
    return w;
  }

  /** 执行一段代码（同 session 串行）。超时/取消 → terminate + kernel reset 指引。 */
  run(code: string, opts: NodeReplRunOptions = {}): Promise<NodeReplRunResult> {
    if (this.disposed) return Promise.reject(new Error('Node execution session is disposed'));
    const task = (): Promise<NodeReplRunResult> => this.disposed ? Promise.resolve(this.cancelledResult()) : this.runSerialized(code, opts);
    const p = this.queueTail.then(task, task);
    this.queueTail = p.then(
      () => undefined,
      () => undefined
    );
    return p;
  }

  private async runSerialized(code: string, opts: NodeReplRunOptions): Promise<NodeReplRunResult> {
    const timeoutMs = resolveNodeReplTimeoutMs(opts.timeoutMs);
    const signal = opts.signal;

    if (signal?.aborted) {
      this.reset('cancel');
      try {
        await this.drainRetirements();
      } catch (error) {
        return {
          status: 'error',
          text: `执行内核回收失败：${String(error)}`,
          generation: this._generation,
          kernelReset: false
        };
      }
      return {
        status: 'cancel',
        text: nodeReplKernelResetNote('cancel'),
        generation: this._generation,
        kernelReset: true
      };
    }

    await this.drainRetirements();
    if (this.disposed) return this.cancelledResult();
    if (signal?.aborted) {
      this.reset('cancel');
      try {
        await this.drainRetirements();
      } catch (error) {
        return {
          status: 'error',
          text: `执行内核回收失败：${String(error)}`,
          generation: this._generation,
          kernelReset: false
        };
      }
      return this.cancelledResult();
    }
    const callGeneration = this._generation;
    const worker = this.ensureWorker();
    const id = ++this.seq;
    // per-run 回包防伪 secret：闭包内持有，回包必须带同值——执行中的代码猜不到
    const secret = randomUUID();
    this.activeRuns += 1;
    return new Promise<NodeReplRunResult>((resolve) => {
      let settled = false;
      let resetting = false;
      const finish = (r: NodeReplRunResult): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(r);
      };
      const finishReset = (result: NodeReplRunResult): void => {
        clearTimeout(timer);
        void this.drainRetirements().then(
          () => finish(result),
          (error) =>
            finish({
              status: 'error',
              text: `执行内核回收失败：${String(error)}`,
              generation: this._generation,
              kernelReset: false
            })
        );
      };
      const onMessage = (msg: WorkerReply): void => {
        if (resetting) return;
        if (!msg || msg.id !== id || msg.secret !== secret) return;
        if (this.disposed || this.worker !== worker || callGeneration !== this._generation) {
          finish({ status: 'cancel', text: nodeReplKernelResetNote('cancel'), generation: callGeneration, kernelReset: true });
          return;
        }
        if (msg.ok) {
          const hasValue = msg.hasValue !== false; // 旧 Worker 回执缺省视为有值
          const body = [formatNodeReplValue(msg.text ?? '', hasValue), ...(msg.lines ?? [])]
            .filter((s) => s.length > 0)
            .join('\n');
          finish({
            status: 'ok',
            text: truncateNodeReplOutput(body),
            hasValue,
            generation: this._generation,
            kernelReset: false
          });
        } else {
          const body = [
            ...(msg.lines ?? []),
            `${msg.name ?? 'Error'}: ${msg.message ?? ''}`
          ]
            .filter((s) => s.length > 0)
            .join('\n');
          finish({
            status: 'error',
            text: truncateNodeReplOutput(body),
            generation: this._generation,
            kernelReset: false
          });
        }
      };
      // Worker 消失：主动 reset/超时/取消路径已先行结算（settled），这里兜住
      // 「执行期间外部 reset」与「用户代码 process.exit() 自杀」两类。
      // 自杀/OOM 路径必须等待 retirements 进程树/Job 彻底回收后再结算，不得漏杀后代。
      const onExit = (): void => {
        if (settled || resetting) return;
        if (this.worker !== worker) {
          finish({
            status: 'cancel',
            text: nodeReplKernelResetNote('cancel'),
            generation: callGeneration,
            kernelReset: true
          });
          return;
        }
        resetting = true;
        this.reset('cancel');
        finishReset({
          status: 'error',
          text: '执行内核意外退出（可能超出内存上限或调用了 process.exit()）：上下文已整体重建，重新初始化所需状态后再继续。',
          generation: this._generation,
          kernelReset: true
        });
      };
      const onError = (err: Error): void => {
        if (settled || resetting) return;
        resetting = true;
        this.reset('cancel');
        finishReset({
          status: 'error',
          text: truncateNodeReplOutput(`KernelError: ${err?.message ?? String(err)}`),
          generation: this._generation,
          kernelReset: true
        });
      };
      const timer = setTimeout(() => {
        if (settled || resetting) return;
        resetting = true;
        this.reset('timeout');
        finishReset({
          status: 'timeout',
          text: nodeReplKernelResetNote('timeout'),
          generation: this._generation,
          kernelReset: true
        });
      }, timeoutMs);
      const onAbort = (): void => {
        if (settled || resetting) return;
        resetting = true;
        this.reset('cancel');
        finishReset({
          status: 'cancel',
          text: nodeReplKernelResetNote('cancel'),
          generation: this._generation,
          kernelReset: true
        });
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        worker.off('message', onMessage);
        worker.off('exit', onExit);
        worker.off('error', onError);
        this.activeRuns = Math.max(0, this.activeRuns - 1);
        // 空闲不吊住进程退出（下次 run 前 ref 回来）
        if (this.worker === worker) worker.unref?.();
      };
      worker.on('message', onMessage);
      worker.on('exit', onExit);
      worker.on('error', onError);
      worker.ref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        worker.postMessage({ id, secret, code: instrumentNodeReplTopLevel(code) });
      } catch (e) {
        finish({
          status: 'error',
          text: truncateNodeReplOutput(`PostMessageError: ${(e as Error)?.message ?? String(e)}`),
          generation: this._generation,
          kernelReset: false
        });
      }
    });
  }
}
