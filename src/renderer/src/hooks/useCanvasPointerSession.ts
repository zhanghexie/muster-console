import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { FreeGuide } from '../panels/freeViewGeom';
import type { DragState, LinkDragState } from '../panels/freeCanvas/types';

/** Own transient canvas gestures, pointer capture and any coalesced animation frame. */
export function useCanvasPointerSession(active: boolean) {
  const dragRef = useRef<DragState | null>(null);
  const pendingMoveRef = useRef<{ d: DragState; e: PointerEvent<HTMLDivElement> } | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const captureRef = useRef<{ element: HTMLDivElement; id: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [guides, setGuides] = useState<FreeGuide[]>([]);
  const [hotZone, setHotZone] = useState<string | null>(null);
  const [linkDrag, setLinkDrag] = useState<LinkDragState | null>(null);
  const release = useCallback(() => {
    if (moveRafRef.current != null) cancelAnimationFrame(moveRafRef.current);
    moveRafRef.current = null; pendingMoveRef.current = null; dragRef.current = null;
    const capture = captureRef.current; captureRef.current = null;
    if (capture?.element.hasPointerCapture?.(capture.id)) capture.element.releasePointerCapture(capture.id);
  }, []);
  useEffect(() => {
    if (active) return;
    release(); setMarquee(null); setGuides([]); setLinkDrag(null); setHotZone(null);
  }, [active, release]);
  useEffect(() => release, [release]);
  return { dragRef, pendingMoveRef, moveRafRef, captureRef, marquee, setMarquee, guides, setGuides, hotZone, setHotZone, linkDrag, setLinkDrag };
}
