import { useEffect, type MutableRefObject, type RefObject } from 'react';

/** Focus device authorization and restore the list row once the detail exit has completed. */
export function usePrPanelFocus(active: boolean, pending: boolean, selected: number | null, mounted: boolean,
  authorizeButton: RefObject<HTMLButtonElement | null>, list: RefObject<HTMLUListElement | null>,
  returnFocus: MutableRefObject<number | null>): void {
  useEffect(() => {
    if (active && pending) authorizeButton.current?.focus({ preventScroll: true });
  }, [active, pending, authorizeButton]);
  useEffect(() => {
    if (active && selected === null && !mounted && returnFocus.current !== null) {
      list.current?.querySelector<HTMLButtonElement>(`[data-pr-number="${returnFocus.current}"]`)?.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [active, selected, mounted, list, returnFocus]);
}
