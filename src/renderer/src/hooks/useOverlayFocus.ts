import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Give keyboard-opened non-modal panels a focus target and restore their invoker on dismiss. */
export function useOverlayFocus(active: boolean, panel: RefObject<HTMLElement | null>, initial?: RefObject<HTMLElement | null>): () => void {
  const invoker = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || panel.current?.contains(focused)) return;
    invoker.current = focused;
    if (focused.matches(':focus-visible')) initial?.current?.focus({ preventScroll: true });
  }, [active, initial, panel]);

  return () => {
    if (panel.current?.contains(document.activeElement) && invoker.current?.isConnected) {
      invoker.current.focus({ preventScroll: true });
    }
  };
}
