import { useState } from 'react';
import { useTimeoutAt } from './useTimeoutAfter';

/** Re-render when an absolute deadline is reached, cancelling on identity change. */
export function useDeadline(deadline: number | undefined): boolean {
  const [, tick] = useState(0);
  const expired = deadline !== undefined && deadline <= Date.now();
  useTimeoutAt(expired ? null : deadline ?? null, () => tick(value => value + 1));
  return expired;
}
