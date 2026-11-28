import { useEffect, useLayoutEffect, useRef } from 'react';

/** Expose the committed renderer snapshot to the window diagnostic console. */
export function useBubbleDiagnostics(read: () => unknown): void {
  const current = useRef(read);
  useLayoutEffect(() => { current.current = read; }, [read]);
  useEffect(() => {
    const target = window as Window & { __maBubbleDebug?: () => unknown };
    const previous = target.__maBubbleDebug;
    const inspect = (): unknown => current.current();
    target.__maBubbleDebug = inspect;
    return () => {
      if (target.__maBubbleDebug !== inspect) return;
      if (previous) target.__maBubbleDebug = previous;
      else delete target.__maBubbleDebug;
    };
  }, []);
}
