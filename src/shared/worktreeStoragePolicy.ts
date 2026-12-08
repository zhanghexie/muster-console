export const DEFAULT_WORKTREE_MIN_FREE_GIB = 10;
export const BYTES_PER_GIB = 1024 ** 3;

export function validWorktreeMinFreeGiB(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
