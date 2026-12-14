import { useLayoutEffect, type RefObject } from 'react';

/** Keeps a mounted dialog in the browser's top layer through its exit animation. */
export function useNativeDialog(dialog: RefObject<HTMLDialogElement | null>, mounted: boolean, open: boolean, suspended = false): void {
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!mounted || !node) return;
    return () => { if (node.open) node.close(); };
  }, [dialog, mounted]);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!mounted || !node) return;
    if (suspended) {
      if (node.open) node.close();
    } else if (open && !node.open) node.showModal();
  }, [dialog, mounted, open, suspended]);
}
