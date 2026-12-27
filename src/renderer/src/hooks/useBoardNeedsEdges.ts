import { useEffect, useRef, useState } from 'react';
import type { SessionMeta } from '../../../shared/types';
import { currentBoardRequests, nextBoardItem } from '../../../shared/boardNext';
import { isGlobalBoardSession } from '../../../shared/boardStatus';
import { markNeedsUnread, retainNeedsRead } from '../panels/needsReadStore';

/** Reconcile committed session changes with persisted board read markers. */
export function useBoardNeedsEdges(sessions: SessionMeta[], now: number, isVisible: (session: SessionMeta) => boolean): [boolean, (suppressed: boolean) => void] {
  const [suppressed, setSuppressed] = useState(true);
  const previous = useRef<Map<string, boolean> | null>(null);
  const previousCapsules = useRef(new Map<string, string>());
  useEffect(() => {
    const next = new Map<string, boolean>();
    const capsules = new Map<string, string>();
    const edges: string[] = [];
    let anyNeeds = false, rearm = false;
    for (const session of sessions) {
      if (!isGlobalBoardSession(session) || session.archived) continue;
      const item = nextBoardItem(session, now);
      const requestIds = currentBoardRequests(session, now).map(r => r.id).sort();
      const capsule = JSON.stringify([item.state, ...requestIds, requestIds.length ? undefined :
        item.state === 'reply' ? session.boardReply?.id : session.workerDelivery?.deliveryRef]);
      capsules.set(session.id, capsule);
      const oldCapsule = previousCapsules.current.get(session.id);
      const changed = oldCapsule !== undefined && oldCapsule !== capsule;
      if (changed) edges.push(session.id);
      const needs = item.group === 'needsYou';
      next.set(session.id, needs);
      if (needs) {
        const visible = isVisible(session);
        anyNeeds ||= visible;
        if (changed || previous.current && !previous.current.get(session.id)) { rearm ||= visible; edges.push(session.id); }
      }
    }
    if (previous.current === null && sessions.length === 0) return;
    previous.current = next;
    previousCapsules.current = capsules;
    retainNeedsRead(sessions.map(session => session.id));
    if (edges.length) markNeedsUnread(edges);
    if (rearm || !anyNeeds) setSuppressed(false);
  }, [sessions, now, isVisible]);
  return [suppressed, setSuppressed];
}
