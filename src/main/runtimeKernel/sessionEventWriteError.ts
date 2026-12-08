import type { SessionEventWriteReason } from '../../shared/sessionEventWriteFault';

export type SessionEventWriteState = 'progress' | 'drained' | {
  error: Error;
  pendingBytes: number;
};

/** A GUI event did not fit behind the failed batch. The producer must stop. */
export class SessionEventWriteBackpressure extends Error {}

const REASONS: Record<string, SessionEventWriteReason> = {
  ENOSPC: 'disk-full',
  EACCES: 'permission',
  EPERM: 'permission',
  EROFS: 'read-only',
  EDQUOT: 'quota',
  ERROR_DISK_FULL: 'disk-full',
  ERROR_HANDLE_DISK_FULL: 'disk-full',
  ERROR_ACCESS_DENIED: 'permission',
  ERROR_WRITE_PROTECT: 'read-only',
  ERROR_DISK_QUOTA_EXCEEDED: 'quota'
};

const WIN32_CODES: Record<number, string> = {
  5: 'ERROR_ACCESS_DENIED',
  19: 'ERROR_WRITE_PROTECT',
  39: 'ERROR_HANDLE_DISK_FULL',
  112: 'ERROR_DISK_FULL',
  1295: 'ERROR_DISK_QUOTA_EXCEEDED'
};

// libuv translates Win32 disk-full to ENOSPC. A platform-native code may
// still be present on the cause. libuv has no EDQUOT name on some builds.
export function classifySessionEventWriteError(error: unknown, platform = process.platform): {
  reason: SessionEventWriteReason;
  code: string;
} {
  let reportedCode: string | undefined;
  let cause = error;
  for (let depth = 0; depth < 8 && cause && typeof cause === 'object'; depth += 1) {
    const failure = cause as { cause?: unknown; code?: string | number; errno?: number; win32Code?: number };
    const symbolic = typeof failure.code === 'string' ? failure.code : undefined;
    const native = platform === 'win32' ? WIN32_CODES[failure.win32Code ?? failure.errno ?? (typeof failure.code === 'number' ? failure.code : 0)]
      : (platform === 'darwin' && failure.errno === -69 || platform === 'linux' && failure.errno === -122) ? 'EDQUOT' : undefined;
    for (const code of [native, symbolic]) {
      if (code && Object.hasOwn(REASONS, code)) return { reason: REASONS[code], code };
    }
    if (symbolic && /^[A-Z][A-Z0-9_]{0,39}$/.test(symbolic)) reportedCode = symbolic;
    cause = failure.cause;
  }
  return { reason: 'io', code: reportedCode ?? 'EIO' };
}
