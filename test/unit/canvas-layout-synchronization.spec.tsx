import { renderHook } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useCanvasSync } from '../../src/renderer/src/panels/freeCanvas/useCanvasSync';
import { emptyFreeViewLayout } from '../../src/renderer/src/panels/freeViewGeom';
import { getFreeViewLayout, setFreeViewLayout } from '../../src/renderer/src/panels/freeViewStore';
import type { FreeCanvasItem } from '../../src/renderer/src/panels/freeCanvas/types';

it('保留隐藏会话的位置，清理不可见选集，仅首次填充时适配视口', () => {
  setFreeViewLayout(emptyFreeViewLayout());
  const viewport = { clientWidth: 800, clientHeight: 600 } as HTMLDivElement;
  const item = { id: 'shown', name: 'Shown', runtimeLabel: '', status: 'working', zoneId: '', isActive: false } as FreeCanvasItem;
  const view = renderHook(({ visible }) => {
    const [selection, setSelection] = useState(['shown', 'hidden']);
    const vpRef = useRef<HTMLDivElement | null>(viewport);
    const pendingPlaceRef = useRef({ shown: { x: 100, y: 200 }, hidden: { x: 300, y: 400 } });
    useCanvasSync({ aliveIds: ['shown', 'hidden'], visibleKey: visible.join(','), visibleIdSet: new Set(visible), setSelNodes: setSelection, items: [item], vpRef, awaitingForkIds: [], pendingPlaceRef });
    return selection;
  }, { initialProps: { visible: ['shown'] } });
  expect(view.result.current).toEqual(['shown']);
  expect(getFreeViewLayout().nodes.hidden).toEqual({ x: 300, y: 400 });
  const camera = { pan: getFreeViewLayout().pan, zoom: getFreeViewLayout().zoom };
  view.rerender({ visible: ['shown', 'hidden'] });
  expect(getFreeViewLayout().pan).toEqual(camera.pan);
  expect(getFreeViewLayout().zoom).toBe(camera.zoom);
});
