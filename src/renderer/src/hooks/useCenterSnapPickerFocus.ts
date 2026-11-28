import { useEffect, useRef, type RefObject } from 'react';

/** Focus the Snap picker once when keyboard navigation becomes available. */
export function useCenterSnapPickerFocus(root: RefObject<HTMLElement | null>, barOpen: boolean, dragging: boolean, mounted: boolean, nativeDrag: boolean): void {
  const focused = useRef(false);
  useEffect(() => {
    if (nativeDrag || !barOpen) { focused.current = false; return; }
    if (!dragging && mounted && !focused.current) {
      root.current?.querySelector<HTMLButtonElement>('[data-testid="center-snap-bar"] button:not(:disabled)')?.focus({ preventScroll: true });
      focused.current = true;
    }
  }, [root, barOpen, dragging, mounted, nativeDrag]);
}
