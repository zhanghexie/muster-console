import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FilesPanelHandle } from '../../src/renderer/src/panels/FilesPanel';
import { useRightWorkspaceFileRequest } from '../../src/renderer/src/hooks/useRightWorkspaceFileRequest';

it('确认请求后继续等待面板；切换作用域时不打开迟到文件', async () => {
  vi.useFakeTimers();
  try {
    const files: { current: FilesPanelHandle | null } = { current: null };
    const scope = { current: 'one' }, clear = vi.fn(), tip = vi.fn(), openPath = vi.fn(async () => true);
    const view = renderHook(({ request }) => useRightWorkspaceFileRequest(request, clear, files, scope, 'one', tip, false),
      { initialProps: { request: { path: 'a.txt', nonce: 1 } as { path: string; nonce: number } | null } });
    expect(clear).toHaveBeenCalledTimes(1);
    view.rerender({ request: null });
    files.current = { openPath } as unknown as FilesPanelHandle;
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(openPath).toHaveBeenCalledWith('a.txt', undefined, 'keep', undefined, undefined, undefined);
    files.current = null;
    view.rerender({ request: { path: 'b.txt', nonce: 2 } });
    scope.current = 'two';
    files.current = { openPath } as unknown as FilesPanelHandle;
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(tip).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('消费时已不属于当前工作区的文件请求不会打开', () => {
  const openPath = vi.fn(async () => true), clear = vi.fn();
  const files = { current: { openPath } as unknown as FilesPanelHandle };
  renderHook(() => useRightWorkspaceFileRequest({ path: 'old.txt', nonce: 1, ownerWorkspaceId: 'old' }, clear,
    files, { current: 'new' }, 'new', vi.fn(), false));
  expect(clear).toHaveBeenCalledOnce();
  expect(openPath).not.toHaveBeenCalled();
});
