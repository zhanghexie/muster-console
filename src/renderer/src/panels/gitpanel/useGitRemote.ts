import { useCallback, useRef } from 'react';
import type { GitPublishBranchRequest, GitRepoStatus } from '../../../../shared/types';
import { pathKey } from '../../../../shared/pathKey';
import { useScopedGit } from './GitWorkspaceScope';
import { useRequestOwner } from '../../hooks/useRequestOwner';
import { useGitRemotePolling } from '../../hooks/useGitRemotePolling';
import { beginRemote, finishRemote, useRemoteSnapshot, dismissRemote, type RemoteKind } from './gitRemoteState';

/** Check only the visible repository, at most once per two minutes while focused. */
export const REMOTE_CHECK_INTERVAL_MS = 120_000;
export function useGitRemote({ scopeKey, repoPath, active, busy, status, refreshStatus }: {
  scopeKey: string; repoPath: string | null; active: boolean; busy: boolean;
  status: GitRepoStatus | null; refreshStatus: (path: string | null, quiet?: boolean) => Promise<void>;
}) {
  const git = useScopedGit();
  const key = JSON.stringify([scopeKey, pathKey(repoPath ?? '')]);
  const snapshot = useRemoteSnapshot(key);
  const identity = JSON.stringify([status?.branch, status?.tracking]);
  const check = snapshot.checkIdentity === identity ? snapshot.check : status?.remoteCheck;
  const current = useRef({ key, active, busy, status, refreshStatus });
  current.current = { key, active, busy, status, refreshStatus };
  const owner = useRequestOwner(key);
  const run = useCallback(async (kind: RemoteKind, automatic = false, publish?: GitPublishBranchRequest) => {
    const context = current.current;
    if (!repoPath || context.key !== key || context.busy || (publish && (!context.active || context.status?.branch !== publish.branch || context.status?.tracking))) return;
    const operation = { kind, branch: context.status?.branch ?? 'HEAD', tracking: context.status?.tracking ?? null, startedAt: Date.now(), automatic };
    if (!beginRemote(key, operation)) return;
    const token = owner.begin();
    try {
      const result = await (kind === 'push' && publish ? git.push(repoPath, publish) : git[kind](repoPath));
      finishRemote(key, operation, result);
    } catch (error) {
      finishRemote(key, operation, { ok: false, message: String(error) });
    }
    // A failed status refresh must never rewrite the remote operation's result.
    if (owner.isCurrent(token) && current.current.key === key && current.current.active) {
      // The data hook owns read errors. Its failure cannot reclassify this result.
      await current.current.refreshStatus(repoPath, true).catch(() => undefined);
    }
  }, [git, key, repoPath, owner]);
  useGitRemotePolling({ key, enabled: active && !!repoPath && !!status?.tracking, status, busy,
    run: () => run('fetch', true), interval: REMOTE_CHECK_INTERVAL_MS });
  return { key, snapshot, check, run, pending: !!snapshot.running, dismiss: () => dismissRemote(key) };
}
export type GitRemoteApi = ReturnType<typeof useGitRemote>;
