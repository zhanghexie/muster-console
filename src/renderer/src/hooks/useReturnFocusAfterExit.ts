import { useEffect, type MutableRefObject } from 'react';

/** Restore deferred focus once an exiting overlay has released its background. */
export function useReturnFocusAfterExit(mounted: boolean, active: boolean, target: MutableRefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (mounted || !target.current) return;
    const element = target.current;
    target.current = null;
    if (active && element.isConnected) element.focus({ preventScroll: true });
  }, [mounted, active, target]);
}
