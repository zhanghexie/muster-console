import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Observe stable node refs without rendering React state on each layout measurement. */
export function useResizeObserver(targets: readonly RefObject<Element>[], onResize: ResizeObserverCallback): void {
  const committed = useRef(onResize);
  useLayoutEffect(() => { committed.current = onResize; }, [onResize]);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries, source) => committed.current(entries, source));
    for (const target of targets) if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, [targets]);
}
