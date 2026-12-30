import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import {
  NativeWindowsJob,
  tryLoadNativeWindowsJobApi,
  type WindowsJobExtendedLimits
} from './nativeWindowsJob';

type Pending = { resolve: () => void; reject: (error: Error) => void };
type Phase = 'opening' | 'opened' | 'assigning' | 'ready' | 'reclaiming' | 'released' | 'failed';
const PROTOCOL_MARKER = '# MUSTER_WINDOWS_JOB_PROTOCOL=opened-challenge-v1';
/**
 * Normalized SHA-256 (UTF-8 without BOM, LF line endings) of the built-in
 * src/main/agentSession/drivers/codex/worker/windows-job.ps1 script.
 * Only scripts matching both basename and this digest bypass powershell.exe
 * via the native koffi Win32 Job Object; custom/fault-injection scripts always
 * run through the PowerShell guardian path.
 */
export const STANDARD_WINDOWS_JOB_SCRIPT_SHA256 =
  '0da2b76790c41c2a91433bf8ca6dd98eba8894d927ada79ef26915f29f4eb9cc';

function readValidatedWindowsJobScript(script: string): string {
  try {
    if (fs.statSync(script).size > 128 * 1024) throw new Error('文件超出大小限制');
    const normalized = fs.readFileSync(script, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const firstLine = normalized.split('\n', 1)[0];
    if (firstLine !== PROTOCOL_MARKER) throw new Error('协议版本不匹配');
    return normalized;
  } catch (error) {
    throw new Error(`Windows 进程守护文件不可用或版本不匹配，请重新构建或安装工作台：${(error as Error).message}`);
  }
}

/** Reject a stale packaged guardian before execution. */
export function assertWindowsJobProtocol(script: string): void {
  readValidatedWindowsJobScript(script);
}

export function isStandardWindowsJobScript(script: string, normalizedContent?: string): boolean {
  if (path.basename(script).toLowerCase() !== 'windows-job.ps1') return false;
  const content = normalizedContent ?? fs.readFileSync(script, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const digest = createHash('sha256').update(content, 'utf8').digest('hex');
  return digest === STANDARD_WINDOWS_JOB_SCRIPT_SHA256;
}

/**
 * The guardian first opens a process handle without assigning it to a Job.
 * The owner must prove that handle's PID is still its original child before
 * calling assign(); abandoning before assign never acts on that handle.
 */
export class WindowsJob {
  readonly opened: Promise<void>;
  readonly ready: Promise<void>;
  readonly mode: 'native' | 'powershell';
  private openedPending!: Pending;
  private readyPending!: Pending;
  private reclaimPending?: Pending;
  private phase: Phase = 'opening';
  private failure?: Error;
  private reclaiming?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly guardian?: ChildProcessWithoutNullStreams;
  private readonly nativeJob?: NativeWindowsJob;
  private resolveNativeExited?: () => void;
  private readonly exited: Promise<void>;

  constructor(script: string, pid: number) {
    const normalizedContent = readValidatedWindowsJobScript(script);
    this.opened = new Promise((resolve, reject) => { this.openedPending = { resolve, reject }; });
    this.ready = new Promise((resolve, reject) => { this.readyPending = { resolve, reject }; });
    void this.opened.catch(() => {});
    void this.ready.catch(() => {});

    const preferNative =
      process.platform === 'win32' &&
      process.env.MUSTER_WINDOWS_JOB_MODE?.trim().toLowerCase() !== 'powershell' &&
      isStandardWindowsJobScript(script, normalizedContent);
    const nativeApi = preferNative ? tryLoadNativeWindowsJobApi() : null;

    if (nativeApi) {
      this.mode = 'native';
      this.exited = new Promise(resolve => { this.resolveNativeExited = resolve; });
      const nativeJob = new NativeWindowsJob({ api: nativeApi });
      this.nativeJob = nativeJob;
      try {
        nativeJob.open(pid);
        this.phase = 'opened';
        this.openedPending.resolve();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }

    this.mode = 'powershell';
    const guardian = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-WorkerPid', String(pid)],
      { windowsHide: true, stdio: 'pipe' }
    );
    this.guardian = guardian;
    this.exited = new Promise(resolve => {
      guardian.once('exit', () => resolve());
      // A failed spawn has no exit event and no guardian process to wait for.
      guardian.once('error', () => { if (!guardian.pid) resolve(); });
    });
    this.timer = setTimeout(() => this.fail(new Error('Windows Job handle open timed out')), 10_000);
    let stderr = '';
    guardian.stderr.on('data', b => { stderr = (stderr + b.toString()).slice(-2000); });
    const lines = createInterface({ input: guardian.stdout });
    lines.on('line', line => {
      let message: { type?: unknown; message?: unknown };
      try { message = JSON.parse(line) as { type?: unknown; message?: unknown }; }
      catch { this.fail(new Error('Invalid Windows Job response')); return; }
      if (message.type === 'opened' && this.phase === 'opening') {
        this.clearTimer(); this.phase = 'opened'; this.openedPending.resolve(); return;
      }
      if (message.type === 'ready' && this.phase === 'assigning') {
        this.clearTimer(); this.phase = 'ready'; this.readyPending.resolve(); return;
      }
      if (message.type === 'released' && this.phase === 'reclaiming') {
        this.phase = 'released'; this.reclaimPending?.resolve(); this.reclaimPending = undefined; return;
      }
      if (message.type === 'failure') {
        const error = new Error(typeof message.message === 'string' ? message.message : 'Windows Job operation failed');
        if (this.phase === 'reclaiming') {
          this.phase = 'ready'; this.reclaimPending?.reject(error); this.reclaimPending = undefined;
        } else this.fail(error);
        return;
      }
      this.fail(new Error('Unexpected Windows Job response'));
    });
    guardian.stdin.on('error', error => this.fail(error));
    guardian.on('error', error => this.fail(error));
    guardian.on('exit', () => this.fail(new Error(`Windows Job guardian exited without release confirmation: ${stderr}`)));
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fail(error: Error): void {
    if (this.phase === 'released' || this.phase === 'failed') return;
    this.failure = error;
    this.phase = 'failed';
    this.clearTimer();
    if (this.nativeJob) {
      this.nativeJob.release();
      this.resolveNativeExited?.();
    }
    this.openedPending.reject(error);
    this.readyPending.reject(error);
    this.reclaimPending?.reject(error);
    this.reclaimPending = undefined;
  }

  /** Call only after the original child responded to the owner's fresh nonce. */
  assign(): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.phase !== 'opened') return Promise.reject(new Error('Windows Job handle is not awaiting assignment'));
    this.phase = 'assigning';
    if (this.nativeJob) {
      try {
        this.nativeJob.assign();
        this.phase = 'ready';
        this.readyPending.resolve();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
      return this.ready;
    }
    this.timer = setTimeout(() => this.fail(new Error('Windows Job assignment timed out')), 10_000);
    try { this.guardian!.stdin.write('assign\n', error => { if (error) this.fail(error); }); }
    catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
    return this.ready;
  }

  reclaim(): Promise<void> {
    if (this.reclaiming) return this.reclaiming;
    if (this.phase === 'released') return Promise.resolve();
    if (this.failure) return Promise.reject(this.failure);
    if (this.phase !== 'ready') return Promise.reject(new Error('Windows Job is not ready for reclamation'));
    this.phase = 'reclaiming';
    const attempt = this.nativeJob
      ? this.reclaimNative()
      : this.reclaimPowerShell();
    this.reclaiming = attempt;
    void attempt.then(
      () => { if (this.reclaiming === attempt) this.reclaiming = undefined; },
      () => { if (this.reclaiming === attempt) this.reclaiming = undefined; }
    );
    return attempt;
  }

  private async reclaimNative(): Promise<void> {
    try {
      await this.nativeJob!.reclaim();
      this.phase = 'released';
      this.resolveNativeExited?.();
    } catch (error) {
      if (this.phase === 'reclaiming') this.phase = 'ready';
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  private async reclaimPowerShell(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.reclaimPending = { resolve, reject };
      try { this.guardian!.stdin.write('reclaim\n', error => { if (error) this.fail(error); }); }
      catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
    });
    await this.exited;
  }

  abandon(): void {
    if (this.nativeJob) {
      this.nativeJob.release();
      this.resolveNativeExited?.();
      if (this.phase !== 'released' && this.phase !== 'failed') {
        this.fail(new Error('Windows Job abandoned without release confirmation'));
      }
      return;
    }
    this.guardian?.stdin.end();
  }

  waitForExit(): Promise<void> { return this.exited; }

  queryLimits(): WindowsJobExtendedLimits | null {
    return this.nativeJob && !this.nativeJob.isClosed() ? this.nativeJob.queryExtendedLimits() : null;
  }
}
