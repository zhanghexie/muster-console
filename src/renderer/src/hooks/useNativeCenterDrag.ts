import { useCallback, useEffect, useRef, useState } from 'react';
import type { CenterSnapTarget, SplitPaneRef } from '../../../shared/centerSplit';
import type { CenterSplitState } from '../centerSplitStore';
import { useDomEvent } from './useDomEvent';

export interface NativePaneDrag { ref: SplitPaneRef; primary: SplitPaneRef; original: CenterSplitState; key: string; cardWidth: number; grabX: number }

/** Own the native drag session and terminate it on window or layout invalidation. */
export function useNativeCenterDrag(layoutKey: string, pendingLayout: boolean) {
  const [nativeDrag, setNativeDrag] = useState<NativePaneDrag | null>(null);
  const nativeDragRef = useRef<NativePaneDrag | null>(null);
  const [nativeTarget, setNativeTarget] = useState<CenterSnapTarget | null>(null);
  const [nativeExpanded, setNativeExpanded] = useState(false);
  const nativeExpandedRef = useRef(false);
  const endNativeDrag = useCallback(() => {
    nativeDragRef.current = null; setNativeDrag(null); setNativeTarget(null); nativeExpandedRef.current = false; setNativeExpanded(false);
  }, []);
  useDomEvent(window, 'dragend', endNativeDrag);
  useDomEvent(window, 'drop', endNativeDrag);
  useDomEvent(window, 'blur', endNativeDrag);
  useDomEvent(window, 'keydown', (event: KeyboardEvent) => { if (event.key === 'Escape') endNativeDrag(); });
  useEffect(() => {
    if (nativeDragRef.current && (nativeDragRef.current.key !== layoutKey || pendingLayout)) endNativeDrag();
  }, [layoutKey, pendingLayout, endNativeDrag]);
  return { nativeDrag, setNativeDrag, nativeDragRef, nativeTarget, setNativeTarget, nativeExpanded, setNativeExpanded, nativeExpandedRef, endNativeDrag };
}
