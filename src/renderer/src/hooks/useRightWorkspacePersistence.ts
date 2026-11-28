import { useEffect, useRef, type Dispatch } from 'react';
import { useTranslation } from 'react-i18next';
import { saveRightWorkspace, type RightAction, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import type { WorkspaceFilePatch } from './useWorkspaceFile';
import { useScopedState } from './useScopedState';

/** Restore and persist workspace tab layout, excluding independently owned bookmarks. */
export function useRightWorkspacePersistence({ model, workspaceId, configWorkspaceId, ready, config, patch, dispatch }: {
  model: RightWorkspaceModel; workspaceId: string; configWorkspaceId: string | null; ready: boolean;
  config: WorkspaceFileConfig['rightWorkspace']; patch: WorkspaceFilePatch; dispatch: Dispatch<RightAction>;
}): string | null {
  const { t } = useTranslation();
  const [error, setError] = useScopedState<string | null>([workspaceId], null);
  const saved = useRef(new Map<string, string>());
  const latestWorkspace = useRef(workspaceId); latestWorkspace.current = workspaceId;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!ready || configWorkspaceId !== workspaceId || !workspaceId || model.hydrated.includes(workspaceId)) return;
    if (config) {
      const { bookmarks: _bookmarks, bookmarkDefaultsVersion: _version, ...layout } = config;
      saved.current.set(workspaceId, JSON.stringify(layout));
      dispatch({ type: 'hydrate', workspaceId, saved: layout });
    } else dispatch({ type: 'hydrate', workspaceId });
  }, [ready, configWorkspaceId, workspaceId, model.hydrated, config, dispatch]);
  useEffect(() => {
    if (!ready || configWorkspaceId !== workspaceId || !model.hydrated.includes(workspaceId)) return;
    const value = saveRightWorkspace(model), json = JSON.stringify(value);
    if (saved.current.get(workspaceId) === json) return;
    saved.current.set(workspaceId, json);
    const fail = (message: string, silent = false) => {
      if (saved.current.get(workspaceId) !== json) return;
      saved.current.delete(workspaceId);
      if (!silent && mounted.current && latestWorkspace.current === workspaceId) setError(message);
    };
    void patch({ rightWorkspace: value }, workspaceId).then(result => {
      if (!result.ok) fail(t('标签页状态保存失败'), result.reason === 'not-ready' || result.reason === 'stale-owner');
    }).catch(reason => fail(t('保存失败：{{error}}', { error: reason instanceof Error ? reason.message : String(reason) })));
  }, [model, ready, configWorkspaceId, workspaceId, patch, t, setError]);
  return error;
}
