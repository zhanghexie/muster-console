import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import {
  formatMainLogLine,
  MAIN_LOG_MAX_BYTES,
  MAIN_LOG_NAME,
  type MainLogLevel
} from '../../shared/mainLog';
import { rotateIfNeeded } from '../../shared/rendererErrorLog';

export const MAIN_LOG_STORM_WINDOW_MS = 100;
export const MAIN_LOG_STORM_THRESHOLD = 20;
export const MAIN_LOG_QUEUE_MAX_LINES = 2000;
export const MAIN_LOG_QUEUE_MAX_BYTES = 512 * 1024;

const HEAD_KEEP_LINES = 200;
const HEAD_KEEP_BYTES = 128 * 1024;
const DEFAULT_ASYNC_FLUSH_DELAY_MS = 16;

const FATAL_LOG_MARKER =
  /\[fatal\]|\[renderer gone\]|\[child gone\]|\[hang\]|\buncaughtException\b|\bunhandledRejection\b/i;

/**
 * 仅主进程显式致命/崩溃标记允许无条件同步旁路落盘。
 * 渲染层转发（`[renderer console]`）绝不允许借消息正文伪造致命标记绕过风暴限流。
 */
export function isFatalLogMessage(message: string): boolean {
  if (message.startsWith('[renderer console]')) return false;
  return FATAL_LOG_MARKER.test(message);
}

interface QueuedLogLine {
  text: string;
  bytes: number;
}

interface InFlightFlush {
  token: number;
  chunk: string;
  appendStarted: boolean;
  committed: boolean;
  promise: Promise<void>;
}

interface FileLogState {
  file: string;
  maxBytes: number;
  flushDelayMs: number;
  recentTimestamps: number[];
  recentHead: number;
  head: QueuedLogLine[];
  headBytes: number;
  tail: QueuedLogLine[];
  tailHead: number;
  queueBytes: number;
  droppedLines: number;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: InFlightFlush | null;
  flushToken: number;
}

const fileStates = new Map<string, FileLogState>();

function logFilePath(userDataDir: string, filename: string): string {
  return path.join(userDataStorage(userDataDir).resolve('app', 'logs'), filename);
}

export function mainLogPath(userDataDir: string): string {
  return logFilePath(userDataDir, MAIN_LOG_NAME);
}

function writeLogChunkSync(file: string, chunk: string, maxBytes: number): void {
  if (!chunk) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  rotateIfNeeded(
    () => fs.statSync(file).size,
    () => {
      const old = `${file}.old`;
      try {
        fs.unlinkSync(old);
      } catch {
        /* 无旧文件 */
      }
      fs.renameSync(file, old);
    },
    maxBytes
  );
  fs.appendFileSync(file, chunk, 'utf8');
}

function getOrCreateFileState(file: string, maxBytes: number, flushDelayMs: number): FileLogState {
  const existing = fileStates.get(file);
  if (existing) {
    existing.maxBytes = maxBytes;
    existing.flushDelayMs = flushDelayMs;
    return existing;
  }
  const created: FileLogState = {
    file,
    maxBytes,
    flushDelayMs,
    recentTimestamps: [],
    recentHead: 0,
    head: [],
    headBytes: 0,
    tail: [],
    tailHead: 0,
    queueBytes: 0,
    droppedLines: 0,
    timer: null,
    inFlight: null,
    flushToken: 0
  };
  fileStates.set(file, created);
  return created;
}

function queuedLineCount(state: FileLogState): number {
  return state.head.length + (state.tail.length - state.tailHead);
}

function hasQueuedData(state: FileLogState): boolean {
  return state.head.length > 0 || state.tail.length > state.tailHead || state.droppedLines > 0;
}

function hasPendingAsync(state: FileLogState): boolean {
  return state.inFlight !== null || state.timer !== null || hasQueuedData(state);
}

function recordWindowHit(state: FileLogState, now: number): number {
  const cutoff = now - MAIN_LOG_STORM_WINDOW_MS;
  while (state.recentHead < state.recentTimestamps.length && state.recentTimestamps[state.recentHead]! < cutoff) {
    state.recentHead++;
  }
  state.recentTimestamps.push(now);
  const maxKept = MAIN_LOG_STORM_THRESHOLD + 1;
  if (state.recentTimestamps.length - state.recentHead > maxKept) {
    state.recentHead = state.recentTimestamps.length - maxKept;
  }
  if (state.recentHead > 64 && state.recentHead * 2 >= state.recentTimestamps.length) {
    state.recentTimestamps = state.recentTimestamps.slice(state.recentHead);
    state.recentHead = 0;
  }
  return state.recentTimestamps.length - state.recentHead;
}

function enqueueLine(state: FileLogState, line: string): void {
  const text = `${line}\n`;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (
    state.droppedLines === 0 &&
    state.tail.length === state.tailHead &&
    state.head.length < HEAD_KEEP_LINES &&
    state.queueBytes + bytes <= HEAD_KEEP_BYTES
  ) {
    state.head.push({ text, bytes });
    state.headBytes += bytes;
    state.queueBytes += bytes;
    return;
  }
  if (bytes > MAIN_LOG_QUEUE_MAX_BYTES || state.headBytes + bytes > MAIN_LOG_QUEUE_MAX_BYTES) {
    state.droppedLines++;
    return;
  }
  while (
    state.tailHead < state.tail.length &&
    (queuedLineCount(state) >= MAIN_LOG_QUEUE_MAX_LINES || state.queueBytes + bytes > MAIN_LOG_QUEUE_MAX_BYTES)
  ) {
    const evicted = state.tail[state.tailHead++]!;
    state.queueBytes -= evicted.bytes;
    state.droppedLines++;
  }
  if (state.tailHead >= 256 && state.tailHead * 2 >= state.tail.length) {
    state.tail = state.tail.slice(state.tailHead);
    state.tailHead = 0;
  }
  if (queuedLineCount(state) < MAIN_LOG_QUEUE_MAX_LINES && state.queueBytes + bytes <= MAIN_LOG_QUEUE_MAX_BYTES) {
    state.tail.push({ text, bytes });
    state.queueBytes += bytes;
  } else {
    state.droppedLines++;
  }
}

function takeBufferedChunk(state: FileLogState): string {
  if (!hasQueuedData(state)) return '';
  const parts: string[] = [];
  for (const item of state.head) parts.push(item.text);
  if (state.droppedLines > 0) {
    parts.push(`${formatMainLogLine(Date.now(), 'warn', `[main-log] dropped ${state.droppedLines} lines during log storm`)}\n`);
  }
  for (let i = state.tailHead; i < state.tail.length; i++) {
    parts.push(state.tail[i]!.text);
  }
  state.head = [];
  state.headBytes = 0;
  state.tail = [];
  state.tailHead = 0;
  state.queueBytes = 0;
  state.droppedLines = 0;
  return parts.join('');
}

function scheduleAsyncFlush(state: FileLogState): void {
  if (state.timer || state.inFlight || !hasQueuedData(state)) return;
  const timer = setTimeout(() => {
    if (state.timer === timer) state.timer = null;
    startAsyncFlush(state);
  }, state.flushDelayMs);
  timer.unref?.();
  state.timer = timer;
}

function startAsyncFlush(state: FileLogState): InFlightFlush | null {
  if (state.inFlight) return state.inFlight;
  const chunk = takeBufferedChunk(state);
  if (!chunk) return null;
  const token = ++state.flushToken;
  const inFlight: InFlightFlush = {
    token,
    chunk,
    appendStarted: false,
    committed: false,
    promise: Promise.resolve()
  };
  state.inFlight = inFlight;
  inFlight.promise = (async () => {
    try {
      await fs.promises.mkdir(path.dirname(state.file), { recursive: true });
      if (state.flushToken !== token) return;
      try {
        const st = await fs.promises.stat(state.file);
        if (state.flushToken !== token) return;
        if (st.size >= state.maxBytes) {
          const old = `${state.file}.old`;
          try {
            await fs.promises.unlink(old);
          } catch {
            /* 无旧文件 */
          }
          if (state.flushToken !== token) return;
          await fs.promises.rename(state.file, old);
        }
      } catch {
        /* 无文件或 stat 失败：直接追加 */
      }
      if (state.flushToken !== token) return;
      inFlight.appendStarted = true;
      await fs.promises.appendFile(state.file, chunk, 'utf8');
      inFlight.committed = true;
    } catch {
      /* 日志失败静默：不能因为写日志把业务打断 */
    } finally {
      if (state.inFlight === inFlight) state.inFlight = null;
      if (hasQueuedData(state)) scheduleAsyncFlush(state);
    }
  })();
  return inFlight;
}

function drainFileSync(state: FileLogState, maxBytes = state.maxBytes): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  let prefix = '';
  if (state.inFlight && !state.inFlight.appendStarted && !state.inFlight.committed) {
    state.flushToken++;
    prefix = state.inFlight.chunk;
    state.inFlight = null;
  }
  const queued = takeBufferedChunk(state);
  const combined = prefix + queued;
  if (!combined) return;
  try {
    writeLogChunkSync(state.file, combined, maxBytes);
  } catch {
    /* 日志失败静默 */
  }
}

async function flushStateAsync(state: FileLogState): Promise<void> {
  try {
    while (true) {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      if (state.inFlight) {
        await state.inFlight.promise;
        continue;
      }
      if (!hasQueuedData(state)) break;
      const started = startAsyncFlush(state);
      if (started) {
        await started.promise;
      } else {
        break;
      }
    }
  } catch {
    /* 日志失败静默 */
  }
}

/**
 * 异步日志退出屏障：严格等待在途异步写入彻底完成，再按 FIFO 顺序冲刷剩余待写队列。
 * 传入 userDataDir 时仅刷盘该目录对应的 main.log；省略则刷盘全部已登记日志文件。
 */
export async function flushMainLog(userDataDir?: string): Promise<void> {
  try {
    if (userDataDir !== undefined) {
      const state = fileStates.get(mainLogPath(userDataDir));
      if (state) await flushStateAsync(state);
      return;
    }
    await Promise.all([...fileStates.values()].map((state) => flushStateAsync(state)));
  } catch {
    /* 日志失败静默 */
  }
}

/**
 * 同步排干挂起的异步日志缓冲（供退出最终同步兜底及无在途写入时的保序落盘调用）。
 * 仅同步写出尚未进入 OS 的待写内容（未进入 appendFile 的批次 + 待写队列）。
 * 传入 userDataDir 时仅刷盘该目录对应的 main.log；省略则刷盘全部已登记日志文件。
 */
export function flushMainLogSync(userDataDir?: string): void {
  try {
    if (userDataDir !== undefined) {
      const state = fileStates.get(mainLogPath(userDataDir));
      if (state) drainFileSync(state);
      return;
    }
    for (const state of fileStates.values()) {
      drainFileSync(state);
    }
  } catch {
    /* 日志失败静默 */
  }
}

/**
 * 通用结构化日志文件同步落盘与轮转工具（如 main.log / hang.log）。
 * 若该文件无已进入 OS 的在途异步批次，则先同步排干队列保序；
 * 若存在已进入 OS 且未提交的在途异步批次，仅将本条紧急日志走同步旁路写出，
 * 不把待写普通日志插队到未提交异步批前面破坏顺序。
 * 自身失败静默——日志故障不能反过来影响业务。
 */
export function appendStructuredLogFile(
  userDataDir: string,
  filename: string,
  line: string,
  maxBytes = MAIN_LOG_MAX_BYTES
): void {
  try {
    const file = logFilePath(userDataDir, filename);
    const state = fileStates.get(file);
    if (state && !(state.inFlight && state.inFlight.appendStarted && !state.inFlight.committed)) {
      drainFileSync(state, maxBytes);
    }
    writeLogChunkSync(file, line.endsWith('\n') ? line : `${line}\n`, maxBytes);
  } catch {
    /* 日志失败静默：不能因为写日志把业务打断 */
  }
}

/**
 * 追加一行主进程日志。显式调用（崩溃/死因/致命异常黑匣子）始终同步落盘。
 * 自身失败必须静默——日志故障不能反过来影响业务。
 */
export function appendMainLog(
  userDataDir: string,
  level: MainLogLevel,
  message: string,
  maxBytes = MAIN_LOG_MAX_BYTES
): void {
  appendStructuredLogFile(userDataDir, MAIN_LOG_NAME, formatMainLogLine(Date.now(), level, message), maxBytes);
}

function appendCapturedMainLog(
  userDataDir: string,
  level: MainLogLevel,
  message: string,
  maxBytes: number,
  flushDelayMs: number
): void {
  if (level === 'error' && isFatalLogMessage(message)) {
    appendMainLog(userDataDir, level, message, maxBytes);
    return;
  }
  try {
    const file = mainLogPath(userDataDir);
    const state = getOrCreateFileState(file, maxBytes, flushDelayMs);
    const now = Date.now();
    const formatted = formatMainLogLine(now, level, message);
    const windowHits = recordWindowHit(state, now);
    if (windowHits <= MAIN_LOG_STORM_THRESHOLD && !hasPendingAsync(state)) {
      writeLogChunkSync(file, `${formatted}\n`, maxBytes);
      return;
    }
    enqueueLine(state, formatted);
    scheduleAsyncFlush(state);
  } catch {
    /* 日志失败静默：不能因为写日志把业务打断 */
  }
}

/** console 参数 → 单行文本（util.format 同 console.log 语义：占位符展开 + inspect） */
export function formatConsoleArgs(args: readonly unknown[]): string {
  return util
    .format(...args)
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n');
}

/**
 * 接管主进程 console.*：先写文件再走原实现（stdout 在 dev 终端仍可见）。
 * 必须在 setupDevSandbox() 之后调用——userData 已重定向，沙盒日志落沙盒。
 * 分级混合写入：
 * - 带明确致命/崩溃标记的 error（如 [fatal]/[renderer gone]/[child gone]/uncaughtException/unhandledRejection）
 *   始终即时同步落盘；
 * - 其余全部级别（含普通 console.error 与 [renderer console]）在正常速率（100ms 窗口内 <= 20 行且无在途/排队缓冲）
 *   同步落盘；突发超过阈值或存在在途异步写时自动切入严格串行的有界异步批写队列（512KB / 2000 行），避免卡死主进程。
 */
export function installMainConsoleCapture(
  userDataDir: string,
  options: { maxBytes?: number; flushDelayMs?: number } = {}
): void {
  const maxBytes = options.maxBytes ?? MAIN_LOG_MAX_BYTES;
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_ASYNC_FLUSH_DELAY_MS;
  const originals: Record<MainLogLevel, (...args: unknown[]) => void> = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console)
  };
  for (const level of Object.keys(originals) as MainLogLevel[]) {
    console[level] = (...args: unknown[]) => {
      appendCapturedMainLog(userDataDir, level, formatConsoleArgs(args), maxBytes, flushDelayMs);
      originals[level](...args);
    };
  }
}
