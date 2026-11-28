import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useScheduledTimeout } from '../../src/renderer/src/hooks/useScheduledTimeout';

it('事件同步启动计时，切换作用域或卸载取消旧回调', () => {
  vi.useFakeTimers();
  try {
    const callback = vi.fn();
    const view = renderHook(({ scope }) => useScheduledTimeout([scope]), { initialProps: { scope: 'one' } });
    act(() => { view.result.current.schedule(callback, 100); vi.advanceTimersByTime(100); });
    expect(callback).toHaveBeenCalledTimes(1);
    act(() => view.result.current.schedule(callback, 100));
    view.rerender({ scope: 'two' });
    act(() => vi.advanceTimersByTime(100));
    expect(callback).toHaveBeenCalledTimes(1);
    act(() => view.result.current.schedule(callback, 100));
    view.unmount();
    act(() => vi.advanceTimersByTime(100));
    expect(callback).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
