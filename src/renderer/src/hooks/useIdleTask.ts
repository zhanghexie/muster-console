import { useEffect, useLayoutEffect, useRef } from 'react';

/** Queue low-priority work for one resource key, with a timer fallback. */
export function useIdleTask<Key>(key: Key | null, task: (key: Key) => void, fallbackDelay: number, deadline: number): void {
  const committed = useRef({ key, task });
  useLayoutEffect(() => { committed.current = { key, task }; }, [key, task]);
  useEffect(() => {
    if (key === null) return;
    const run = (): void => {
      if (Object.is(committed.current.key, key)) committed.current.task(key);
    };
    if (typeof window.requestIdleCallback === 'function' && typeof window.cancelIdleCallback === 'function') {
      const handle = window.requestIdleCallback(run, { timeout: deadline });
      return () => window.cancelIdleCallback(handle);
    }
    const handle = window.setTimeout(run, fallbackDelay);
    return () => window.clearTimeout(handle);
  }, [key, fallbackDelay, deadline]);
}
