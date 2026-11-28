import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';

/** Measure the committed history scroller when its row count changes. */
export function useGitHistoryViewport(ref: RefObject<HTMLDivElement | null>, count: number, rowHeight: number, overscan: number, initialEnd: number) {
  const [visibleStart, setVisibleStart] = useState(0);
  const [visibleEnd, setVisibleEnd] = useState(initialEnd);
  const updateVisibleRange = useCallback((el: HTMLElement) => {
    const start = Math.max(0, Math.floor(el.scrollTop / rowHeight) - overscan);
    const end = Math.min(count, Math.ceil((el.scrollTop + el.clientHeight) / rowHeight) + overscan);
    setVisibleStart(previous => previous === start ? previous : start);
    setVisibleEnd(previous => previous === end ? previous : end);
  }, [count, rowHeight, overscan]);
  useLayoutEffect(() => { if (ref.current) updateVisibleRange(ref.current); }, [ref, updateVisibleRange]);
  return { visibleStart, visibleEnd, updateVisibleRange };
}
