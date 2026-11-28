import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
/** Observe intersection for a mounted element and deliver committed callbacks. */
export function useIntersectionVisibility(ref: RefObject<Element>, enabled: boolean, callback: (visible: boolean) => void, rootMargin?: string): void {
  const current = useRef(callback);
  useLayoutEffect(() => { current.current = callback; }, [callback]);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    if (typeof IntersectionObserver === 'undefined') { current.current(true); return; }
    let attached = true;
    const observer = new IntersectionObserver(entries => {
      if (attached) current.current(entries.some(entry => entry.isIntersecting));
    }, { rootMargin });
    observer.observe(element);
    return () => { attached = false; observer.disconnect(); };
  }, [ref, enabled, rootMargin]);
}
