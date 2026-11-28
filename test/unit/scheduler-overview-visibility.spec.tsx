import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSchedulerOverviewVisibility } from '../../src/renderer/src/hooks/useSchedulerOverviewVisibility';

it('仅读取可见且未忙碌的回复，停用后忽略旧 observer 回调', () => {
  let callback!: IntersectionObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(fn: IntersectionObserverCallback) { callback = fn; }
    observe() {} disconnect() { disconnect(); }
  });
  try {
    const root = document.createElement('div');
    const column = document.createElement('div'); column.dataset.schedulerWorkspace = 'one'; root.appendChild(column);
    const rootRef = { current: root };
    const workspaces = [{ id: 'one', path: '/one', name: 'One', openedAt: 1 }];
    const shownIds = new Set(['one']);
    const replies = { one: { busy: false, messageId: 'message', text: 'reply' } };
    const markRead = vi.fn();
    const view = renderHook(({ active }) => useSchedulerOverviewVisibility({ rootRef, active, workspaces, shownIds, replies, markRead }),
      { initialProps: { active: true } });
    expect(markRead).not.toHaveBeenCalled();
    act(() => callback([{ target: column, intersectionRatio: 0.8 } as unknown as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(markRead).toHaveBeenCalledWith('one', 'message');
    view.rerender({ active: false });
    expect(disconnect).toHaveBeenCalled();
    act(() => callback([{ target: column, intersectionRatio: 0 } as unknown as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(view.result.current.has('one')).toBe(true);
    expect(markRead).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});
