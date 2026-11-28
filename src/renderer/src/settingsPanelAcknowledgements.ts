import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getCenterSplitPaneRefs, type SplitPaneRef } from '../../shared/centerSplit';
import type { HDockPage } from '../../shared/workspaceUiPersist';
import { getCenterSplitState, type CenterSplitState } from './centerSplitStore';
import { readFileEditorStates } from './fileEditorState';
import { readRightPanelState } from './rightPanelState';

interface SettingsAcknowledgementSurface {
  activeWorkspaceId: string | null;
  panelRootsRevision: number;
  switching: boolean;
  transitioning: boolean;
  hDock: HDockPage;
  hVs: boolean;
  focusMode: boolean;
  settingsHost: HTMLElement | null;
  appShell: HTMLElement | null;
  settingsModal: boolean;
  settingsOpen: boolean;
  settingsReady: boolean;
  settingsVisible: boolean;
  settingsRightShown: boolean;
  settingsDocked: boolean;
  settingsPrepared: boolean;
  settingsDirty: boolean;
  observedCenterSplit: CenterSplitState;
  utilityPanel: string | null;
  primary(): SplitPaneRef;
  release(): void;
}

/** Acknowledge native settings tab requests once the owning DOM or unload is committed. */
export function useSettingsPanelAcknowledgements(surface: SettingsAcknowledgementSurface) {
  const current = useRef(surface);
  useLayoutEffect(() => { current.current = surface; }, [surface]);
  const { activeWorkspaceId, panelRootsRevision, switching, transitioning, hDock, hVs, focusMode,
    settingsHost, appShell, settingsModal, settingsOpen, settingsReady, settingsVisible, settingsRightShown,
    settingsDocked, settingsPrepared, settingsDirty, observedCenterSplit, utilityPanel } = surface;
  const [settingsPending, setSettingsPending] = useState<Array<{ requestId: string; workspaceId: string; rootsRevision: number; focus: boolean; existing: boolean; tabId?: string }>>([]);
  const [settingsClosePending, setSettingsClosePending] = useState<{ requestId: string; workspaceId: string; rootsRevision: number } | null>(null);
  const settingsClosingRef = useRef(false);
  const settingsOpeningRef = useRef(new Set<string>());
  useEffect(() => {
    if (!settingsPending.length) return;
    const remaining: typeof settingsPending = [];
    for (const request of settingsPending) {
      if (activeWorkspaceId !== request.workspaceId || switching || transitioning || panelRootsRevision !== request.rootsRevision) {
        settingsOpeningRef.current.delete(request.requestId);
        window.api.panel.replyOpenContent(request.requestId, { ok: false, outcome: 'unknown', error: 'Workspace changed; inspect the panel before retrying' });
        continue;
      }
      const host = settingsModal ? appShell : settingsHost;
      const page = host?.querySelector<HTMLElement>('.settings-page');
      const shown = request.tabId ? settingsRightShown : settingsVisible && !settingsDocked && (!hVs || focusMode || hDock === 'terminal');
      if (request.tabId && request.focus && settingsModal) {
        settingsOpeningRef.current.delete(request.requestId);
        window.api.panel.replyOpenContent(request.requestId, { ok: false, outcome: 'unknown', error: 'Settings modal opened; inspect the panel before retrying' });
        continue;
      }
      if (!settingsReady || !page?.isConnected || (request.focus && !settingsModal && !shown) ||
          (request.focus && settingsModal && !settingsOpen)) { remaining.push(request); continue; }
      let selectedRight = false;
      if (request.tabId) {
        let right: ReturnType<typeof readRightPanelState>;
        try { right = readRightPanelState(request.workspaceId); }
        catch {
          settingsOpeningRef.current.delete(request.requestId);
          window.api.panel.replyOpenContent(request.requestId, { ok: false, outcome: 'unknown', error: 'Settings tab unavailable; inspect the panel before retrying' });
          continue;
        }
        if (!right.tabs.some(tab => tab.id === request.tabId && tab.content.kind === 'utility' && tab.content.sel === 'settings')) {
          settingsOpeningRef.current.delete(request.requestId);
          window.api.panel.replyOpenContent(request.requestId, { ok: false, outcome: 'unknown', error: 'Settings tab changed; inspect the panel before retrying' });
          continue;
        }
        selectedRight = right.selectedTabId === request.tabId;
        if (request.focus && !selectedRight) { remaining.push(request); continue; }
      }
      if (request.focus) {
        if (readFileEditorStates(request.workspaceId).some(editor => editor.active && editor.unsaved)) {
          settingsOpeningRef.current.delete(request.requestId);
          window.api.panel.replyOpenContent(request.requestId, { ok: false, outcome: 'unknown', error: 'Editor state changed; inspect the panel before retrying' });
          continue;
        }
        const search = page.querySelector<HTMLInputElement>('input[type="search"]');
        search?.focus();
        if (!search || document.activeElement !== search) { remaining.push(request); continue; }
      }
      settingsOpeningRef.current.delete(request.requestId);
      window.api.panel.replyOpenContent(request.requestId, { ok: true, tabId: request.tabId ?? 'settings', existing: request.existing,
        selected: request.tabId ? selectedRight : shown || settingsModal });
    }
    if (remaining.length !== settingsPending.length) setSettingsPending(remaining);
  }, [settingsPending, settingsReady, settingsHost, settingsVisible, settingsRightShown, settingsDocked, settingsModal, settingsOpen, appShell, activeWorkspaceId, switching, transitioning, panelRootsRevision, hDock, hVs, focusMode]);
  useEffect(() => {
    const item = settingsClosePending;
    if (!item) return;
    if (activeWorkspaceId !== item.workspaceId || panelRootsRevision !== item.rootsRevision || switching || transitioning ||
        settingsOpen || settingsModal || settingsDirty || readFileEditorStates(item.workspaceId).some(editor => editor.active && editor.unsaved)) {
      settingsClosingRef.current = false;
      setSettingsClosePending(null);
      window.api.panel.replyCloseTab(item.requestId, { ok: false, outcome: 'unknown', error: 'Settings or workspace changed; inspect before retrying' });
      return;
    }
    const primary = current.current.primary();
    const state = getCenterSplitState();
    if (state.pendingLayout || getCenterSplitPaneRefs(primary, state).some(pane => pane.kind === 'utility' && pane.sel === 'settings')) return;
    if (settingsPrepared) { current.current.release(); return; }
    if (settingsReady) return;
    settingsClosingRef.current = false;
    setSettingsClosePending(null);
    window.api.panel.replyCloseTab(item.requestId, { ok: true, tabId: 'settings', closed: true });
  }, [settingsClosePending, observedCenterSplit, utilityPanel, settingsPrepared, settingsReady, settingsDirty,
    settingsOpen, settingsModal, activeWorkspaceId, switching, transitioning, panelRootsRevision]);

  return { settingsOpeningRef, settingsClosingRef, setSettingsPending, setSettingsClosePending };
}
