import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useExternalEvent } from '../../src/renderer/src/hooks/useExternalEvent';
import { useIdleTask } from '../../src/renderer/src/hooks/useIdleTask';
import { useMediaQuery } from '../../src/renderer/src/hooks/useMediaQuery';
import { useScheduledTimeout } from '../../src/renderer/src/hooks/useScheduledTimeout';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('renderer resource hooks', () => {
  it('replaces the pending timeout and cancels it on unmount', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(useScheduledTimeout);
    const old = vi.fn(), current = vi.fn();
    result.current.schedule(old, 10);
    result.current.schedule(current, 20);
    act(() => { vi.advanceTimersByTime(20); });
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    result.current.schedule(current, 20);
    unmount();
    act(() => { vi.advanceTimersByTime(20); });
    expect(current).toHaveBeenCalledOnce();
  });

  it('releases a replaced idle task and runs the latest committed task', () => {
    const idle = new Map<number, IdleRequestCallback>();
    let lastId = 0;
    vi.stubGlobal('requestIdleCallback', (fn: IdleRequestCallback) => { idle.set(++lastId, fn); return lastId; });
    vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
    const task = vi.fn(), latestTask = vi.fn();
    const { rerender, unmount } = renderHook(({ key, task }) => useIdleTask(key, task, 10, 20),
      { initialProps: { key: 'first', task } });
    rerender({ key: 'second', task });
    rerender({ key: 'second', task: latestTask });
    expect([...idle.keys()]).toEqual([2]);
    idle.get(2)?.({ didTimeout: false, timeRemaining: () => 1 });
    expect(task).not.toHaveBeenCalled();
    expect(latestTask).toHaveBeenCalledWith('second');
    unmount();
    expect(idle.size).toBe(0);
  });

  it('subscribes to the browser snapshot and releases the listener', () => {
    let matches = false;
    const media = Object.assign(new EventTarget(), { get matches() { return matches; } });
    Object.defineProperty(media, 'matches', { get: () => matches });
    const off = vi.spyOn(media, 'removeEventListener');
    vi.stubGlobal('matchMedia', () => media);
    const { result, unmount } = renderHook(() => useMediaQuery('(max-width: 820px)'));
    expect(result.current).toBe(false);
    act(() => { matches = true; media.dispatchEvent(new Event('change')); });
    expect(result.current).toBe(true);
    unmount();
    expect(off).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('uses the committed callback without replacing the service subscription', () => {
    let receive: ((value: string) => void) | undefined;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((listener: (value: string) => void) => { receive = listener; return unsubscribe; });
    const old = vi.fn(), current = vi.fn();
    function Consumer({ handler }: { handler: (value: string) => void }) {
      useExternalEvent(subscribe, handler);
      return null;
    }
    const view = render(<Consumer handler={old} />);
    view.rerender(<Consumer handler={current} />);
    expect(subscribe).toHaveBeenCalledOnce();
    receive?.('updated');
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledWith('updated');
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
