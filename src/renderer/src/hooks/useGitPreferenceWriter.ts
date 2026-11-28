import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import type { WorkspaceFilePatchOutcome } from './useWorkspaceFile';

/** Own Git preference writes and suppress failure notices from superseded workspaces. */
export function useGitPreferenceWriter({ workspaceId, prefsWorkspaceId, prefsReady, cfgRef, patchWorkspaceFile }: {
  workspaceId: string; prefsWorkspaceId: string | null | undefined; prefsReady: boolean;
  cfgRef: MutableRefObject<WorkspaceFileConfig>;
  patchWorkspaceFile: (partial: Partial<WorkspaceFileConfig>, workspaceId: string) => Promise<WorkspaceFilePatchOutcome>;
}) {
  const { t } = useTranslation();
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const scope = useMemo(() => ({ workspaceId, prefsWorkspaceId, prefsReady }), [workspaceId, prefsWorkspaceId, prefsReady]);
  const current = useRef<typeof scope | null>(scope);
  current.current = scope;
  useEffect(() => {
    current.current = scope;
    return () => { if (current.current === scope) current.current = null; };
  }, [scope]);
  const patch = useCallback(async (partial: Partial<WorkspaceFileConfig>): Promise<WorkspaceFilePatchOutcome> => {
    if (!scope.prefsReady || !scope.workspaceId || scope.prefsWorkspaceId !== scope.workspaceId)
      return { ok: false, config: cfgRef.current, reason: 'not-ready' };
    try {
      const result = await patchWorkspaceFile(partial, scope.workspaceId);
      if (!result.ok && result.reason !== 'not-ready' && result.reason !== 'stale-owner' && current.current === scope) setPrefsError(t('Git 偏好保存失败'));
      return result;
    } catch (error) {
      if (current.current === scope) setPrefsError(t('Git 偏好保存失败：{{error}}', { error: error instanceof Error ? error.message : String(error) }));
      return { ok: false, config: cfgRef.current, reason: 'write-failed' };
    }
  }, [scope, patchWorkspaceFile, cfgRef, t]);
  return { patch, prefsError, setPrefsError };
}
