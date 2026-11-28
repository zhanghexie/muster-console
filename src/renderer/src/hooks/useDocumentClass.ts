import { useLayoutEffect } from 'react';

/** Apply a root style switch before the browser paints its matching layout. */
export function useDocumentClass(name: string, enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.classList.add(name);
    return () => root.classList.remove(name);
  }, [name, enabled]);
}
