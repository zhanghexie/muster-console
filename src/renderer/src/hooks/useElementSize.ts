import { useCallback, useLayoutEffect, useState } from 'react';

/** Observe the border-box dimensions of the currently attached element. */
export function useElementSize<T extends Element>(): [(node: T | null) => void, { width: number; height: number } | null] {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const ref = useCallback((next: T | null) => setNode(next), []);
  useLayoutEffect(() => {
    if (!node) return;
    const measure = (): void => {
      const { width, height } = node.getBoundingClientRect();
      setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [node]);
  return [ref, size];
}
