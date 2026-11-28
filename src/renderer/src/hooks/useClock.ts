import { useState } from 'react';
import { useInterval } from './useInterval';

/** Report wall-clock time at a fixed cadence while a countdown or elapsed label is visible. */
export function useClock(intervalMs: number | null): number {
  const [now, setNow] = useState(Date.now);
  useInterval(intervalMs, () => setNow(Date.now()), { immediate: true });
  return now;
}
