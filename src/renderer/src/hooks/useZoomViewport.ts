import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { MERMAID_ZOOM_STEP, zoomMermaidToward, type MermaidViewState } from '../../../shared/mermaidView';
import { useDomEvent } from './useDomEvent';

/** Route a real viewport's wheel gesture into pointer-anchored zoom. */
export function useZoomViewport(setView: Dispatch<SetStateAction<MermaidViewState>>) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setViewport(node);
  }, []);

  useDomEvent(viewport, 'wheel', event => {
    if (!viewport) return;
    event.preventDefault();
    const bounds = viewport.getBoundingClientRect();
    const factor = event.deltaY < 0 ? MERMAID_ZOOM_STEP : 1 / MERMAID_ZOOM_STEP;
    setView(current => zoomMermaidToward(current, current.scale * factor, event.clientX - bounds.left, event.clientY - bounds.top));
  }, { passive: false });
  return { viewportRef, attachViewport };
}
