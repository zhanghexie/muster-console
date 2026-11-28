import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ExtensionManagementSnapshot } from '../../../shared/extension';
import type { ExtensionManagementApi } from '../panels/ExtensionsManagerContainer';

/** Own workspace snapshots, change subscriptions and project-selection transactions. */
export function useExtensionManagementResource(workspaceId: string, api: ExtensionManagementApi) {
  const [snapshot, setSnapshot] = useState<ExtensionManagementSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0), selecting = useRef(false), changedWhileSelecting = useRef(false);
  const currentWorkspace = useRef(workspaceId);
  useLayoutEffect(() => { currentWorkspace.current = workspaceId; }, [workspaceId]);
  const refresh = useCallback(async (clear: boolean): Promise<void> => {
    const sequence = ++generation.current;
    if (clear) { setSnapshot(null); setLoading(true); }
    try {
      const next = await api.snapshot(workspaceId);
      if (sequence !== generation.current || currentWorkspace.current !== workspaceId) return;
      if (next.workspaceId !== workspaceId) throw new Error('Extension management returned a different workspace');
      setSnapshot(next); setError('');
    } catch (cause) { if (sequence === generation.current && currentWorkspace.current === workspaceId) setError(String(cause)); }
    finally { if (sequence === generation.current && currentWorkspace.current === workspaceId) setLoading(false); }
  }, [api, workspaceId]);
  useEffect(() => {
    selecting.current = false; changedWhileSelecting.current = false;
    const stop = api.onChanged(changedWorkspace => {
      if (changedWorkspace && changedWorkspace !== workspaceId) return;
      if (selecting.current) { changedWhileSelecting.current = true; return; }
      void refresh(false);
    });
    void refresh(true);
    return () => { generation.current++; selecting.current = false; stop(); };
  }, [api, workspaceId, refresh]);
  const selectProject = (sourceRootId: string): void => {
    const sequence = ++generation.current;
    selecting.current = true; changedWhileSelecting.current = false;
    setSnapshot(null); setError(''); setLoading(true);
    void api.selectProject(workspaceId, sourceRootId).then(next => {
      if (sequence !== generation.current || currentWorkspace.current !== workspaceId) return;
      if (next.workspaceId !== workspaceId || next.sourceRootId !== sourceRootId) throw new Error('Extension management returned a different project');
      setSnapshot(next);
    }).catch(cause => { if (sequence === generation.current && currentWorkspace.current === workspaceId) setError(String(cause)); })
      .finally(() => {
        if (sequence !== generation.current || currentWorkspace.current !== workspaceId) return;
        selecting.current = false; setLoading(false);
        if (changedWhileSelecting.current) { changedWhileSelecting.current = false; void refresh(false); }
      });
  };
  const setEnabled = async (scope: 'global' | 'project', id: string, enabled: boolean): Promise<void> => {
    if (!snapshot || snapshot.workspaceId !== workspaceId) throw new Error('Extension management is not ready');
    const root = snapshot.sourceRootId, sequence = ++generation.current;
    try {
      const next = await api.setEnabled(workspaceId, root, scope, id, enabled, snapshot.selectionRevision);
      if (next.workspaceId !== workspaceId || next.sourceRootId !== root || next.selectionRevision !== snapshot.selectionRevision) throw new Error('Extension management returned a different project');
      if (sequence === generation.current && currentWorkspace.current === workspaceId) { setSnapshot(next); setError(''); }
    } catch (cause) {
      if (sequence === generation.current && currentWorkspace.current === workspaceId) void refresh(false);
      throw cause;
    }
  };
  const setEnabledAll = api.setEnabledAll ? async (id: string, enabled: boolean): Promise<void> => {
    if (!snapshot || snapshot.workspaceId !== workspaceId) throw new Error('Extension management is not ready');
    const sequence = ++generation.current;
    try {
      await api.setEnabledAll!(workspaceId, id, enabled);
      if (sequence === generation.current && currentWorkspace.current === workspaceId) await refresh(false);
    } catch (cause) {
      if (sequence === generation.current && currentWorkspace.current === workspaceId) void refresh(false);
      throw cause;
    }
  } : undefined;
  return { snapshot, error, loading, refresh, selectProject, setEnabled, setEnabledAll };
}
