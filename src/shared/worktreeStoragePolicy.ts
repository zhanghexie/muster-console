export const DEFAULT_WORKTREE_MIN_FREE_GIB = 2;
export const BYTES_PER_GIB = 1024 ** 3;

export type WorktreeReclaimCandidate = { sessionId: string; name: string; paths: string[] };

export type WorktreeDiskSpaceReport = {
  error: string;
  candidates: WorktreeReclaimCandidate[];
};

export type WorktreeDiskSpaceFailure = WorktreeDiskSpaceReport & {
  ok: false;
  reason: 'worktree-disk-space';
};

export type WorktreeCreationResult<T, Report extends boolean> =
  T | (Report extends true ? WorktreeDiskSpaceFailure : never);

export function isWorktreeDiskSpaceFailure(value: unknown): value is WorktreeDiskSpaceFailure {
  return typeof value === 'object' && value !== null && 'reason' in value && value.reason === 'worktree-disk-space';
}

export function validWorktreeMinFreeGiB(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
