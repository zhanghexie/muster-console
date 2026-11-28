import { useCallback, useEffect, useRef, useState, type Dispatch } from 'react';
import { useTranslation } from 'react-i18next';
import type { RightAction } from '../../../shared/rightWorkspace';

type BookmarkAction = Extract<RightAction, { type: 'bookmarkChange' }>;

/** Own a workspace's bookmark snapshot and ordered, scope-checked mutations. */
export function useRightBookmarks({ workspaceId, activeWorkspaceId, ready, configWorkspaceId, scope, dispatch, hydrated, defaultsVersion, flashTip }: {
  workspaceId: string; activeWorkspaceId: string | null; ready: boolean; configWorkspaceId: string | null;
  scope: string; dispatch: Dispatch<RightAction>; hydrated: readonly string[]; defaultsVersion: Record<string, number>; flashTip: (message: string) => void;
}) {
  const { t } = useTranslation();
  const currentScope = useRef(scope); currentScope.current = scope;
  const mounted = useRef(true);
  const ownerRef = useRef<{ scope: string; ready: boolean; sent: number; applied: number } | null>(null);
  const [error, setError] = useState<{ scope: string; message: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ownerRef.current = null; }; }, []);
  useEffect(() => {
    if (!workspaceId || workspaceId !== activeWorkspaceId || !ready || configWorkspaceId !== workspaceId) return;
    if (ownerRef.current?.scope === scope) return;
    const owner = { scope, ready: false, sent: 0, applied: 0 };
    ownerRef.current = owner;
    dispatch({ type: 'bookmarkSnapshot', workspaceId });
    setError(null);
    const current = () => mounted.current && ownerRef.current === owner && currentScope.current === scope;
    void Promise.resolve().then(() => {
      if (!window.api.workspaceBookmarks) throw new Error(t('收藏夹尚未就绪'));
      return window.api.workspaceBookmarks.read(workspaceId);
    }).then(result => {
      if (!current()) return;
      if (!result.ok) throw new Error(result.error);
      owner.ready = true;
      dispatch({ type: 'bookmarkSnapshot', workspaceId, saved: result.snapshot });
      if (result.cleanupError) setError({ scope, message: t('收藏夹迁移清理失败：{{error}}', { error: result.cleanupError }) });
    }).catch(reason => {
      if (current()) setError({ scope, message: t('收藏夹读取失败：{{error}}', { error: String(reason) }) });
    });
  }, [workspaceId, activeWorkspaceId, ready, configWorkspaceId, scope, t, dispatch]);
  useEffect(() => {
    if (hydrated.includes(workspaceId) && defaultsVersion[workspaceId] === 0) flashTip(t('默认收藏未添加：收藏夹层级或数量超过上限'));
  }, [hydrated, defaultsVersion, workspaceId, flashTip, t]);
  const change = useCallback((action: BookmarkAction) => {
    const owner = ownerRef.current;
    if (!mounted.current || action.workspaceId !== workspaceId || currentScope.current !== scope || owner?.scope !== scope || !owner.ready) return;
    const seq = ++owner.sent;
    const current = () => mounted.current && ownerRef.current === owner && currentScope.current === scope;
    void window.api.workspaceBookmarks.change(workspaceId, action.change).then(result => {
      if (!current() || seq < owner.applied) return;
      if (!result.ok) throw new Error(result.error);
      owner.applied = seq;
      dispatch({ type: 'bookmarkSnapshot', workspaceId, saved: result.snapshot });
    }).catch(reason => {
      if (current() && seq >= owner.applied) setError({ scope, message: t('收藏夹保存失败：{{error}}', { error: String(reason) }) });
    });
  }, [scope, workspaceId, t, dispatch]);
  return { change, error: error?.scope === scope ? error.message : null };
}
