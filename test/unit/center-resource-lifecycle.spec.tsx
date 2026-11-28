import { act, renderHook } from '@testing-library/react';
import { useScheduledAnimationFrame } from '../../src/renderer/src/hooks/useScheduledAnimationFrame';
import { getSessionViewsDebug, resetSessionViewsForTest, useSessionViewRetention } from '../../src/renderer/src/sessionViewLru';

it('会话视图资源按提交的主选中、分屏和存活集合更新 LRU', () => {
  resetSessionViewsForTest();
  const shown = new Set(['split']);
  const sessions = [{ id: 'main' }, { id: 'split' }];
  const view = renderHook(({ active, alive }) => useSessionViewRetention(active, shown, alive), {
    initialProps: { active: 'main' as string | null, alive: sessions }
  });
  expect(getSessionViewsDebug()).toEqual(['main', 'split']);
  view.rerender({ active: null, alive: [{ id: 'split' }] });
  expect(getSessionViewsDebug()).toEqual(['split']);
});

it('连续焦点事件只保留最后一帧，卸载时取消未执行帧', () => {
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValueOnce(1).mockReturnValueOnce(2);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  try {
    const view = renderHook(() => useScheduledAnimationFrame());
    act(() => { view.result.current(() => {}); view.result.current(() => {}); });
    expect(cancel).toHaveBeenCalledWith(1);
    view.unmount();
    expect(cancel).toHaveBeenCalledWith(2);
  } finally { request.mockRestore(); cancel.mockRestore(); }
});

it('Snap 选择器只在可键盘交互时聚焦一次，关闭后再次打开重新聚焦', async () => {
  const { useCenterSnapPickerFocus } = await import('../../src/renderer/src/hooks/useCenterSnapPickerFocus');
  const root = document.createElement('div');
  root.innerHTML = '<div data-testid="center-snap-bar"><button>布局</button></div>';
  document.body.append(root);
  const focus = vi.spyOn(root.querySelector('button')!, 'focus');
  const ref = { current: root };
  try {
    const view = renderHook(({ dragging, open }) => useCenterSnapPickerFocus(ref, open, dragging, true, false), {
      initialProps: { dragging: true, open: true }
    });
    expect(focus).not.toHaveBeenCalled();
    view.rerender({ dragging: false, open: true });
    expect(focus).toHaveBeenCalledTimes(1);
    view.rerender({ dragging: true, open: true });
    view.rerender({ dragging: false, open: true });
    expect(focus).toHaveBeenCalledTimes(1);
    view.rerender({ dragging: false, open: false });
    view.rerender({ dragging: false, open: true });
    expect(focus).toHaveBeenCalledTimes(2);
    view.unmount();
  } finally { focus.mockRestore(); root.remove(); }
});

it('工具层退出中重开不移除，外部保活结束后才释放', async () => {
  const { useCenterUtilityPresence } = await import('../../src/renderer/src/hooks/useCenterUtilityPresence');
  const { MOTION } = await import('../../src/renderer/src/components/motion');
  vi.useFakeTimers();
  const show = vi.fn(), gone = vi.fn();
  try {
    const view = renderHook(({ open, keep }) => useCenterUtilityPresence('settings', open, keep, show, gone), {
      initialProps: { open: true, keep: false }
    });
    view.rerender({ open: false, keep: false });
    view.rerender({ open: true, keep: false });
    act(() => { vi.advanceTimersByTime(MOTION.exitMs + 100); });
    expect(gone).not.toHaveBeenCalled();
    view.rerender({ open: false, keep: true });
    act(() => { vi.advanceTimersByTime(MOTION.exitMs + 100); });
    expect(gone).not.toHaveBeenCalled();
    view.rerender({ open: false, keep: false });
    expect(gone).toHaveBeenCalledWith('settings');
    view.unmount();
  } finally { vi.useRealTimers(); }
});

it('原生拖拽在布局变化或 Escape 时取消，清除目标与展开状态', async () => {
  const { useNativeCenterDrag } = await import('../../src/renderer/src/hooks/useNativeCenterDrag');
  const view = renderHook(({ key }) => useNativeCenterDrag(key, false), { initialProps: { key: 'first' } });
  const begin = () => act(() => {
    const drag = { key: 'first' } as NonNullable<typeof view.result.current.nativeDrag>;
    view.result.current.nativeDragRef.current = drag;
    view.result.current.setNativeDrag(drag);
    view.result.current.setNativeExpanded(true);
  });
  begin();
  view.rerender({ key: 'second' });
  expect(view.result.current.nativeDrag).toBeNull();
  expect(view.result.current.nativeExpanded).toBe(false);
  view.rerender({ key: 'first' });
  begin();
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(view.result.current.nativeDrag).toBeNull();
  view.unmount();
});

it('设置可见性按工作台实例隔离，并只发布提交后的中栏状态', async () => {
  const { createCenterSettingsVisibility, useCenterSettingsVisibility, usePublishCenterSettingsVisibility } = await import('../../src/renderer/src/hooks/useCenterSettingsVisibility');
  const first = createCenterSettingsVisibility(), second = createCenterSettingsVisibility();
  const reader = renderHook(() => useCenterSettingsVisibility(first));
  const publisher = renderHook(({ visible }) => usePublishCenterSettingsVisibility(first, visible), { initialProps: { visible: false } });
  expect(reader.result.current).toBe(false);
  publisher.rerender({ visible: true });
  expect(reader.result.current).toBe(true);
  expect(second.getSnapshot()).toBe(false);
  publisher.rerender({ visible: false });
  expect(reader.result.current).toBe(false);
  publisher.unmount(); reader.unmount();
});
