import { useEffect } from 'react';
import { reconcileFreeViewNodes, updateFreeViewLayout } from '../panels/freeViewStore';
import { bboxOf, fitToRect, nodeHeightOf, nodeRect } from '../panels/freeViewGeom';
import type { CanvasSyncOptions } from '../panels/freeCanvas/useCanvasSync';

/** Commit changes in the canvas session set to the persisted layout and initial viewport. */
export function useCanvasLayoutSynchronization(options: CanvasSyncOptions): void {
  const { aliveIds, visibleKey, visibleIdSet, setSelNodes, items, vpRef, pendingPlaceRef } = options;
  const aliveKey = aliveIds.join('\n');
  useEffect(() => {
    const result = reconcileFreeViewNodes(aliveIds, pendingPlaceRef.current);
    setSelNodes(selection => selection.filter(id => visibleIdSet.has(id)));
    if (!result) return;
    updateFreeViewLayout(() => result.layout);
    if (!result.firstFill) return;
    const element = vpRef.current;
    const box = bboxOf(items.flatMap(item => {
      const point = result.layout.nodes[item.id];
      return point ? [nodeRect(point, nodeHeightOf(result.layout.notes?.[item.id], !!item.branch, false, 0))] : [];
    }));
    if (element && box) {
      const fitted = fitToRect(box, element.clientWidth, element.clientHeight);
      updateFreeViewLayout(layout => ({ ...layout, ...fitted }));
    }
    // Only session membership and visibility trigger reconciliation, matching the canvas contract.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aliveKey, visibleKey]);
}
