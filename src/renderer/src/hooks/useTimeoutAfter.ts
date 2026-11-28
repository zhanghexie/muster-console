import { useEffect, useLayoutEffect, useRef } from 'react';

/** Run a one-shot callback after a replaceable state-driven delay. */
export function useTimeoutAfter(delay: number | null, callback: () => void, restartKey?: unknown): void {
  useTimer(delay, false, callback, restartKey);
}

/** Run a one-shot callback at a wall-clock deadline. */
export function useTimeoutAt(deadline: number | null, callback: () => void, restartKey?: unknown): void {
  useTimer(deadline, true, callback, restartKey);
}

function useTimer(time: number | null, absolute: boolean, callback: () => void, restartKey: unknown): void {
  const committed = useRef({ time, callback, restartKey });
  useLayoutEffect(() => { committed.current = { time, callback, restartKey }; }, [time, callback, restartKey]);
  useEffect(() => {
    if (time === null) return;
    const timer = window.setTimeout(() => {
      if (committed.current.time === time && Object.is(committed.current.restartKey, restartKey)) committed.current.callback();
    }, absolute ? Math.max(0, time - Date.now()) : time);
    return () => window.clearTimeout(timer);
  }, [time, absolute, restartKey]);
}
