import React, { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { act, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { useGitRepoListResource } from '../../src/renderer/src/hooks/useGitRepoListResource';
import { useGitRepoRequestLifetime } from '../../src/renderer/src/hooks/useGitRepoRequestLifetime';
import { defaultWorkspaceFileConfig } from '../../src/shared/metaAgent';
import type { GitRepoListResult } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';

const patch = vi.fn(async () => ({ ok: true as const, config: defaultWorkspaceFileConfig() }));
const noop = () => {};

it('首次目录读取完成到提交之间的导航更新不重复读取', async () => {
  const api = currentApiMock();
  let finish!: (result: GitRepoListResult) => void;
  api.override('git.listRepoLocations', () => new Promise<GitRepoListResult>(resolve => { finish = resolve; }));
  let navigate!: () => void;
  function Panel() {
    const [navigationKey, setNavigationKey] = useState('before');
    navigate = () => setNavigationKey('after');
    const mounted = useRef(true), activeRef = useRef(true), scopeRef = useRef('scope');
    const listGenRef = useRef(0), selectedRef = useRef<string | null>(null), savedRepoRef = useRef<string | null>(null);
    const cancelBackgroundRef = useRef(noop);
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const list = useGitRepoListResource({ active: true, prefsReady: true, scope: 'scope', workspaceId: 'one', rootsRevision: 0,
      workspacePath: 'E:/A', requestedPaths: [], mounted, activeRef, scopeRef, listGenRef, selectedRef, savedRepoRef,
      cancelBackgroundRef, navigationKey, patch, setSelectedPath, setError: noop });
    return <output>{JSON.stringify({ navigationKey, loading: list.listLoading, paths: list.currentRepos.map(repo => repo.path), selectedPath })}</output>;
  }
  render(<Panel />);
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => {
    finish({ workspaceId: 'one', rootsRevision: 0, repos: [], issues: [], issueCount: 0 });
    await Promise.resolve();
    await Promise.resolve();
    flushSync(navigate);
  });
  expect(api.mockOf('git.listRepoLocations')).toHaveBeenCalledTimes(1);
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({ navigationKey: 'after', loading: false, paths: [], selectedPath: null });
});

it('StrictMode 重放取消旧代次后重新读取目录', async () => {
  const api = currentApiMock();
  const pending: Array<(result: GitRepoListResult) => void> = [];
  api.override('git.listRepoLocations', () => new Promise<GitRepoListResult>(resolve => { pending.push(resolve); }));
  function Panel() {
    const { mounted, list: listGenRef, scopeRef } = useGitRepoRequestLifetime('scope', true);
    const activeRef = useRef(true), selectedRef = useRef<string | null>(null), savedRepoRef = useRef<string | null>(null);
    const cancelBackgroundRef = useRef(noop);
    const [, setSelectedPath] = useState<string | null>(null);
    const list = useGitRepoListResource({ active: true, prefsReady: true, scope: 'scope', workspaceId: 'one', rootsRevision: 0,
      workspacePath: 'E:/A', requestedPaths: [], mounted, activeRef, scopeRef, listGenRef, selectedRef, savedRepoRef,
      cancelBackgroundRef, patch, setSelectedPath, setError: noop });
    return <output>{JSON.stringify({ loading: list.listLoading, paths: list.currentRepos.map(repo => repo.path) })}</output>;
  }
  render(<React.StrictMode><Panel /></React.StrictMode>);
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1]({ workspaceId: 'one', rootsRevision: 0, repos: [], issues: [], issueCount: 0 }));
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({ loading: false, paths: [] });
  await act(async () => pending[0]({ workspaceId: 'one', rootsRevision: 0,
    repos: [{ path: 'E:/A/old', name: 'old' }], issues: [], issueCount: 0 }));
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({ loading: false, paths: [] });
});
