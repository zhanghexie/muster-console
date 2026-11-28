import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { initialRightWorkspace } from '../../src/shared/rightWorkspace';
import { usePendingAgentRightOpens } from '../../src/renderer/src/hooks/usePendingAgentRightOpens';

it('切换作用域或卸载时拒绝待确认操作并清理超时', async () => {
  vi.useFakeTimers();
  try {
    const model = initialRightWorkspace('one', 'session');
    const view = renderHook(({ scope }) => usePendingAgentRightOpens(model, scope), { initialProps: { scope: 'one' } });
    let first!: Promise<unknown>;
    act(() => { first = view.result.current({ key: 'missing', scope: 'one', focus: false, existing: false }); });
    const firstFailure = expect(first).rejects.toThrow('workspace changed');
    view.rerender({ scope: 'two' });
    await firstFailure;
    let second!: Promise<unknown>;
    act(() => { second = view.result.current({ key: 'missing', scope: 'two', focus: false, existing: false }); });
    const secondFailure = expect(second).rejects.toThrow('panel closed');
    view.unmount();
    await secondFailure;
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
