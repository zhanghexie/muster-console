import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCanvasCamera } from '../../src/renderer/src/panels/freeCanvas/useCanvasCamera';
import { emptyFreeViewLayout } from '../../src/renderer/src/panels/freeViewGeom';
import { getFreeViewLayout, setFreeViewLayout } from '../../src/renderer/src/panels/freeViewStore';

it('仅活动的当前画布拦截滚轮，节点更换后旧节点不再缩放', () => {
  setFreeViewLayout(emptyFreeViewLayout());
  const view = renderHook(({ active }) => useCanvasCamera({ active, items: [], stickies: [], hOf: () => 70, setSelEdges: vi.fn() }),
    { initialProps: { active: true } });
  const first = document.createElement('div'), second = document.createElement('div');
  act(() => view.result.current.attachViewport(first));
  const wheel = () => new WheelEvent('wheel', { deltaY: 80, cancelable: true });
  const event = wheel(); act(() => first.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  const zoom = getFreeViewLayout().zoom;
  act(() => view.result.current.attachViewport(second));
  act(() => first.dispatchEvent(wheel()));
  expect(getFreeViewLayout().zoom).toBe(zoom);
  view.rerender({ active: false });
  const hidden = wheel(); act(() => second.dispatchEvent(hidden));
  expect(hidden.defaultPrevented).toBe(false);
  expect(getFreeViewLayout().zoom).toBe(zoom);
});
