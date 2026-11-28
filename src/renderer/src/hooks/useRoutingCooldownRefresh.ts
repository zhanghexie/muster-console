import { useEffect, useRef } from 'react';
import type { WorkerRoutingMemberStatus } from '../../../shared/workerRouting';

/** Refresh routing readiness when the first active cooldown expires. */
export function useRoutingCooldownRefresh(active: boolean, statuses: WorkerRoutingMemberStatus[], refresh: () => void): void {
  const callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    if (!active) return;
    const now = Date.now();
    const next = Math.min(...statuses.flatMap(item => item.state === 'cooldown' && item.retryAt && item.retryAt > now ? [item.retryAt] : []));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => callback.current(), next - now + 1);
    return () => window.clearTimeout(timer);
  }, [active, statuses]);
}
