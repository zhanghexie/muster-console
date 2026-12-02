import { useMemo, useRef, useState } from 'react';
import { isGlobalBoardSession, isWorkflowBoardSession } from '../../../shared/boardStatus';
import type { SessionMeta } from '../../../shared/types';
import type { WorkflowNavigation } from '../../../shared/workflow';
import { useAsyncQuery } from './useAsyncQuery';
import { useIpcEvent } from './useIpcEvent';

const pending = new Map<string, Promise<WorkflowNavigation>>();

function requestNavigation(workspaceId: string, revision: number): Promise<WorkflowNavigation> {
  const key = JSON.stringify([workspaceId, revision]);
  const current = pending.get(key);
  if (current) return current;
  const request = Promise.resolve().then(() => window.api.workflow.navigation(workspaceId));
  pending.set(key, request);
  const done = (): void => { pending.delete(key); };
  void request.then(done, done);
  return request;
}

/** Own workspace-scoped workflow navigation reads and change subscriptions. */
export function useWorkflowNavigation(workspaceId: string | null | undefined, onError?: (error: unknown) => void) {
  const [revision, setRevision] = useState(0);
  useIpcEvent('workflow:changed', payload => {
    if (payload?.workspaceId && payload.workspaceId === workspaceId) setRevision(value => value + 1);
  });
  const query = useAsyncQuery(workspaceId ? [workspaceId, revision] : null,
    async () => ({ workspaceId, navigation: await requestNavigation(workspaceId!, revision) }), onError);
  return query.data && query.data.workspaceId === workspaceId ? query.data.navigation : undefined;
}

/** Older Workers can be classified only by the retained run that owns their session. */
export function useWorkflowSessionIds(sessions: readonly SessionMeta[]): ReadonlySet<string> | undefined {
  const workspaceIds = useMemo(() => [...new Set(sessions.flatMap(session =>
    session.workspaceId && isGlobalBoardSession(session) && !isWorkflowBoardSession(session) ? [session.workspaceId] : []
  ))].sort(), [sessions]);
  const [revisions, setRevisions] = useState(() => new Map<string, number>());
  const cache = useRef(new Map<string, { revision: number; ids: string[] }>());
  const enabled = workspaceIds.length > 0 && typeof window.api?.workflow?.navigation === 'function';
  useIpcEvent('workflow:changed', enabled ? ({ workspaceId }) => {
    if (workspaceIds.includes(workspaceId)) setRevisions(current => new Map(current).set(workspaceId, (current.get(workspaceId) ?? 0) + 1));
  } : null);
  const key = enabled ? workspaceIds.flatMap(id => [id, revisions.get(id) ?? 0]) : null;
  const query = useAsyncQuery(key, async signal => {
    const idsByWorkspace = await Promise.all(workspaceIds.map(async id => {
      const revision = revisions.get(id) ?? 0;
      const previous = cache.current.get(id);
      if (previous?.revision === revision) return previous.ids;
      try {
        const { sessionOwners } = await requestNavigation(id, revision);
        const ids = Object.keys(sessionOwners);
        if (!signal.aborted) cache.current.set(id, { revision, ids });
        return ids;
      } catch {
        // Closed workspaces may still have sessions on the board.
        return previous?.ids ?? [];
      }
    }));
    return new Set(idsByWorkspace.flat());
  });
  return query.data;
}
