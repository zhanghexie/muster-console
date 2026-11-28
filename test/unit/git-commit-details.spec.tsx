import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { GitScopedOperations } from '../../src/shared/gitOperations';
import { useGitCommitDetails } from '../../src/renderer/src/hooks/useGitCommitDetails';

it('隐藏后保留已加载详情，切换提交时忽略旧 diff 结果', async () => {
  let finishOld!: (value: { diff: string }) => void;
  const files = vi.fn(async () => ({ files: [{ path: 'a.txt', status: 'M' }] }));
  const diff = vi.fn((_repo: string, sha: string) => sha === 'old'
    ? new Promise<{ diff: string }>(resolve => { finishOld = resolve; })
    : Promise.resolve({ diff: 'new diff' }));
  const git = { commitFiles: files, commitDiff: diff } as unknown as GitScopedOperations;
  const view = renderHook(({ active, selected }) => useGitCommitDetails({ git, active, historyReady: true,
    workspaceId: 'ws', rootsRevision: 0, repoPath: '/repo', selected, unavailable: 'missing' }),
    { initialProps: { active: true, selected: 'old' } });
  await waitFor(() => expect(finishOld).toBeTypeOf('function'));
  view.rerender({ active: true, selected: 'new' });
  await waitFor(() => expect(view.result.current.diffText).toBe('new diff'));
  await act(async () => finishOld({ diff: 'stale diff' }));
  expect(view.result.current.diffText).toBe('new diff');
  view.rerender({ active: false, selected: 'new' });
  view.rerender({ active: true, selected: 'new' });
  expect(view.result.current.diffText).toBe('new diff');
  expect(files).toHaveBeenCalledTimes(2);
  expect(diff).toHaveBeenCalledTimes(2);
});
