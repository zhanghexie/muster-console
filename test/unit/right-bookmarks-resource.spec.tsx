import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useRightBookmarks } from '../../src/renderer/src/hooks/useRightBookmarks';
import { currentApiMock } from './helpers/api-mock';

it('较新的收藏写入成功后，旧写入迟到失败不会报错或覆盖快照', async () => {
  const api = currentApiMock();
  const snapshot = { version: 1 as const, bookmarkDefaultsVersion: 1, bookmarks: [] };
  api.override('workspaceBookmarks.read', async () => ({ ok: true, snapshot }));
  let rejectOld!: (error: Error) => void;
  api.override('workspaceBookmarks.change', vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }))
    .mockResolvedValueOnce({ ok: true, snapshot }));
  const dispatch = vi.fn();
  const view = renderHook(() => useRightBookmarks({ workspaceId: 'ws', activeWorkspaceId: 'ws', ready: true,
    configWorkspaceId: 'ws', scope: 'ws:1', dispatch, hydrated: [], defaultsVersion: {}, flashTip: vi.fn() }));
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: 'bookmarkSnapshot', workspaceId: 'ws', saved: snapshot }));
  act(() => {
    view.result.current.change({ type: 'bookmarkChange', workspaceId: 'ws', change: { kind: 'remove', ids: ['first'] } });
    view.result.current.change({ type: 'bookmarkChange', workspaceId: 'ws', change: { kind: 'remove', ids: ['second'] } });
  });
  await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3));
  await act(async () => rejectOld(new Error('stale failure')));
  expect(view.result.current.error).toBeNull();
  expect(dispatch).toHaveBeenCalledTimes(3);
});


it('只在当前工作区完成水合且默认收藏超限时提示', () => {
  const dispatch = vi.fn(), flashTip = vi.fn();
  const view = renderHook(({ hydrated, defaultsVersion }) => useRightBookmarks({ workspaceId: 'ws', activeWorkspaceId: null,
    ready: false, configWorkspaceId: null, scope: 'ws', dispatch, hydrated, defaultsVersion, flashTip }), {
    initialProps: { hydrated: [] as string[], defaultsVersion: { ws: 0 } }
  });
  expect(flashTip).not.toHaveBeenCalled();
  view.rerender({ hydrated: ['ws'], defaultsVersion: { ws: 0 } });
  expect(flashTip).toHaveBeenCalledTimes(1);
  view.unmount();
});
