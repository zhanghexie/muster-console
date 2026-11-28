import { useEffect, type RefObject } from 'react';

/** On opening, move keyboard focus from the underlying surface to the workspace form. */
export function useWorkspaceFormFocus(open: boolean, identity: string | undefined, name: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) active.blur();
    const timer = window.setTimeout(() => name.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, identity, name]);
}
