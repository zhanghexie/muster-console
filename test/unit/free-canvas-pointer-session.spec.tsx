import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCanvasPointerSession } from '../../src/renderer/src/hooks/useCanvasPointerSession';
import type { DragState } from '../../src/renderer/src/panels/freeCanvas/types';

it('切离画布时释放指针捕获并取消尚未提交的移动帧', () => {
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  try {
    const view = renderHook(({ active }) => useCanvasPointerSession(active), { initialProps: { active: true } });
    const release = vi.fn();
    const element = { hasPointerCapture: () => true, releasePointerCapture: release } as unknown as HTMLDivElement;
    view.result.current.dragRef.current = { pointerId: 7 } as DragState;
    view.result.current.captureRef.current = { element, id: 7 };
    view.result.current.moveRafRef.current = 123;
    act(() => view.result.current.setMarquee({ x0: 0, y0: 0, x1: 1, y1: 1 }));
    view.rerender({ active: false });
    expect(release).toHaveBeenCalledWith(7);
    expect(cancel).toHaveBeenCalledWith(123);
    expect(view.result.current.dragRef.current).toBeNull();
    expect(view.result.current.marquee).toBeNull();
  } finally { cancel.mockRestore(); }
});
