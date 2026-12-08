import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from '../../shared/i18n';
import { BYTES_PER_GIB, DEFAULT_WORKTREE_MIN_FREE_GIB, type WorktreeDiskSpaceReport, type WorktreeReclaimCandidate } from '../../shared/worktreeStoragePolicy';

export class WorktreeDiskSpaceError extends Error {
  constructor(message: string, readonly diskSpace: WorktreeDiskSpaceReport) {
    super(message);
  }
}

/** Resolve the real volume even before the configured storage directory exists. */
async function destinationVolume(destination: string): Promise<{ available: bigint; device: number }> {
  let parent = path.dirname(destination);
  for (;;) {
    try {
      // lstat distinguishes a broken link from a missing directory.
      await fs.lstat(parent);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(parent) === parent) throw error;
      parent = path.dirname(parent);
    }
  }
  const directory = await fs.realpath(parent);
  const identity = await fs.stat(directory);
  if (!identity.isDirectory()) throw new Error(`Not a directory: ${directory}`);
  const usage = await fs.statfs(directory, { bigint: true });
  if (usage.bsize <= 0n || usage.bavail < 0n) throw new Error('Invalid filesystem capacity');
  return { available: usage.bsize * usage.bavail, device: identity.dev };
}

export async function assertWorktreeDiskSpace(
  destination: string,
  minimum = DEFAULT_WORKTREE_MIN_FREE_GIB,
  listCandidates?: (device: number) => Promise<WorktreeReclaimCandidate[]>
): Promise<void> {
  let volume: Awaited<ReturnType<typeof destinationVolume>>;
  try {
    volume = await destinationVolume(destination);
  } catch (error) {
    throw new Error(t('无法检查 worktree 目标卷的剩余空间（{{path}}）。请检查目录权限或在通用设置中更换 worktree 存储目录后重试。{{error}}', {
      path: destination, error: (error as Error).message
    }));
  }
  if (volume.available >= BigInt(minimum) * BigInt(BYTES_PER_GIB)) return;
  const hundredths = (volume.available * 100n) / BigInt(BYTES_PER_GIB);
  const available = `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}`;
  const shortage = t('worktree 目标卷空间不足（{{path}}）。可用 {{available}} GiB，至少需要 {{minimum}} GiB。请在「本机存储」核对并清理，或在通用设置中更换 worktree 存储目录后重试。', {
    path: destination, available, minimum
  });
  let candidates: WorktreeReclaimCandidate[];
  try {
    candidates = await listCandidates?.(volume.device) ?? [];
  } catch (error) {
    console.warn('[worktree] unable to list reclaim candidates', destination, error);
    const message = `${shortage}\n${t('可回收任务树暂无法核验，请在「本机存储」手动扫描。')}`;
    throw new WorktreeDiskSpaceError(message, { error: message, candidates: [] });
  }
  const details = candidates.length
    ? t('同卷可回收的已合入任务树（最多显示 8 项）：\n{{trees}}', {
      trees: candidates.map(candidate => `${candidate.name} — ${candidate.paths.join(' · ')}`).join('\n')
    })
    : t('本次检查未找到同卷可安全回收的已合入任务树。');
  const message = `${shortage}\n${details}`;
  throw new WorktreeDiskSpaceError(message, { error: candidates.length ? shortage : message, candidates });
}
