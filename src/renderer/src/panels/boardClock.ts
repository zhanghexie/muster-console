import { useMemo, useSyncExternalStore } from 'react';
import type { SessionMeta } from '../../../shared/types';
import { ACTIVITY_ACTIVE_FRESH_MS, NO_SIGNAL_GRACE_MS } from '../../../shared/boardStatus';

// 关闭面板时 GlobalBoard 也订阅：无信号提醒不依赖其他会话的广播。
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let now = Date.now();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const notify of listeners) notify();
    }, 5000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearInterval(timer); timer = undefined; }
  };
}
export function useBoardClock(): number {
  return useSyncExternalStore(subscribe, () => now);
}

/** Large rails and navigation badges only need to render when an input to the
 * decision expires. Ordinary ticks are for the small relative-time displays. */
export function useBoardTransitionClock(rows: readonly SessionMeta[]): number {
  const snapshot = useMemo(() => {
    const start = Date.now();
    const deadlines = new Set<number>();
    for (const row of rows) {
      if (row.archived) continue;
      for (const request of row.boardRequests ?? []) {
        if (request.deadlineAt && request.deadlineAt > start) deadlines.add(request.deadlineAt);
      }
      if (!row.firstSignalAt && (row.lifecycle === 'starting' || row.status === 'starting'))
        deadlines.add((row.runtimeStartedAt ?? row.createdAt) + NO_SIGNAL_GRACE_MS + 1);
      if (row.activity?.kind === 'active') deadlines.add(row.activity.ts + ACTIVITY_ACTIVE_FRESH_MS);
    }
    const future = [...deadlines].filter(at => at > start).sort((a, b) => b - a);
    return () => future.find(at => at <= now) ?? start;
  }, [rows]);
  return useSyncExternalStore(subscribe, snapshot);
}
