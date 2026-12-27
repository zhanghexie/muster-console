import React, { StrictMode } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { StoreProvider } from '../../src/renderer/src/store';
import { GitWorkspaceProvider } from '../../src/renderer/src/panels/gitpanel/GitWorkspaceScope';
import { useGitAdoptComments, type GitAdoptCommentsApi } from '../../src/renderer/src/panels/gitpanel/useGitAdoptComments';
import { dismissTip, getTipSnapshot } from '../../src/renderer/src/tips';
import { currentApiMock } from './helpers/api-mock';

const sessions = [{ id: 'worker', name: 'Worker', type: 'terminal', cwd: '/repo/a' }];
const status = { branch: 'main', tracking: null, ahead: 0, behind: 0, files: [] };
const noop = (): void => {};
let result: GitAdoptCommentsApi;
let errors: (message: string | null) => void;

function Harness({ path }: { path: string }): React.JSX.Element {
  result = useGitAdoptComments({ selectedPath: path, visibleSessions: sessions, status, busy: false,
    setBusy: noop, setError: errors, refreshList: async () => {}, setSelectedPath: noop, setDetailTab: noop });
  return <output>{JSON.stringify({ open: result.adoptOpen, preview: result.adoptPreview,
    comments: result.diffComments, dialog: result.prDialogOpen, detecting: result.prDetecting })}</output>;
}
const view = (path: string) => <StrictMode><StoreProvider><GitWorkspaceProvider scope={{ workspaceId: 'ws', rootsRevision: 0 }}>
  <Harness path={path} />
</GitWorkspaceProvider></StoreProvider></StrictMode>;

beforeEach(() => { errors = vi.fn(); dismissTip(); });

it('切仓后清空采纳预览与勾选，A→B→A 的旧预览不能重新出现', async () => {
  let finish!: (value: unknown) => void;
  currentApiMock().override('git.invokeScoped', () => new Promise(resolve => { finish = resolve; }));
  const rendered = render(view('/repo/a'));
  act(() => { result.toggleAdoptMode(); });
  expect(result.adoptOpen).toBe(true);
  const key = { file: 'a', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 };
  act(() => result.toggleAdoptHunk(key, true));
  rendered.rerender(view('/repo/b'));
  expect(result.adoptOpen).toBe(false); expect(result.adoptSel.size).toBe(0); expect(result.adoptLoading).toBe(false);
  rendered.rerender(view('/repo/a'));
  await act(async () => finish({ ok: true, diff: 'old preview' }));
  expect(result.adoptOpen).toBe(false); expect(result.adoptPreview).toBeNull(); expect(errors).not.toHaveBeenCalled();
});

it('旧评论发送回执不会修改切回仓库后新建的草稿', async () => {
  let finish!: (value: unknown) => void;
  currentApiMock().override('sessions.sendMessage', () => new Promise(resolve => { finish = resolve; }));
  const rendered = render(view('/repo/a'));
  act(() => result.pickDiffLine({ file: 'a.ts', line: 1, original: 'before' }));
  act(() => result.setDiffComments(previous => previous.map(c => ({ ...c, body: 'change it' }))));
  act(() => result.sendDiffComments());
  expect(result.commentSending).toBe(true);
  rendered.rerender(view('/repo/b')); rendered.rerender(view('/repo/a'));
  act(() => result.pickDiffLine({ file: 'new.ts', line: 2, original: 'new' }));
  await act(async () => finish({ ok: true }));
  expect(result.diffComments).toHaveLength(1);
  expect(result.diffComments[0]).toMatchObject({ file: 'new.ts', status: 'draft' });
  expect(result.commentSending).toBe(false); expect(getTipSnapshot()).toBeNull();
});

it('旧 PR 目标查询在切回同一仓库后仍失效，新查询和创建回调正常工作', async () => {
  let finish!: (value: unknown) => void;
  const api = currentApiMock();
  api.override('pr.repository', () => new Promise(resolve => { finish = resolve; }));
  const rendered = render(view('/repo/a'));
  act(() => result.openPrFlow());
  expect(result.prDetecting).toBe(true);
  rendered.rerender(view('/repo/b')); rendered.rerender(view('/repo/a'));
  await act(async () => finish({ ok: true, value: { pushRepository: {} } }));
  expect(result.prDialogOpen).toBe(false); expect(result.prDetecting).toBe(false);
  api.override('pr.repository', async () => ({ ok: true, value: { pushRepository: {} } }));
  act(() => result.openPrFlow());
  await waitFor(() => expect(result.prDialogOpen).toBe(true));
  act(() => result.onPrCreated({ number: 42, url: 'https://example.test/pr/42' }));
  expect(result.prDialogOpen).toBe(false); expect(result.createdPr?.number).toBe(42);
});
