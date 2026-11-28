import { act, renderHook } from '@testing-library/react';
import { useExternalEvent } from '../../src/renderer/src/hooks/useExternalEvent';
import { openDispatchChat, subscribeDispatchOpen } from '../../src/renderer/src/chatSurface/chatFindRegistry';

it('搜索导航使用最新调度打开回调，卸载后不再派发', () => {
  const first = vi.fn(), next = vi.fn();
  const view = renderHook(({ onOpen }) => useExternalEvent(subscribeDispatchOpen, onOpen), { initialProps: { onOpen: first } });
  act(() => openDispatchChat('one'));
  view.rerender({ onOpen: next });
  act(() => openDispatchChat('two'));
  expect(first).toHaveBeenCalledWith('one');
  expect(next).toHaveBeenCalledWith('two');
  view.unmount();
  act(() => openDispatchChat('three'));
  expect(next).toHaveBeenCalledTimes(1);
});
