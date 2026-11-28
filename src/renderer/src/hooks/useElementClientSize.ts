import { useCallback, useLayoutEffect, useState } from 'react';

/** Observe a mounted element's nonzero client area, retaining the last measurable size. */
export function useElementClientSize<T extends HTMLElement>(): [(node: T | null) => void, { width: number; height: number } | null] {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const ref = useCallback((element: T | null) => setNode(element), []);
  useLayoutEffect(() => {
    if (!node) return;
    const measure = (): void => {
      const width = node.clientWidth, height = node.clientHeight;
      if (width && height) setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [ref, size];
}
