import { useCallback, useState } from 'react';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import type { WorkflowOverview } from '../../../shared/workflow';

const EMPTY: WorkflowOverview = { workflows: [], active: [], recent: [] };

/** 工作流概览：首帧拉取 + workflow:changed 推送后重拉（同工作区才拉） */
export function useWorkflowOverview(workspaceId: string | null | undefined): {
  overview: WorkflowOverview;
  reload: () => void;
} {
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useIpcEvent('workflow:changed', payload => { if (workspaceId && payload?.workspaceId === workspaceId) reload(); });
  const query = useAsyncQuery(workspaceId ? [workspaceId, revision] : null, async () => {
    const fetchOverview = window.api?.workflow?.overview;
    return { workspaceId, overview: typeof fetchOverview === 'function' ? (await fetchOverview(workspaceId!)) ?? EMPTY : EMPTY };
  });
  return { overview: !query.error && workspaceId && query.data?.workspaceId === workspaceId ? query.data.overview : EMPTY, reload };
}
