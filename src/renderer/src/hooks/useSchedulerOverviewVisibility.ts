import { useEffect, useState, type RefObject } from 'react';
import type { WorkspaceInfo } from '../../../shared/types';
import type { SchedulerReplySnapshot } from '../panels/SchedulerReplyBubble';

/** Observe scheduler columns and mark only visible, shown, settled replies as read. */
export function useSchedulerOverviewVisibility({ rootRef, active, workspaces, shownIds, replies, markRead }: {
  rootRef: RefObject<HTMLDivElement | null>; active: boolean; workspaces: readonly WorkspaceInfo[];
  shownIds: ReadonlySet<string>; replies: Record<string, SchedulerReplySnapshot>;
  markRead: (workspaceId: string, messageId?: string) => void;
}): ReadonlySet<string> {
  const [visibleIds, setVisibleIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root || typeof IntersectionObserver === 'undefined') return;
    let live = true;
    const observer = new IntersectionObserver(entries => {
      if (!live) return;
      setVisibleIds(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.schedulerWorkspace;
          if (id && entry.intersectionRatio >= 0.5) next.add(id);
          else if (id) next.delete(id);
        }
        return next;
      });
    }, { root, threshold: 0.5 });
    root.querySelectorAll('[data-scheduler-workspace]').forEach(element => observer.observe(element));
    return () => { live = false; observer.disconnect(); };
  }, [active, workspaces, rootRef]);
  useEffect(() => {
    if (!active) return;
    for (const workspace of workspaces) {
      const reply = replies[workspace.id];
      if (shownIds.has(workspace.id) && visibleIds.has(workspace.id) && reply && !reply.busy) markRead(workspace.id, reply.messageId);
    }
  }, [active, markRead, replies, shownIds, visibleIds, workspaces]);
  return visibleIds;
}
