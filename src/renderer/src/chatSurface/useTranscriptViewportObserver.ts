import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ChatSurfacePageWindow } from '../../../shared/chatSurface';

/** Observe viewport and content geometry, with a settled callback for annotation positions. */
export function useTranscriptViewportObserver(node: HTMLElement | null, onGeometry: () => void, onSettled: () => void,
  range: ChatSurfacePageWindow | null, retainRange?: (range: ChatSurfacePageWindow) => void): void {
  const current = useRef({ onGeometry, onSettled });
  useLayoutEffect(() => { current.current = { onGeometry, onSettled }; }, [onGeometry, onSettled]);
  useEffect(() => { if (range) retainRange?.(range); }, [range, retainRange]);
  useEffect(() => {
    if (!node) return;
    let settle = 0;
    const bump = (): void => { window.clearTimeout(settle); settle = window.setTimeout(() => current.current.onSettled(), 120); };
    const viewport = new ResizeObserver(() => { bump(); current.current.onGeometry(); });
    viewport.observe(node);
    const content = node.querySelector<HTMLElement>('.agent-chat-col');
    const inner = content ? new ResizeObserver(() => current.current.onGeometry()) : null;
    if (content) inner?.observe(content);
    window.addEventListener('resize', bump);
    return () => { window.clearTimeout(settle); viewport.disconnect(); inner?.disconnect(); window.removeEventListener('resize', bump); };
  }, [node]);
}
