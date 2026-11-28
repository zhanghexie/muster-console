import { useEffect, useRef, useState, type Dispatch, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionMeta } from '../../../shared/types';
import type { RightAction, RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { isWorkspaceFileClosePending } from '../workspaceFileClose';

/** Own archive cleanup jobs, session inventory and resume only after pending cleanup completes. */
export function useRightSessionArchiveLifecycle(model: RightWorkspaceModel, modelRef: MutableRefObject<RightWorkspaceModel>, sessionsRef: MutableRefObject<SessionMeta[]>, flushers: MutableRefObject<Map<string, () => Promise<void>>>, dispatch: Dispatch<RightAction>, flashTip: (message: string) => void): void {
  const { t } = useTranslation();
  /** 只清理「本次运行中见过、后来删除或归档」的会话：会话表初始为空，不能把未加载当成已删除 */
  const seenSessions = useRef(new Set<string>());
  const sessionKey = JSON.stringify(sessionsRef.current.map(s => [s.id, s.name, !!s.archived]));
  const cleanupTasks = useRef(new Set<string>());
  const cleanupFailures = useRef(new Set<string>());
  const cleanupSessionKey = useRef(sessionKey);
  const [cleanupRevision, setCleanupRevision] = useState(0);
  if (cleanupSessionKey.current !== sessionKey) {
    cleanupSessionKey.current = sessionKey;
    cleanupFailures.current.clear();
  }
  useEffect(() => {
    const list = sessionsRef.current, live = list.filter(s => !s.archived);
    const liveIds = new Set(live.map(s => s.id));
    const removed = [...seenSessions.current].filter(id => !liveIds.has(id));
    for (const s of list) if (s.archived && !removed.includes(s.id)) removed.push(s.id);
    seenSessions.current = liveIds;
    dispatch({ type: 'sessions', titles: live.map(s => ({ id: s.id, title: s.name })), removed });
  }, [sessionKey]);
  // Archive keeps only a serializable tab record. Flush file drafts before
  // unmounting and retire browser guests before allowing a fast unarchive.
  useEffect(() => {
    const sessions = new Map(sessionsRef.current.map(session => [session.id, session]));
    for (const tab of model.tabs) {
      if (isWorkspaceFileClosePending(tab.workspaceId)) continue;
      if (tab.scope !== 'session') continue;
      const session = sessions.get(tab.sessionId);
      if (!session) continue; // The initial session list can still be loading.
      if (!session.archived) {
        if (tab.suspended && !cleanupTasks.current.has(tab.id)) dispatch({ type: 'resume', id: tab.id });
        continue;
      }
      const browserId = tab.content.kind === 'web' ? tab.content.browserId : '';
      if ((tab.suspended && !browserId) || cleanupTasks.current.has(tab.id) || cleanupFailures.current.has(tab.id)) continue;
      cleanupTasks.current.add(tab.id);
      void (async () => {
        try {
          if (!tab.suspended) {
            await flushers.current.get(tab.id)?.();
            const latest = modelRef.current.tabs.find(item => item.id === tab.id);
            if (!latest || latest.scope !== 'session') return;
            dispatch({ type: 'suspend', id: tab.id });
          }
          if (browserId) {
            const result = await window.api.browser.close({ id: browserId });
            if (!result.ok) throw new Error(t('关闭标签页'));
            dispatch({ type: 'releaseWeb', id: tab.id, browserId });
          }
        } catch (error) {
          cleanupFailures.current.add(tab.id);
          flashTip(t('归档时关闭标签失败：{{error}}', { error: error instanceof Error ? error.message : String(error) }));
        } finally {
          cleanupTasks.current.delete(tab.id);
          setCleanupRevision(value => value + 1);
        }
      })();
    }
  }, [sessionKey, model.tabs, cleanupRevision, flashTip, t]);
}
