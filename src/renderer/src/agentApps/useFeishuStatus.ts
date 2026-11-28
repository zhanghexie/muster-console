import { useScopedState } from '../hooks/useScopedState';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppFeishuStatus } from '../../../shared/agentApps';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export function useFeishuStatus(workspaceId: string) {
  const [status, setStatus] = useState<AppFeishuStatus>();
  const [busy, setBusy] = useScopedState([workspaceId], false), [error, setError] = useScopedState([workspaceId], '');
  const mounted = useRef(false), revision = useRef(0);
  const readStatus = useCallback(async () => {
    const current = ++revision.current;
    setError('');
    try {
      const next = await window.api.agentApps.feishuStatus(workspaceId);
      if (mounted.current && current === revision.current) setStatus(next);
    } catch (err) { if (mounted.current && current === revision.current) setError(message(err)); }
  }, [workspaceId]);
  useEffect(() => {
    mounted.current = true; setStatus(undefined);
    const unsubscribe = window.api.on('agentApps:feishuStatus', next => {
      if (next.workspaceId === workspaceId) { revision.current++; setStatus(next); }
    });
    void readStatus();
    return () => { mounted.current = false; revision.current++; unsubscribe(); };
  }, [workspaceId, readStatus]);
  return { status, setStatus, busy, setBusy, error, setError, mounted, revision, readStatus };
}
