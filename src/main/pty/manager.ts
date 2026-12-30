import { t } from '../../shared/i18n';
import { createOwnedInteractivePty, InteractivePtyCancelledError, InteractivePtyStartupCleanupError, type InteractivePtyOwner } from './interactiveOwner';
import { randomUUID } from 'node:crypto';
import { startOwnedBackgroundPty, type OwnedBackgroundPty } from './backgroundOwner';
import * as pty from 'node-pty';
import { preparePtySpawnHelper } from './spawnHelper';
import type { BrowserWindow } from 'electron';
import type { ResolvedLaunch, TerminalStatus } from '../../shared/types';
import { utf8ChildEnv } from '../encoding/winUtf8';
import type { TerminalOutputEvent } from './outputWait';
import {
  appendPtyChunk,
  createPtyChunkBuf,
  joinPtyChunks,
  type PtyChunkBuf
} from '../../shared/ptyBuffer';
import { getPressureLevel, subscribePressure, type PressureLevel } from '../stability/backpressure';

const FALLBACK_COLS = 120;
const FALLBACK_ROWS = 30;
/** pty:data 合流窗口：ConPTY TUI 整屏重绘每秒可产生上千 chunk，按会话拼成一条 IPC */
export const PTY_DATA_FLUSH_MS = 8;
/** 主进程事件循环受压（elevated）时放宽合流窗口，降低 IPC/xterm 频次 */
export const PTY_DATA_FLUSH_ELEVATED_MS = 32;
/** 渲染进程卡死（critical/unresponsive）时大幅降频，配合高水位 proc.pause() 源头止血 */
export const PTY_DATA_FLUSH_CRITICAL_MS = 120;
/** 单次向渲染进程推送 pty:data 的字节/字符上限，防止单帧巨块直接打死 xterm 主线程 */
export const MAX_PTY_PUSH_CHUNK_CHARS = 64 * 1024;
/** 待推队列高水位：超过此值对底层 PTY 调用 pause() 实施内核级背压 */
export const PTY_HIGH_WATER_CHARS = 512 * 1024;
/** 待推队列低水位：排空回落到此值及以下后调用 resume() 恢复读取 */
export const PTY_LOW_WATER_CHARS = 128 * 1024;

export interface PendingPtyQueue {
  chunks: string[];
  /** chunks[0] 已消费的起始偏移 */
  headOffset: number;
  /** 队列中待推送的总字符数 */
  totalChars: number;
  /** 当前是否已通过 proc.pause() 暂停底层 PTY 读取 */
  paused: boolean;
}

export function ptyFlushIntervalMs(level: PressureLevel = getPressureLevel()): number {
  if (level === 'critical') return PTY_DATA_FLUSH_CRITICAL_MS;
  if (level === 'elevated') return PTY_DATA_FLUSH_ELEVATED_MS;
  return PTY_DATA_FLUSH_MS;
}

/**
 * 从待推队列头部截取不超过 maxChars 的单个切片，避免把数百 KB/数 MB 一次性拼接推送；
 * 若切点恰好落在 UTF-16 高代理码元，退回 1 码元保持代理对完整。
 */
export function takeBoundedPtyChunk(
  queue: Pick<PendingPtyQueue, 'chunks' | 'headOffset' | 'totalChars'>,
  maxChars = MAX_PTY_PUSH_CHUNK_CHARS
): string {
  if (queue.totalChars <= 0 || queue.chunks.length === 0 || maxChars <= 0) return '';
  const parts: string[] = [];
  let remaining = maxChars;
  let headIdx = 0;
  while (headIdx < queue.chunks.length && remaining > 0) {
    const raw = queue.chunks[headIdx]!;
    const start = headIdx === 0 ? queue.headOffset : 0;
    const avail = raw.length - start;
    if (avail <= 0) {
      headIdx++;
      queue.headOffset = 0;
      continue;
    }
    if (avail <= remaining) {
      parts.push(start === 0 ? raw : raw.slice(start));
      remaining -= avail;
      queue.totalChars -= avail;
      headIdx++;
      queue.headOffset = 0;
    } else {
      let take = remaining;
      if (start + take < raw.length) {
        const code = raw.charCodeAt(start + take - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
          if (take > 1) {
            take -= 1;
          } else if (parts.length > 0) {
            // 已有前置内容且仅剩 1 码元正好落在高代理上：整对延后到下一帧，绝不拆对
            remaining = 0;
            break;
          } else {
            // 极端调用（maxChars=1）：多取 1 码元保全代理对
            take += 1;
          }
        }
      }
      parts.push(raw.slice(start, start + take));
      queue.headOffset = start + take;
      queue.totalChars -= take;
      remaining = 0;
    }
  }
  if (headIdx > 0) {
    if (headIdx >= queue.chunks.length) {
      queue.chunks.length = 0;
      queue.headOffset = 0;
    } else {
      queue.chunks.splice(0, headIdx);
    }
  }
  if (queue.totalChars < 0) queue.totalChars = 0;
  return parts.length === 1 ? parts[0]! : parts.join('');
}

interface PtyEntry {
  proc: pty.IPty;
  buf: PtyChunkBuf;
  status: TerminalStatus;
  /** 最近一次收到 pty 输出的时间戳（ms） */
  lastOutputAt: number;
  generation: string;
  outputChars: number;
  /** 已通过 pty:data 向下游消费/发射到的累计字符游标（用于切片区间与重挂去重） */
  emittedChars: number;
  exitCode?: number;
  logicalExitCode?: number;
  disposed?: boolean;
  acceptingInput?: boolean;
}

/** 尾部拼接缓存：buffer 长度未变时复用上次结果，静默期轮询不再重复拼串 */
interface BufferTailCache {
  len: number;
  maxChars: number;
  tail: string;
}

interface TermSize {
  cols: number;
  rows: number;
}

/** Free SDK PTY resources only after a confirmed exit; live trees require their creation owner. */
export function disposePtyAsync(proc: pty.IPty, exited = false): void {
  if (!exited) throw new Error('Live PTY cleanup requires its creation owner');
  setImmediate(() => {
    const agent = (proc as unknown as { _agent?: { _getConsoleProcessList?: () => Promise<number[]>; kill?: () => void } })._agent;
    if (process.platform === 'win32' && agent?._getConsoleProcessList) agent._getConsoleProcessList = async () => [];
    try { if (process.platform === 'win32' && agent?.kill) agent.kill(); else proc.kill(); } catch { /* Idempotent disposal after actual exit. */ }
  });
}

function disposeEntry(entry: PtyEntry): void {
  if (entry.disposed) return;
  entry.disposed = true;
  disposePtyAsync(entry.proc, entry.status === 'exited');
}

/**
 * 按 sessionId 隔离的 node-pty 会话池。
 * 输出数据带 sessionId 广播给渲染层，天然不串台；
 * 同时保留 scrollback buffer 供切回会话时回放。
 */
export class PtyManager {
  private entries = new Map<string, PtyEntry>();
  private stopping = false;
  private interactiveOwners = new Map<string, InteractivePtyOwner>();
  private retiredOwners = new Map<string, Set<{ close(): Promise<void> }>>();
  private launchTokens = new Map<string, object>();
  private starts = new Set<Promise<unknown>>();
  private queuedInput = new Map<string, { token: object; chunks: string[]; bytes: number }>();
  private reportedOwners = new WeakSet<object>();
  onReclamationError?: (sessionId: string, error: unknown) => void;
  private backgroundOwners = new Map<string, OwnedBackgroundPty>();
  /** 渲染层 fit 结果；spawn 前也可能先到（会话 starting） */
  private sizeBySession = new Map<string, TermSize>();
  /** 最近一次成功 fit，供新会话尚无记录时使用 */
  private lastSize: TermSize = { cols: FALLBACK_COLS, rows: FALLBACK_ROWS };
  /** 待合流发送的 pty 输出（按会话，带字符计数与 pause/resume 状态）；scrollback 已在 onData 即时追加 */
  private pendingData = new Map<string, PendingPtyQueue>();
  /** 合流发送定时器（按会话） */
  private flushTimers = new Map<string, NodeJS.Timeout>();
  /** 反压信号按需订阅（仅在存在待推队列时保持订阅，空时退订无泄漏） */
  private offPressure?: () => void;
  /** getBufferTail 结果缓存（按会话） */
  private tailCache = new Map<string, BufferTailCache>();
  private outputListeners = new Map<PtyEntry, Set<(event: TerminalOutputEvent) => void>>();
  private getWindow: () => BrowserWindow | null;
  onExit?: (sessionId: string, exitCode: number) => void;
  /** 多播退出监听（后台终端任务等额外消费方） */
  private exitListeners = new Set<(sessionId: string, exitCode: number) => void>();
  /** 可选：每次有输出时回调（shell 活跃态等） */
  onData?: (sessionId: string, data: string) => void;
  /** 可选：按宿主 sessionId 注入 MUSTER_* 等环境变量 */
  getHostEnv?: (sessionId: string) => Record<string, string>;
  /** pty 进程 pid 变化（入站 MCP pid-map） */
  onPtyPid?: (sessionId: string, pid: number | null) => void;
  onAuxiliaryPids?: (sessionId: string, pids: readonly number[]) => () => void;

  constructor(getWindow: () => BrowserWindow | null, private readonly createInteractive = createOwnedInteractivePty) {
    this.getWindow = getWindow;
  }

  /** 订阅所有 pty 退出（含后台任务键）；返回退订函数 */
  addExitListener(fn: (sessionId: string, exitCode: number) => void): () => void {
    this.exitListeners.add(fn);
    return () => {
      this.exitListeners.delete(fn);
    };
  }

  private resolveSize(sessionId: string, cols?: number, rows?: number): TermSize {
    if (cols && rows && cols > 0 && rows > 0) return { cols, rows };
    return this.sizeBySession.get(sessionId) ?? this.lastSize;
  }

  private environment(sessionId: string, launch: ResolvedLaunch): Record<string, string> {
    const env: Record<string, string> = {
      ...utf8ChildEnv(process.env as Record<string, string | undefined>),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      FORCE_COLOR: '3',
      TERM_PROGRAM: 'MusterConsole',
      POWERSHELL_TELEMETRY_OPTOUT: process.env.POWERSHELL_TELEMETRY_OPTOUT ?? '1',
      ...(launch.env ?? {}),
      ...(this.getHostEnv?.(sessionId) ?? {})
    };
    delete env.NO_COLOR;
    delete env.CLICOLOR_FORCE;
    env.CLICOLOR = '1';
    env.CLICOLOR_FORCE = '1';
    return env;
  }

  private reportOwner(sessionId: string, owner: object, error: unknown): void {
    if (this.reportedOwners.has(owner)) return;
    this.reportedOwners.add(owner);
    console.error('[pty] owned reclamation failed', sessionId, error);
    this.onReclamationError?.(sessionId, error);
  }

  private retainOwner(sessionId: string, owner: { close(): Promise<void> }): void {
    let retired = this.retiredOwners.get(sessionId);
    if (!retired) { retired = new Set(); this.retiredOwners.set(sessionId, retired); }
    retired.add(owner);
  }

  private detachCurrent(sessionId: string, reason: 'stopped' | 'replaced' = 'stopped'): void {
    const entry = this.entries.get(sessionId);
    const owner = this.interactiveOwners.get(sessionId) ?? this.backgroundOwners.get(sessionId);
    if (entry?.status === 'running' && !owner) throw new Error('PTY creation owner is not yet available; close is unconfirmed');
    if (owner) {
      this.retainOwner(sessionId, owner);
      this.interactiveOwners.delete(sessionId); this.backgroundOwners.delete(sessionId);
    }
    if (!entry) {
      this.clearPtyPending(sessionId);
      return;
    }
    this.emitOutput(entry, { type: reason }); this.clearPtyPending(sessionId);
    this.entries.delete(sessionId); this.tailCache.delete(sessionId); this.onPtyPid?.(sessionId, null);
    if (entry.status === 'exited') disposeEntry(entry);
  }

  private async drainRetired(sessionId: string): Promise<void> {
    const owners = [...(this.retiredOwners.get(sessionId) ?? [])];
    const results = await Promise.allSettled(owners.map(async owner => {
      await owner.close();
      const set = this.retiredOwners.get(sessionId); set?.delete(owner);
      if (!set?.size) this.retiredOwners.delete(sessionId);
    }));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'PTY process/container closure is unconfirmed; owner retained for retry');
  }

  stopAdmission(): void { this.stopping = true; this.launchTokens.clear(); }

  spawn(sessionId: string, launch: ResolvedLaunch, cwd: string, cols?: number, rows?: number,
    onDisposed?: () => void, assertPlacementCurrent?: () => void): Promise<string> {
    if (this.stopping) return Promise.reject(new Error('PTY manager is stopping'));
    const token = {}, env = this.environment(sessionId, launch);
    this.launchTokens.set(sessionId, token); this.queuedInput.set(sessionId, { token, chunks: [], bytes: 0 });
    const assertCurrent = (): void => { if (this.stopping || this.launchTokens.get(sessionId) !== token) throw new InteractivePtyCancelledError(); };
    const operation = Promise.resolve().then(async () => {
      assertCurrent(); this.detachCurrent(sessionId, 'replaced'); await this.drainRetired(sessionId); assertCurrent();
      let entry: PtyEntry | undefined, resourcesEnded = false;
      const endResources = (): void => { if (resourcesEnded) return; resourcesEnded = true; try { onDisposed?.(); } catch (error) { console.error('[pty] process disposal callback failed', error); } };
      const owner = this.createInteractive({ launch, cwd, env, assertCurrent: () => { assertCurrent(); assertPlacementCurrent?.(); },
        monitor: sessionId.startsWith('bg-')
          ? { businessLabel: '后台任务终端', role: '后台任务进程', taskId: sessionId.slice(3) }
          : { businessLabel: '终端会话', role: '终端进程', sessionId },
        spawn: bootstrap => { assertCurrent(); entry = this.spawnRaw(sessionId, bootstrap, cwd, cols, rows, endResources, { ...env, ...bootstrap.env }); entry.status = 'starting'; return entry.proc; },
        commandExited: code => { if (entry) { entry.logicalExitCode = code; entry.acceptingInput = false; } endResources(); }
      });
      this.interactiveOwners.set(sessionId, owner);
      void owner.completed.then(() => { if (this.interactiveOwners.get(sessionId) === owner) this.interactiveOwners.delete(sessionId); }, error => {
        if (error instanceof InteractivePtyCancelledError) return;
        this.retainOwner(sessionId, owner);
        if (this.interactiveOwners.get(sessionId) === owner) this.reportOwner(sessionId, owner, error);
      });
      try {
        await owner.ready; assertCurrent();
        if (!entry || this.entries.get(sessionId) !== entry || entry.status === 'exited' || entry.acceptingInput === false) throw new Error('PTY command exited before launch committed');
        entry.status = 'running'; entry.acceptingInput = true;
        const queued = this.queuedInput.get(sessionId);
        if (queued?.token === token) { this.queuedInput.delete(sessionId); for (const data of queued.chunks) entry.proc.write(data); }
        return entry.generation;
      } catch (error) {
        if (this.interactiveOwners.get(sessionId) === owner) this.interactiveOwners.delete(sessionId);
        if (this.entries.get(sessionId) === entry && entry) { this.clearPtyPending(sessionId); this.entries.delete(sessionId); this.onPtyPid?.(sessionId, null); }
        if (error instanceof InteractivePtyStartupCleanupError) { this.retainOwner(sessionId, owner); this.reportOwner(sessionId, owner, error); }
        // ready already confirms cleanup on failure; the exited-before-commit case needs an explicit barrier.
        else { try { await owner.close(); } catch (cleanup) { this.retainOwner(sessionId, owner); this.reportOwner(sessionId, owner, cleanup); throw new AggregateError([error, cleanup], 'PTY launch and cleanup failed'); } }
        throw error;
      }
    }).finally(() => { this.starts.delete(operation); if (this.queuedInput.get(sessionId)?.token === token) this.queuedInput.delete(sessionId); });
    this.starts.add(operation); return operation;
  }

  private spawnRaw(sessionId: string, launch: ResolvedLaunch, cwd: string, cols?: number, rows?: number, onDisposed?: () => void, suppliedEnv?: Record<string, string>): PtyEntry {
    if (this.entries.has(sessionId)) throw new Error('PTY already exists; close its owner before replacement');

    const size = this.resolveSize(sessionId, cols, rows);
    this.sizeBySession.set(sessionId, size);
    this.lastSize = size;

    const env = suppliedEnv ?? this.environment(sessionId, launch);

    preparePtySpawnHelper();
    const proc = pty.spawn(launch.command,
      process.platform === 'win32' && launch.windowsVerbatimArguments ? launch.args.join(' ') : launch.args, {
      name: 'xterm-256color',
      cols: size.cols,
      rows: size.rows,
      cwd,
      env,
      useConpty: true
    });
    const entry: PtyEntry = {
      proc,
      buf: createPtyChunkBuf(),
      status: 'running',
      lastOutputAt: 0,
      generation: randomUUID(),
      outputChars: 0,
      emittedChars: 0
    };
    this.entries.set(sessionId, entry);
    this.onPtyPid?.(sessionId, proc.pid);

    proc.onData((data) => {
      if (this.entries.get(sessionId) !== entry) return;
      // scrollback 必须逐 chunk 即时追加（切回会话回放依赖完整 buffer）
      appendPtyChunk(entry.buf, data);
      entry.lastOutputAt = Date.now();
      entry.outputChars += data.length;
      // buffer 饱和时 append+drop 可使 len 保持不变而内容已变，尾部缓存必须随到随失效
      this.tailCache.delete(sessionId);
      // IPC 发送按会话合流（8ms 窗口拼一条），生命周期回调保持即时（一有输出就标 working）
      this.queuePtyData(sessionId, data);
      this.emitOutput(entry, { type: 'data', data });
      this.onData?.(sessionId, data);
    });
    proc.onExit(({ exitCode: nativeExitCode }) => {
      const exitCode = entry.logicalExitCode ?? nativeExitCode;
      // Per-process resources also settle after kill/replacement, whose old UI exit is suppressed.
      try { onDisposed?.(); } catch (error) { console.error('[pty] process disposal callback failed', error); }
      entry.status = 'exited';
      entry.exitCode = exitCode;
      const cur = this.entries.get(sessionId);
      if (cur?.proc !== proc) return;
      // 尾部数据按单帧上限切片后先于 exit 送达，渲染层不丢最后一段输出且清空定时器
      try {
        this.drainPtyData(sessionId);
      } catch (error) {
        console.error('[pty] drain pending output on exit failed', sessionId, error);
      }
      this.onPtyPid?.(sessionId, null);
      disposeEntry(entry);
      this.emitOutput(entry, { type: 'exited', exitCode });
      try {
        const win = this.getWindow();
        if (win && !win.isDestroyed()) win.webContents.send('pty:exit', { sessionId, exitCode });
      } catch (error) {
        console.error('[pty] send pty:exit failed', sessionId, error);
      }
      this.onExit?.(sessionId, exitCode);
      for (const fn of this.exitListeners) {
        try {
          fn(sessionId, exitCode);
        } catch (e) {
          console.error('[pty] exit listener failed', e);
        }
      }
    });
    return entry;
  }

  write(sessionId: string, data: string): boolean {
    const entry = this.entries.get(sessionId);
    if (this.stopping || entry?.acceptingInput === false) return false;
    const queued = this.queuedInput.get(sessionId);
    if (queued && this.launchTokens.get(sessionId) === queued.token) {
      const bytes = Buffer.byteLength(data); if (queued.bytes + bytes > 65536) return false;
      queued.bytes += bytes; queued.chunks.push(data); return true;
    }
    if (!entry || entry.status !== 'running') return false;
    entry.proc.write(data);
    return true;
  }

  /** A delayed submission must never write into a replacement process with the same session ID. */
  captureWriter(sessionId: string): { write(id: string, data: string): boolean } {
    const entry = this.entries.get(sessionId);
    return { write: (id, data) => {
      if (id !== sessionId || !entry || this.entries.get(sessionId) !== entry) return false;
      return this.write(sessionId, data);
    } };
  }

  /** Stable host-owned process identity; output/idle status is not a model turn boundary. */
  desktopProcessGeneration(sessionId: string): string | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.status === 'running' && entry.acceptingInput !== false ? entry.generation : undefined;
  }

  getOutputCursor(sessionId: string): string | undefined {
    const entry = this.entries.get(sessionId);
    return entry ? `${entry.generation}:${entry.outputChars}` : undefined;
  }

  /** Attach and read the retained suffix synchronously, so no output can fall between them. */
  observeOutput(sessionId: string, listener: (event: TerminalOutputEvent) => void, after?: string) {
    const entry = this.entries.get(sessionId);
    let backlog = '';
    const retained = entry ? joinPtyChunks(entry.buf) : '';
    let prefix = retained;
    if (after !== undefined) {
      const cursor = /^([\da-f-]{36}):(\d+)$/.exec(after);
      const offset = cursor ? Number(cursor[2]) : NaN;
      if (!entry || !cursor || cursor[1] !== entry.generation) throw new Error(t('输出游标不属于当前终端进程，请重新 capture'));
      if (!Number.isSafeInteger(offset) || offset > entry.outputChars || offset < entry.outputChars - retained.length) throw new Error(t('输出游标已过期或越界，请重新 capture'));
      const split = offset - (entry.outputChars - retained.length);
      prefix = retained.slice(0, split);
      backlog = retained.slice(split);
    }
    if (!entry || entry.status !== 'running') return { running: false, backlog, prefix, exitCode: entry?.exitCode, dispose() {} };
    let listeners = this.outputListeners.get(entry);
    if (!listeners) this.outputListeners.set(entry, listeners = new Set());
    listeners.add(listener);
    return { running: true, backlog, prefix, dispose: () => {
      listeners.delete(listener);
      if (!listeners.size) this.outputListeners.delete(entry);
    } };
  }

  private emitOutput(entry: PtyEntry, event: TerminalOutputEvent): void {
    const listeners = this.outputListeners.get(entry);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try { listener(event); } catch (error) { console.error('[pty] output listener failed', error); }
    }
    if (event.type !== 'data') this.outputListeners.delete(entry);
  }

  /**
   * 始终记下尺寸（会话 starting、pty 未起也要记），
   * 否则异步 allocate 后 spawn 会落到默认 120×30，OpenCode 等 TUI 会按窄宽排版。
   */
  resize(sessionId: string, cols: number, rows: number): void {
    if (cols <= 0 || rows <= 0) return;
    const size = { cols, rows };
    this.sizeBySession.set(sessionId, size);
    this.lastSize = size;
    const entry = this.entries.get(sessionId);
    if (entry && (entry.status === 'running' || entry.status === 'starting') && entry.acceptingInput !== false) {
      try {
        entry.proc.resize(cols, rows);
      } catch {
        // 进程正在退出时 resize 可能抛错，忽略
      }
    }
  }

  /** Background commands run under a held, authenticated Job/group leader. */
  async spawnOwnedBackground(sessionId: string, launch: ResolvedLaunch, cwd: string, assertCurrent: () => void): Promise<OwnedBackgroundPty> {
    if (this.entries.has(sessionId)) throw new Error('Background PTY already exists');
    const windowsConsoleEnv = process.platform === 'win32' ? this.environment(sessionId, launch) : undefined;
    if (windowsConsoleEnv && launch.env?.ELECTRON_RUN_AS_NODE === undefined) delete windowsConsoleEnv.ELECTRON_RUN_AS_NODE;
    let captured: PtyEntry | undefined;
    const owner = await startOwnedBackgroundPty({ launch, cwd, assertCurrent, windowsConsoleEnv,
      monitor: sessionId.startsWith('bg-')
        ? { businessLabel: '后台任务终端', role: '后台任务进程', taskId: sessionId.slice(3) }
        : { businessLabel: '终端会话', role: '终端进程', sessionId },
      spawn: bootstrap => { captured = this.spawnRaw(sessionId, bootstrap, cwd); return captured.proc; },
      commandExited: code => { if (captured) captured.logicalExitCode = code; }
    });
    this.backgroundOwners.set(sessionId, owner);
    void owner.completed.then(() => { if (this.backgroundOwners.get(sessionId) === owner) this.backgroundOwners.delete(sessionId); }, () => {});
    return owner;
  }

  kill(sessionId: string): void {
    const owner = this.interactiveOwners.get(sessionId) ?? this.backgroundOwners.get(sessionId);
    void this.killAndWait(sessionId).catch(error => this.reportOwner(sessionId, owner ?? {}, error));
  }

  async killAndWait(sessionId: string, expectedGeneration?: string): Promise<void> {
    if (expectedGeneration !== undefined && this.entries.get(sessionId)?.generation !== expectedGeneration) return;
    this.launchTokens.delete(sessionId); this.queuedInput.delete(sessionId);
    this.detachCurrent(sessionId);
    await this.drainRetired(sessionId);
  }

  killAll(): void { void this.killAllAndWait().catch(error => console.error('[pty] shutdown failed', error)); }

  async killAllAndWait(): Promise<void> {
    this.stopAdmission();
    const ids = new Set([...this.entries.keys(), ...this.interactiveOwners.keys(), ...this.backgroundOwners.keys(), ...this.retiredOwners.keys()]);
    const results = await Promise.allSettled([...ids].map(id => this.killAndWait(id)));
    const starts = await Promise.allSettled([...this.starts]);
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
    for (const result of starts) if (result.status === 'rejected' && result.reason instanceof InteractivePtyStartupCleanupError) errors.push(result.reason);
    if ([...this.retiredOwners.values()].some(owners => owners.size > 0)) errors.push(new Error('Late PTY startup cleanup is unconfirmed; owner retained for retry'));
    for (const sessionId of [...new Set([...this.pendingData.keys(), ...this.flushTimers.keys()])]) {
      this.clearPtyPending(sessionId);
    }
    this.unsubscribePressureIfIdle();
    if (errors.length) throw new AggregateError(errors, 'Some PTY owners could not confirm closure');
  }

  getBuffer(sessionId: string): string | undefined {
    const entry = this.entries.get(sessionId);
    return entry ? joinPtyChunks(entry.buf) : undefined;
  }

  /** 带代际与字符游标的回填快照：渲染层重挂时结合 pty:data 区间去重，积压期间绝不重复回放 */
  getBufferSnapshot(sessionId: string): { data: string; generation: string; endOffset: number } | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry) return undefined;
    return {
      data: joinPtyChunks(entry.buf),
      generation: entry.generation,
      endOffset: entry.outputChars
    };
  }

  /**
   * 只取 buffer 尾部 maxChars 字符（从 chunk 数组尾端向前拼，避免全量 join）。
   * 生命周期检测只看尾部窗口，静默期反复轮询时配合 len 缓存零重复拼接。
   * getBuffer（渲染层回填用）保持全量不动。
   */
  getBufferTail(sessionId: string, maxChars: number): string | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry) return undefined;
    const chunks = entry.buf.chunks;
    const cached = this.tailCache.get(sessionId);
    if (cached && cached.len === entry.buf.len && cached.maxChars === maxChars) {
      return cached.tail;
    }
    const parts: string[] = [];
    let need = maxChars;
    for (let i = chunks.length - 1; i >= 0 && need > 0; i--) {
      const c = chunks[i] ?? '';
      if (c.length > need) {
        parts.push(c.slice(c.length - need));
        need = 0;
      } else {
        parts.push(c);
        need -= c.length;
      }
    }
    const tail = parts.reverse().join('');
    this.tailCache.set(sessionId, { len: entry.buf.len, maxChars, tail });
    return tail;
  }

  /** 输出 chunk 入合流队列；超 512KB 高水位对 PTY 实施 pause() 背压，按反压节奏分帧发送 */
  private queuePtyData(sessionId: string, data: string): void {
    if (!data) return;
    let queue = this.pendingData.get(sessionId);
    if (!queue) {
      queue = { chunks: [], headOffset: 0, totalChars: 0, paused: false };
      this.pendingData.set(sessionId, queue);
    }
    queue.chunks.push(data);
    queue.totalChars += data.length;
    this.ensurePressureSubscription();
    if (!queue.paused && queue.totalChars >= PTY_HIGH_WATER_CHARS) {
      this.pausePty(sessionId, queue);
    }
    if (!this.flushTimers.has(sessionId)) {
      this.schedulePtyFlush(sessionId);
    }
  }

  private ensurePressureSubscription(): void {
    if (this.offPressure) return;
    this.offPressure = subscribePressure(level => this.handlePressureChange(level));
  }

  private unsubscribePressureIfIdle(): void {
    if (this.pendingData.size > 0 || this.flushTimers.size > 0) return;
    const off = this.offPressure;
    this.offPressure = undefined;
    off?.();
  }

  private handlePressureChange(level: PressureLevel): void {
    if (this.pendingData.size === 0) {
      this.unsubscribePressureIfIdle();
      return;
    }
    if (level === 'normal') {
      // 恢复 normal：立即取消长窗口并排空一帧，剩余数据按 8ms 节拍继续平滑吐出
      for (const sessionId of [...this.pendingData.keys()]) {
        const timer = this.flushTimers.get(sessionId);
        if (timer) {
          clearTimeout(timer);
          this.flushTimers.delete(sessionId);
        }
        this.flushPtyDataStep(sessionId);
      }
      return;
    }
    // 升级至 elevated/critical：将尚未触发的合流定时器重排到新的降频窗口
    const delayMs = ptyFlushIntervalMs(level);
    for (const sessionId of [...this.flushTimers.keys()]) {
      this.schedulePtyFlush(sessionId, delayMs);
    }
  }

  private schedulePtyFlush(sessionId: string, delayMs = ptyFlushIntervalMs()): void {
    const existing = this.flushTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.flushTimers.delete(sessionId);
      this.flushPtyDataStep(sessionId);
    }, delayMs);
    timer.unref?.();
    this.flushTimers.set(sessionId, timer);
  }

  private pausePty(sessionId: string, queue: PendingPtyQueue): void {
    queue.paused = true;
    const entry = this.entries.get(sessionId);
    if (!entry || entry.status === 'exited' || entry.disposed) return;
    try {
      (entry.proc as { pause?: () => void }).pause?.();
    } catch {
      /* 进程刚好退出或平台/mock 无 pause 实现时安全降级 */
    }
  }

  private resumePty(sessionId: string, queue: PendingPtyQueue): void {
    queue.paused = false;
    const entry = this.entries.get(sessionId);
    if (!entry || entry.status === 'exited' || entry.disposed) return;
    try {
      (entry.proc as { resume?: () => void }).resume?.();
    } catch {
      /* 进程刚好退出或平台/mock 无 resume 实现时安全降级 */
    }
  }

  private sendPtyDataChunk(
    sessionId: string,
    chunk: string,
    meta?: { generation: string; startOffset: number; endOffset: number }
  ): void {
    if (!chunk) return;
    try {
      const win = this.getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('pty:data', meta ? { sessionId, data: chunk, ...meta } : { sessionId, data: chunk });
      }
    } catch (error) {
      console.error('[pty] send pty:data failed', sessionId, error);
    }
  }

  private nextChunkMeta(
    sessionId: string,
    chunkLength: number
  ): { generation: string; startOffset: number; endOffset: number } | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry) return undefined;
    const startOffset = entry.emittedChars;
    entry.emittedChars = startOffset + chunkLength;
    return { generation: entry.generation, startOffset, endOffset: entry.emittedChars };
  }

  /** 单拍推送：最多发出 MAX_PTY_PUSH_CHUNK_CHARS（64KB），剩余延后下一拍并检查低水位 resume */
  private flushPtyDataStep(sessionId: string): void {
    const queue = this.pendingData.get(sessionId);
    if (!queue || queue.totalChars <= 0) {
      this.clearPtyPending(sessionId);
      return;
    }
    const chunk = takeBoundedPtyChunk(queue, MAX_PTY_PUSH_CHUNK_CHARS);
    const meta = chunk ? this.nextChunkMeta(sessionId, chunk.length) : undefined;
    try {
      if (chunk) {
        this.sendPtyDataChunk(sessionId, chunk, meta);
      }
    } finally {
      if (queue.paused && queue.totalChars <= PTY_LOW_WATER_CHARS) {
        this.resumePty(sessionId, queue);
      }
      if (queue.totalChars > 0) {
        this.schedulePtyFlush(sessionId);
      } else {
        this.clearPtyPending(sessionId);
      }
    }
  }

  /** 进程自然退出前：清定时器并按单帧上限循环排空剩余尾部数据（绝不超 64KB/帧） */
  private drainPtyData(sessionId: string): void {
    const timer = this.flushTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.flushTimers.delete(sessionId);
    }
    const queue = this.pendingData.get(sessionId);
    this.pendingData.delete(sessionId);
    try {
      if (queue && queue.totalChars > 0) {
        while (queue.totalChars > 0) {
          const chunk = takeBoundedPtyChunk(queue, MAX_PTY_PUSH_CHUNK_CHARS);
          if (!chunk) break;
          const meta = this.nextChunkMeta(sessionId, chunk.length);
          this.sendPtyDataChunk(sessionId, chunk, meta);
        }
      }
    } finally {
      this.unsubscribePressureIfIdle();
    }
  }

  /** 终止/关闭/替换会话：清理排队定时器与待推缓冲，无泄漏 */
  private clearPtyPending(sessionId: string): void {
    const timer = this.flushTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.flushTimers.delete(sessionId);
    }
    this.pendingData.delete(sessionId);
    this.unsubscribePressureIfIdle();
  }

  /** 观测辅助：待推字符数 / 是否存在排队定时器 / 当前是否处于 pause 背压态 */
  getPendingDataChars(sessionId: string): number {
    return this.pendingData.get(sessionId)?.totalChars ?? 0;
  }

  hasPendingFlushTimer(sessionId: string): boolean {
    return this.flushTimers.has(sessionId);
  }

  isPtyPaused(sessionId: string): boolean {
    return this.pendingData.get(sessionId)?.paused === true;
  }

  /** 最近输出时间；无会话或尚未有输出时返回 0 */
  getLastOutputAt(sessionId: string): number {
    return this.entries.get(sessionId)?.lastOutputAt ?? 0;
  }

  getStatus(sessionId: string): TerminalStatus {
    return this.entries.get(sessionId)?.status ?? 'idle';
  }

  isRunning(sessionId: string): boolean {
    const entry = this.entries.get(sessionId); return entry?.status === 'running' && entry.acceptingInput !== false;
  }
}
