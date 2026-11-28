import { useCallback, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import type { SplitDir } from '../../../shared/centerSplit';
import { useScheduledTimeout } from './useScheduledTimeout';
import { useScopedState } from './useScopedState';
import type { WorkspaceFilePatchOutcome } from './useWorkspaceFile';

type SplitPrefs = { dir?: SplitDir; ratio?: number };
type Patch = (partial: Partial<WorkspaceFileConfig>, workspaceId: string) => Promise<WorkspaceFilePatchOutcome>;
type Pending = { workspaceId: string; values: Partial<WorkspaceFileConfig> };

/** Debounced split preferences belong to the workspace where they were changed.
 * Switching or reloading cancels an old pending write; it never migrates to the next workspace.
 */
export function useCenterSplitPrefs(
  workspaceId: string | null, ready: boolean, patch: Patch, onError: (error: unknown) => void
): (prefs: SplitPrefs) => void {
  const { t } = useTranslation();
  const [pending] = useScopedState([workspaceId, ready], () => ({ write: null as Pending | null }));
  const { schedule } = useScheduledTimeout([workspaceId, ready]);
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, [pending]);
  const committed = useRef({ workspaceId, ready, patch, onError, t, pending });
  useLayoutEffect(() => {
    committed.current = { workspaceId, ready, patch, onError, t, pending };
  }, [workspaceId, ready, patch, onError, t, pending]);
  return useCallback((prefs: SplitPrefs): void => {
    const current = committed.current;
    if (!active.current || !current.ready || !current.workspaceId || current.pending !== pending) return;
    const values: Partial<WorkspaceFileConfig> = {
      ...(prefs.dir ? { centerSplitDir: prefs.dir } : {}),
      ...(prefs.ratio != null ? { centerSplitRatio: prefs.ratio } : {})
    };
    if (!Object.keys(values).length) return;
    pending.write = {
      workspaceId: current.workspaceId,
      values: { ...pending.write?.values, ...values }
    };
    schedule(() => {
      const write = pending.write;
      pending.write = null;
      const latest = committed.current;
      if (!write || !latest.ready || latest.pending !== pending) return;
      const report = (error: unknown): void => {
        if (active.current && committed.current.pending === pending && committed.current.ready) committed.current.onError(error);
      };
      void latest.patch(write.values, write.workspaceId).then(result => {
        if (!result.ok && result.reason !== 'not-ready' && result.reason !== 'stale-owner') report(new Error(latest.t('分屏偏好保存失败')));
      }).catch(report);
    }, 400);
  }, [pending, schedule]);
}
