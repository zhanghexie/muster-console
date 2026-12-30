import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export const PROCESS_TERMINATE = 0x0001;
export const PROCESS_SET_QUOTA = 0x0100;
export const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
export const PROCESS_JOB_OPEN_ACCESS =
  PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA | PROCESS_TERMINATE;
export const PROCESS_ALL_ACCESS = 0x001fffff;
export const STILL_ACTIVE = 259;

export const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1;
export const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;

export const JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
export const JOB_OBJECT_LIMIT_PRIORITY_CLASS = 0x00000020;
export const JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
export const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
export const BELOW_NORMAL_PRIORITY_CLASS = 0x00004000;

export const DEFAULT_JOB_MAX_ACTIVE_PROCESSES = 128;
const FOUR_GIB = 4 * 1024 * 1024 * 1024;
const ONE_MIB_BIGINT = 1024n * 1024n;
const MAX_UINT32 = 0xffffffff;
const MAX_UINT32_BIGINT = 0xffffffffn;
const DEFAULT_RECLAIM_TIMEOUT_MS = 3000;
const RECLAIM_POLL_INTERVAL_MS = 20;

export type Win32Handle = bigint | number | object;

export interface NativeWindowsJobApi {
  CreateJobObjectW(securityAttributes: null, name: string | null): Win32Handle | null;
  SetInformationJobObject(job: Win32Handle, infoClass: number, info: Buffer, length: number): number;
  QueryInformationJobObject(
    job: Win32Handle,
    infoClass: number,
    info: Buffer,
    length: number,
    returnLength: null
  ): number;
  AssignProcessToJobObject(job: Win32Handle, processHandle: Win32Handle): number;
  TerminateJobObject(job: Win32Handle, exitCode: number): number;
  OpenProcess(desiredAccess: number, inheritHandle: number, pid: number): Win32Handle | null;
  GetExitCodeProcess(processHandle: Win32Handle, exitCode: Buffer): number;
  CloseHandle(handle: Win32Handle): number;
  GetLastError(): number;
}

export interface KoffiLibraryLike {
  func(
    callingConvention: string,
    name: string,
    returnType: string,
    paramTypes: string[]
  ): (...args: any[]) => any;
}

export interface KoffiLike {
  load(name: string): KoffiLibraryLike;
}

export interface WindowsJobExtendedLimits {
  limitFlags: number;
  activeProcessLimit: number;
  priorityClass: number;
  jobMemoryLimit: bigint;
}

export interface NativeWindowsJobOptions {
  api?: NativeWindowsJobApi;
  env?: NodeJS.ProcessEnv;
  arch?: string;
  totalMemoryBytes?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

let cachedApi: NativeWindowsJobApi | null | undefined;
let warnedNativeUnavailable = false;

export function is64BitWindowsArch(arch: string = process.arch): boolean {
  return arch === 'x64' || arch === 'arm64';
}

function isNullHandle(handle: Win32Handle | null | undefined): handle is null | undefined {
  return handle === null || handle === undefined || handle === 0 || handle === 0n;
}

function isDisabledEnvValue(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '0' || normalized === 'off' || normalized === 'false' || normalized === 'unlimited';
}

function parsePositiveIntEnv(raw: string | undefined, max: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) return null;
  return parsed;
}

export function resolveWindowsJobLimits(options?: {
  env?: NodeJS.ProcessEnv;
  totalMemoryBytes?: number;
  is64Bit?: boolean;
}): WindowsJobExtendedLimits {
  const env = options?.env ?? process.env;
  const totalMemoryBytes = options?.totalMemoryBytes ?? os.totalmem();
  const is64Bit = options?.is64Bit ?? is64BitWindowsArch(process.arch);

  let limitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  let priorityClass = 0;
  let activeProcessLimit = 0;
  let jobMemoryLimit = 0n;

  if (env.MUSTER_JOB_PRIORITY?.trim().toLowerCase() !== 'normal') {
    limitFlags |= JOB_OBJECT_LIMIT_PRIORITY_CLASS;
    priorityClass = BELOW_NORMAL_PRIORITY_CLASS;
  }

  if (!isDisabledEnvValue(env.MUSTER_JOB_MAX_PROCESSES)) {
    const configuredMaxProcesses = parsePositiveIntEnv(env.MUSTER_JOB_MAX_PROCESSES, MAX_UINT32);
    activeProcessLimit = configuredMaxProcesses ?? DEFAULT_JOB_MAX_ACTIVE_PROCESSES;
    limitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
  }

  if (!isDisabledEnvValue(env.MUSTER_JOB_MAX_MEMORY_MB)) {
    const configuredMb = parsePositiveIntEnv(env.MUSTER_JOB_MAX_MEMORY_MB, Number.MAX_SAFE_INTEGER);
    const desiredBytes = configuredMb !== null
      ? BigInt(configuredMb) * ONE_MIB_BIGINT
      : BigInt(Math.max(FOUR_GIB, Math.floor(totalMemoryBytes * 0.5)));
    if (desiredBytes > 0n && (is64Bit || desiredBytes <= MAX_UINT32_BIGINT)) {
      limitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
      jobMemoryLimit = desiredBytes;
    }
  }

  return { limitFlags, activeProcessLimit, priorityClass, jobMemoryLimit };
}

export function encodeExtendedLimitInfo(limits: WindowsJobExtendedLimits, is64Bit: boolean): Buffer {
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION: 144 bytes on x64/arm64, 112 bytes on x86.
  const buffer = Buffer.alloc(is64Bit ? 144 : 112);
  buffer.writeUInt32LE(limits.limitFlags >>> 0, 16);
  if ((limits.limitFlags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS) !== 0) {
    buffer.writeUInt32LE(limits.activeProcessLimit >>> 0, is64Bit ? 40 : 28);
  }
  if ((limits.limitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) !== 0) {
    buffer.writeUInt32LE(limits.priorityClass >>> 0, is64Bit ? 56 : 36);
  }
  if ((limits.limitFlags & JOB_OBJECT_LIMIT_JOB_MEMORY) !== 0) {
    if (is64Bit) buffer.writeBigUInt64LE(limits.jobMemoryLimit, 120);
    else buffer.writeUInt32LE(Number(limits.jobMemoryLimit), 100);
  }
  return buffer;
}

export function decodeExtendedLimitInfo(buffer: Buffer, is64Bit: boolean): WindowsJobExtendedLimits {
  return {
    limitFlags: buffer.readUInt32LE(16),
    activeProcessLimit: buffer.readUInt32LE(is64Bit ? 40 : 28),
    priorityClass: buffer.readUInt32LE(is64Bit ? 56 : 36),
    jobMemoryLimit: is64Bit ? buffer.readBigUInt64LE(120) : BigInt(buffer.readUInt32LE(100))
  };
}

export function buildLimitFallbackChain(desired: WindowsJobExtendedLimits): WindowsJobExtendedLimits[] {
  const candidates: WindowsJobExtendedLimits[] = [desired];
  const hasResourceLimits =
    (desired.limitFlags & (JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY)) !== 0;
  const hasPriority = (desired.limitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) !== 0;

  if (hasResourceLimits) {
    candidates.push({
      limitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | (hasPriority ? JOB_OBJECT_LIMIT_PRIORITY_CLASS : 0),
      activeProcessLimit: 0,
      priorityClass: hasPriority ? desired.priorityClass : 0,
      jobMemoryLimit: 0n
    });
  }
  if (hasPriority) {
    candidates.push({
      limitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
      activeProcessLimit: 0,
      priorityClass: 0,
      jobMemoryLimit: 0n
    });
  }
  return candidates;
}

/**
 * Lazily bind kernel32 Job Object functions via koffi on Windows only.
 * Never loads kernel32.dll on macOS/Linux. Logs at most one warning and returns
 * null when koffi or kernel32 is unavailable so WindowsJob can fall back cleanly.
 */
export function tryLoadNativeWindowsJobApi(options?: {
  platform?: NodeJS.Platform;
  loadKoffi?: () => KoffiLike;
  warn?: (message: string) => void;
}): NativeWindowsJobApi | null {
  const custom = options !== undefined;
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32') return null;
  if (!custom && cachedApi !== undefined) return cachedApi;
  try {
    const koffi = options?.loadKoffi
      ? options.loadKoffi()
      : (typeof require === 'function'
          ? (require('koffi') as KoffiLike)
          : (createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json'))('koffi') as KoffiLike));
    const kernel32 = koffi.load('kernel32.dll');
    const api: NativeWindowsJobApi = {
      CreateJobObjectW: kernel32.func('__stdcall', 'CreateJobObjectW', 'void *', ['void *', 'str16']),
      SetInformationJobObject: kernel32.func('__stdcall', 'SetInformationJobObject', 'int', ['void *', 'int', 'void *', 'uint32']),
      QueryInformationJobObject: kernel32.func('__stdcall', 'QueryInformationJobObject', 'int', ['void *', 'int', 'void *', 'uint32', 'void *']),
      AssignProcessToJobObject: kernel32.func('__stdcall', 'AssignProcessToJobObject', 'int', ['void *', 'void *']),
      TerminateJobObject: kernel32.func('__stdcall', 'TerminateJobObject', 'int', ['void *', 'uint32']),
      OpenProcess: kernel32.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'int', 'uint32']),
      GetExitCodeProcess: kernel32.func('__stdcall', 'GetExitCodeProcess', 'int', ['void *', 'void *']),
      CloseHandle: kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']),
      GetLastError: kernel32.func('__stdcall', 'GetLastError', 'uint32', [])
    };
    if (!custom) cachedApi = api;
    return api;
  } catch (error) {
    const message = `[windowsJob] Native koffi Win32 Job API unavailable; falling back to PowerShell guardian: ${error instanceof Error ? error.message : String(error)}`;
    if (!custom) {
      cachedApi = null;
      if (!warnedNativeUnavailable) {
        warnedNativeUnavailable = true;
        console.warn(message);
      }
    } else {
      (options.warn ?? console.warn)(message);
    }
    return null;
  }
}

export class NativeWindowsJob {
  private readonly api: NativeWindowsJobApi;
  private readonly env: NodeJS.ProcessEnv;
  private readonly is64Bit: boolean;
  private readonly totalMemoryBytes?: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private jobHandle: Win32Handle | null = null;
  private procHandle: Win32Handle | null = null;
  private opened = false;
  private closed = false;
  private appliedLimits?: WindowsJobExtendedLimits;

  constructor(options: NativeWindowsJobOptions = {}) {
    const api = options.api ?? tryLoadNativeWindowsJobApi();
    if (!api) throw new Error('Native Win32 Job API is unavailable on this platform');
    this.api = api;
    this.env = options.env ?? process.env;
    this.is64Bit = is64BitWindowsArch(options.arch ?? process.arch);
    this.totalMemoryBytes = options.totalMemoryBytes;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /** Pin the target process handle immediately and verify it is still alive before Job creation. */
  open(pid: number): void {
    if (this.opened || this.closed) throw new Error('Native Windows Job handle cannot be reopened');
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_UINT32) {
      throw new Error(`Invalid Windows worker PID: ${pid}`);
    }
    const proc = this.openProcessHandle(pid);
    let job: Win32Handle | null = null;
    try {
      const exitCode = this.readExitCode(proc);
      if (exitCode !== STILL_ACTIVE) {
        throw new Error(`Worker exited before Job open (exit code ${exitCode})`);
      }
      job = this.api.CreateJobObjectW(null, null);
      if (isNullHandle(job)) {
        throw new Error(`CreateJobObjectW failed (Win32 error ${this.api.GetLastError()})`);
      }
      this.appliedLimits = this.configureJobLimits(job);
      this.procHandle = proc;
      this.jobHandle = job;
      this.opened = true;
    } catch (error) {
      if (!isNullHandle(job)) this.safeCloseHandle(job);
      this.safeCloseHandle(proc);
      this.closed = true;
      throw error;
    }
  }

  /** Confirm the pinned process is still active and assign it to the Job Object. */
  assign(): void {
    if (this.closed || !this.opened || isNullHandle(this.jobHandle) || isNullHandle(this.procHandle)) {
      throw new Error('Native Windows Job handle is not open for assignment');
    }
    const exitCode = this.readExitCode(this.procHandle);
    if (exitCode !== STILL_ACTIVE) {
      throw new Error('Worker exited before Job assignment');
    }
    const assigned = this.api.AssignProcessToJobObject(this.jobHandle, this.procHandle);
    if (!assigned) {
      throw new Error(`AssignProcessToJobObject failed (Win32 error ${this.api.GetLastError()})`);
    }
  }

  /** Terminate every process in the Job, wait for ActiveProcesses === 0, then close handles. */
  async reclaim(timeoutMs: number = DEFAULT_RECLAIM_TIMEOUT_MS): Promise<void> {
    if (this.closed) return;
    if (!this.opened || isNullHandle(this.jobHandle)) {
      throw new Error('Native Windows Job is not open for reclamation');
    }
    const terminated = this.api.TerminateJobObject(this.jobHandle, 1);
    if (!terminated) {
      throw new Error(`TerminateJobObject failed (Win32 error ${this.api.GetLastError()})`);
    }
    const deadline = this.now() + Math.max(0, timeoutMs);
    while (this.queryActiveProcesses() !== 0) {
      if (this.now() >= deadline) {
        throw new Error('Job still contains active processes');
      }
      await this.sleep(RECLAIM_POLL_INTERVAL_MS);
    }
    this.release();
  }

  /** Release kernel handles idempotently without double-closing. */
  release(): void {
    this.closed = true;
    const proc = this.procHandle;
    const job = this.jobHandle;
    this.procHandle = null;
    this.jobHandle = null;
    if (!isNullHandle(proc)) this.safeCloseHandle(proc);
    if (!isNullHandle(job)) this.safeCloseHandle(job);
  }

  isClosed(): boolean {
    return this.closed;
  }

  getAppliedLimits(): WindowsJobExtendedLimits | undefined {
    return this.appliedLimits;
  }

  queryActiveProcesses(): number {
    if (this.closed || isNullHandle(this.jobHandle)) {
      throw new Error('Native Windows Job handle is closed');
    }
    const accounting = Buffer.alloc(48);
    const ok = this.api.QueryInformationJobObject(
      this.jobHandle,
      JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
      accounting,
      accounting.length,
      null
    );
    if (!ok) {
      throw new Error(`QueryInformationJobObject(BasicAccounting) failed (Win32 error ${this.api.GetLastError()})`);
    }
    return accounting.readUInt32LE(40);
  }

  queryExtendedLimits(): WindowsJobExtendedLimits {
    if (this.closed || isNullHandle(this.jobHandle)) {
      throw new Error('Native Windows Job handle is closed');
    }
    const buffer = Buffer.alloc(this.is64Bit ? 144 : 112);
    const ok = this.api.QueryInformationJobObject(
      this.jobHandle,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      buffer,
      buffer.length,
      null
    );
    if (!ok) {
      throw new Error(`QueryInformationJobObject(ExtendedLimit) failed (Win32 error ${this.api.GetLastError()})`);
    }
    return decodeExtendedLimitInfo(buffer, this.is64Bit);
  }

  private openProcessHandle(pid: number): Win32Handle {
    const primary = this.api.OpenProcess(PROCESS_JOB_OPEN_ACCESS, 0, pid);
    if (!isNullHandle(primary)) return primary;
    const primaryError = this.api.GetLastError();
    const fallback = this.api.OpenProcess(PROCESS_ALL_ACCESS, 0, pid);
    if (!isNullHandle(fallback)) return fallback;
    throw new Error(`OpenProcess(${pid}) failed (Win32 error ${primaryError})`);
  }

  private readExitCode(proc: Win32Handle): number {
    const exitCodeBuffer = Buffer.alloc(4);
    const ok = this.api.GetExitCodeProcess(proc, exitCodeBuffer);
    if (!ok) {
      throw new Error(`GetExitCodeProcess failed (Win32 error ${this.api.GetLastError()})`);
    }
    return exitCodeBuffer.readUInt32LE(0);
  }

  private configureJobLimits(job: Win32Handle): WindowsJobExtendedLimits {
    const desired = resolveWindowsJobLimits({
      env: this.env,
      totalMemoryBytes: this.totalMemoryBytes,
      is64Bit: this.is64Bit
    });
    const candidates = buildLimitFallbackChain(desired);
    let lastError = 0;
    for (const candidate of candidates) {
      const payload = encodeExtendedLimitInfo(candidate, this.is64Bit);
      if (this.api.SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, payload, payload.length)) {
        return candidate;
      }
      lastError = this.api.GetLastError();
    }
    throw new Error(`SetInformationJobObject failed (Win32 error ${lastError})`);
  }

  private safeCloseHandle(handle: Win32Handle): void {
    try {
      this.api.CloseHandle(handle);
    } catch {
      // Best-effort kernel handle release; never mask an earlier failure.
    }
  }
}
