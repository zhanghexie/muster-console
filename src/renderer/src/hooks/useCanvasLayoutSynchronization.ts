import { useEffect } from 'react';
import { reconcileFreeViewNodes, updateFreeViewLayout } from '../panels/freeViewStore';
import { bboxOf, fitToRect, nodeHeightOf, nodeRect } from '../panels/freeViewGeom';
import type { CanvasSyncOptions } from '../panels/freeCanvas/useCanvasSync';

/** Commit changes in the canvas session set to the persisted layout and initial viewport. */
export function useCanvasLayoutSynchronization(options: CanvasSyncOptions): void {
  const { aliveIds, visibleKey, visibleIdSet, setSelNodes, items, vpRef, awaitingForkIds, pendingPlaceRef } = options;
  const aliveKey = aliveIds.join('\n');
  const awaitingForkKey = awaitingForkIds.join('\n');
  useEffect(() => {
    const reconcileIds = awaitingForkIds.length ? [...aliveIds, ...awaitingForkIds] : aliveIds;
    const result = reconcileFreeViewNodes(reconcileIds, pendingPlaceRef.current, options.forkParents);
    setSelNodes(selection => selection.filter(id => visibleIdSet.has(id) || awaitingForkIds.includes(id)));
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
    // Reconcile when session membership, visibility or awaiting fork results change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aliveKey, visibleKey, awaitingForkKey]);
}
