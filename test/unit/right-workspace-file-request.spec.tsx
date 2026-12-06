import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FilesPanelHandle } from '../../src/renderer/src/panels/FilesPanel';
import { useRightWorkspaceFileRequest } from '../../src/renderer/src/hooks/useRightWorkspaceFileRequest';

it('确认请求后继续等待面板；切换作用域时不打开迟到文件', async () => {
  vi.useFakeTimers();
  try {
    const files: { current: FilesPanelHandle | null } = { current: null };
    const scope = { current: 'one' }, clear = vi.fn(), tip = vi.fn(), openPath = vi.fn(async () => true);
    const view = renderHook(({ request }) => useRightWorkspaceFileRequest(request, clear, files, scope, 'one', tip),
      { initialProps: { request: { path: 'a.txt', nonce: 1 } as { path: string; nonce: number } | null } });
    expect(clear).toHaveBeenCalledTimes(1);
    view.rerender({ request: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(tip).not.toHaveBeenCalled();
    await act(async () => view.result.current.attachFiles({ openPath } as unknown as FilesPanelHandle));
    expect(openPath).toHaveBeenCalledWith('a.txt', undefined, 'keep', undefined, undefined, undefined);
    files.current = null;
    view.rerender({ request: { path: 'b.txt', nonce: 2 } });
    scope.current = 'two';
    await act(async () => view.result.current.attachFiles({ openPath } as unknown as FilesPanelHandle));
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(tip).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('消费时已不属于当前工作区的文件请求不会打开', () => {
  const openPath = vi.fn(async () => true), clear = vi.fn();
  const files = { current: { openPath } as unknown as FilesPanelHandle };
  renderHook(() => useRightWorkspaceFileRequest({ path: 'old.txt', nonce: 1, ownerWorkspaceId: 'old' }, clear,
    files, { current: 'new' }, 'new', vi.fn()));
  expect(clear).toHaveBeenCalledOnce();
  expect(openPath).not.toHaveBeenCalled();
});

it('preserves the original file and line for a user retry after mount timeout', async () => {
  vi.useFakeTimers();
  try {
    const openPath = vi.fn(async () => true), clear = vi.fn(), tip = vi.fn();
    const files: { current: FilesPanelHandle | null } = { current: null };
    const scope = { current: 'one' };
    const view = renderHook(({ request }) => useRightWorkspaceFileRequest(request, clear, files, scope, 'one', tip),
      { initialProps: { request: { path: 'readme.md', line: 19, nonce: 1 } as { path: string; line: number; nonce: number } | null } });
    view.rerender({ request: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    expect(view.result.current.timedOut).toBe(true);
    await act(async () => view.result.current.attachFiles({ openPath } as unknown as FilesPanelHandle));
    expect(openPath).not.toHaveBeenCalled();
    act(() => view.result.current.retry());
    expect(openPath).toHaveBeenCalledOnce();
    expect(openPath).toHaveBeenCalledWith('readme.md', 19, 'keep', undefined, undefined, undefined);
    expect(view.result.current.timedOut).toBe(false);
  } finally { vi.useRealTimers(); }
});
