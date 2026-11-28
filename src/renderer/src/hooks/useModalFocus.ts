import { useEffect, type RefObject, type MutableRefObject } from 'react';

/** Isolate a modal background and restore the requested focus target on close. */
export function useModalFocus(active: boolean, background: HTMLElement | null, initial: RefObject<HTMLElement | null>, trigger: HTMLElement | null, destination?: MutableRefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return;
    const previous = background?.inert ?? false;
    if (background) background.inert = true;
    initial.current?.focus();
    return () => {
      if (background) background.inert = previous;
      const target = destination?.current ?? trigger;
      if (destination) destination.current = null;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [active, background, initial, trigger, destination]);
}
