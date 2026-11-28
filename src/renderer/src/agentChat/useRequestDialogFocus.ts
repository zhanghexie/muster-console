import { useEffect, useRef, type RefObject } from 'react';
/** Focus the request dialog and restore the prior target or composer on exit. */
export function useRequestDialogFocus(active: boolean, initial: RefObject<HTMLButtonElement>, fallback?: () => void): void {
  const currentFallback = useRef(fallback);
  currentFallback.current = fallback;
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement;
    initial.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected && !previous.closest('[inert]')) previous.focus();
      else currentFallback.current?.();
    };
  }, [active, initial]);
}
