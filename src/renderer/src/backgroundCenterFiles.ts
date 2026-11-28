import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { getCenterSplitPaneRefs, samePaneRef, type SplitPaneRef } from '../../shared/centerSplit';
import type { ExtensionNavigationSnapshot } from '../../shared/extension';
import type { CenterFileBinding, CenterNavigationIdentity } from '../../shared/panelState';
import type { CenterSplitState } from './centerSplitStore';
import { panelFilesCurrent } from './panelFileIdentity';
import { panelNavigationCurrent } from './panelNavigationIdentity';
import { centerFileDockKey, centerFileHostKey, releaseDockTarget, rightDockSnapshot } from './rightDock';
import { readAgentCenterFile, releaseAgentCenterFile } from './rightPanelState';
import { isWorkspaceFileClosePending } from './workspaceFileClose';

export type BackgroundCenterView = { id: string; workspaceId: string; target: Exclude<SplitPaneRef, { kind: 'empty' }>;
  navigation?: CenterNavigationIdentity; file?: CenterFileBinding; background?: boolean };
export function backgroundViewAvailable(item: BackgroundCenterView, sessions: ReadonlyArray<{ id: string; type: string; archived?: boolean; workspaceId?: string | null }>, navigation?: ExtensionNavigationSnapshot): boolean {
  const target = item.target;
  if (target.kind === 'session') return sessions.some(session => session.id === target.sessionId && session.type === 'terminal' && !session.archived && session.workspaceId === item.workspaceId);
  if (target.sel.startsWith('center-file:')) return !!item.file && panelFilesCurrent(item.workspaceId, [target], [item.file]);
  if (!target.sel.startsWith('nav:')) return !item.navigation;
  return !!item.navigation && panelNavigationCurrent(item.workspaceId, [target], [{ sel: target.sel, ...item.navigation }], navigation);
}

export function releaseCenterFileBacking(item: BackgroundCenterView): void {
  if (!item.file) return;
  if (rightDockSnapshot().docked.has(centerFileDockKey(item.file.tabId))) {
    const result = releaseDockTarget(centerFileDockKey(item.file.tabId), centerFileHostKey(item.file.tabId));
    if (!result.ok) throw new Error(result.error);
  }
  releaseAgentCenterFile(item.workspaceId, item.file.tabId, item.file.content);
}

/** Relinquish native file backings after their last committed center pane leaves. */
export function useBackgroundCenterFileCleanup({ views, update, workspaceId, sessions, navigation,
  centerSplit, primary, rootBusy, backingVersion, dock, reportError }: {
  views: BackgroundCenterView[];
  update: Dispatch<SetStateAction<BackgroundCenterView[]>>;
  workspaceId: string | null;
  sessions: Parameters<typeof backgroundViewAvailable>[1];
  navigation: ExtensionNavigationSnapshot;
  centerSplit: CenterSplitState;
  primary: SplitPaneRef;
  rootBusy: boolean;
  backingVersion: number;
  dock: ReturnType<typeof rightDockSnapshot>;
  reportError(message: string): void;
}): void {
  const primaryKey = primary.kind === 'session' ? primary.sessionId : primary.kind === 'utility' ? primary.sel : '';
  useEffect(() => {
    if (!workspaceId || rootBusy || !views.some(item => !!item.file && item.workspaceId === workspaceId)) return;
    let active = true;
    queueMicrotask(() => {
      if (!active || isWorkspaceFileClosePending(workspaceId) || centerSplit.pendingLayout) return;
      const panes = getCenterSplitPaneRefs(primary, centerSplit);
      for (const item of views) {
        if (!item.file || item.workspaceId !== workspaceId || panes.some(pane => samePaneRef(pane, item.target))) continue;
        if (!backgroundViewAvailable(item, sessions, navigation)) {
          const docked = rightDockSnapshot().docked.has(centerFileDockKey(item.file.tabId));
          try {
            const current = readAgentCenterFile(workspaceId, item.file.tabId);
            if (!docked && (!current || JSON.stringify(current.content) !== item.file.content ||
              current.centerOnly !== item.file.centerOnly || current.pinned !== item.file.pinned)) {
              update(items => items.filter(candidate => candidate !== item));
            }
          } catch { /* The reader may be temporarily unavailable during a pane transition. */ }
          continue;
        }
        if (item.background !== false) continue;
        try {
          releaseCenterFileBacking(item);
          update(items => items.filter(candidate => candidate !== item));
        } catch (error) {
          update(items => items.map(candidate => candidate === item ? { ...candidate, background: true } : candidate));
          reportError(error instanceof Error ? error.message : String(error));
        }
      }
    });
    return () => { active = false; };
  }, [workspaceId, rootBusy, views, sessions, navigation, centerSplit, primary.kind, primaryKey, backingVersion, dock, reportError, update]);
}
