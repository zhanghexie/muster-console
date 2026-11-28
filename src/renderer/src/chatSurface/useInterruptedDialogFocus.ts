import { useEffect, type RefObject } from 'react';
/** Retain focus ownership for the lifetime of one interrupted-turn decision. */
export function useInterruptedDialogFocus(request: object | null, mounted: boolean, initial: RefObject<HTMLButtonElement>): void {
  useEffect(() => {
    if (!request || !mounted) return;
    const previous = document.activeElement;
    initial.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [request, mounted, initial]);
}
