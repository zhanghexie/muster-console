import { useEffect, useLayoutEffect, useRef } from 'react';

type Options = { immediate?: boolean; restartKey?: unknown };

/** Own an interval that runs the latest committed callback. Null pauses the interval. */
export function useInterval(delay: number | null, callback: () => void, { immediate = false, restartKey }: Options = {}): void {
  const committed = useRef({ delay, callback, restartKey });
  useLayoutEffect(() => { committed.current = { delay, callback, restartKey }; }, [delay, callback, restartKey]);
  useEffect(() => {
    if (delay === null) return;
    const run = (): void => {
      if (committed.current.delay === delay && Object.is(committed.current.restartKey, restartKey)) committed.current.callback();
    };
    if (immediate) run();
    const id = setInterval(run, delay);
    return () => clearInterval(id);
  }, [delay, immediate, restartKey]);
}
