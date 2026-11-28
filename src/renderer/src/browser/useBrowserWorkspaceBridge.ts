import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BrowserTabsPayload } from '../../../shared/browser';
import { rightTabAppliesToSession, visibleRightTabs, type RightTab } from '../../../shared/rightWorkspace';
import { t } from '../../../shared/i18n';
import type { RightWorkspaceBridge } from '../rightWorkspace';
import type { SideToolsTab } from '../components/SideToolsSwitcher';
import { useIpcEvent } from '../hooks/useIpcEvent';

/** Keep the native browser tab shells owned by the right workspace in sync. */
export function useBrowserWorkspaceBridge({ bridge, payload, nativeReady, shown, onSideTab, requestShowWorkspace, onError }: {
  bridge: RightWorkspaceBridge | null;
  payload: BrowserTabsPayload;
  nativeReady: boolean;
  shown: boolean;
  onSideTab: (tab: SideToolsTab) => void;
  requestShowWorkspace: () => void;
  onError: (error: unknown) => void;
}): void {
  const bridgeRef = useRef(bridge);
  const errorRef = useRef(onError);
  useLayoutEffect(() => { bridgeRef.current = bridge; errorRef.current = onError; }, [bridge, onError]);
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const knownTabs = useRef(new Set<string>());
  const ownerSync = useRef(new Map<string, string>());
  const receivedInitial = useRef(false);
  const nativeActive = useRef<string | null>(null);
  const reconciledPayload = useRef<BrowserTabsPayload | null>(null);
  const snapshotBindings = useRef(new Set<string>());
  const openingWebTabs = useRef(new Map<string, Pick<RightTab, 'workspaceId' | 'sessionId' | 'scope'> & { url: string }>());
  const [openRevision, setOpenRevision] = useState(0);
  const [uiPresentation, setUiPresentation] = useState<{ sessionId: string; tabId: string } | null>(null);
  const visibleWebTabs = bridge ? visibleRightTabs(bridge.model).filter(tab => tab.content.kind === 'web' &&
    (tab.id === bridge.current?.id || bridge.splitPanes?.has(tab.id))) : [];
  useIpcEvent('uiWidget:present', setUiPresentation);
  useEffect(() => {
    if (!uiPresentation) return;
    if (!bridge) { onSideTab('browser'); requestShowWorkspace(); setUiPresentation(null); return; }
    if (!bridge.model.hydrated) return;
    if (bridge.model.sessionId !== uiPresentation.sessionId) { setUiPresentation(null); return; }
    const target = visibleRightTabs(bridge.model).find(tab => tab.content.kind === 'web' && tab.content.browserId === uiPresentation.tabId);
    if (!target) return;
    bridge.dispatch({ type: 'select', id: target.id });
    requestShowWorkspace(); setUiPresentation(null);
  }, [uiPresentation, bridge?.model, requestShowWorkspace, onSideTab]);
  useEffect(() => {
    if (!bridge || !bridge.model.hydrated.includes(bridge.model.workspaceId)) return;
    const previous = reconciledPayload.current;
    const payloadChanged = previous !== payload;
    const nativeIds = new Set(payload.tabs.map(tab => tab.id));
    const removed = [...knownTabs.current].filter(id => !nativeIds.has(id) && !bridge.browserTransaction?.manages(id));
    for (const id of removed) knownTabs.current.delete(id);
    if (removed.length) bridge.dispatch({ type: 'nativeClosed', browserIds: removed });
    const bindings = new Set<string>();
    snapshotBindings.current = bindings;
    for (const tab of payload.tabs) {
      if (bridge.model.retiredBrowserIds.includes(tab.id) || bridge.browserTransaction?.manages(tab.id, tab.panelReplayRequest)) continue;
      const parent = tab.openerId ? bridge.model.tabs.find(item => item.content.kind === 'web' && item.content.browserId === tab.openerId) : undefined;
      // The native popup may arrive in the same batch as its parent.
      if (tab.openerId && !parent && payload.tabs.some(item => item.id === tab.openerId)) continue;
      const owner = parent?.workspaceId ?? tab.workspaceId ?? bridge.model.workspaceId;
      const sessionId = parent?.sessionId ?? tab.sessionId ?? bridge.model.sessionId;
      const scope = parent?.scope ?? tab.scope;
      // Explicitly session-owned background pages must be tracked even when
      // their workspace has never been opened, so archive can release them.
      const ownerHydrated = bridge.model.hydrated.includes(owner);
      if (!ownerHydrated && !(scope === 'session' && tab.sessionId)) continue;
      const existing = bridge.model.tabs.find(item => item.content.kind === 'web' && item.content.browserId === tab.id);
      if (existing) {
        if (!payloadChanged) { knownTabs.current.add(tab.id); continue; }
        bridge.dispatch({ type: 'web', browserId: tab.id, url: tab.url, title: tab.title, historyKey: tab.panelHistoryKey,
          record: payloadChanged && tab.panelHistoryUserNavigation === true && (bridge.current?.id === existing.id || bridge.splitPanes?.has(existing.id)) && shown });
      } else if (!knownTabs.current.has(tab.id)) {
        // A snapshot can arrive before open() resolves. The reply identifies the exact new shell,
        // including when two requests target the same URL.
        if (tab.openInBackground && [...openingWebTabs.current.values()].some(request =>
          request.url === tab.url && request.workspaceId === tab.workspaceId && request.sessionId === tab.sessionId && request.scope === tab.scope)) continue;
        const pending = tab.openInBackground === undefined ? bridge.model.tabs.find(item => item.workspaceId === owner && item.content.kind === 'web' &&
          !item.content.browserId && !item.suspended && !bindings.has(item.id) && !openingWebTabs.current.has(item.id) && item.content.url === tab.url &&
          (scope === undefined || item.scope === scope) && (tab.sessionId === undefined && !parent || rightTabAppliesToSession(item, sessionId))) : undefined;
        if (pending) {
          bindings.add(pending.id);
          bridge.dispatch({ type: 'bindWeb', id: pending.id, browserId: tab.id });
        } else {
          const userOpen = receivedInitial.current && (tab.panelUserOpen ?? tab.openInBackground === false);
          bridge.dispatch({ type: 'openOwned', workspaceId: owner, sessionId, scope, content: { kind: 'web', browserId: tab.id, url: tab.url, title: tab.title },
            focus: ownerHydrated && receivedInitial.current && !tab.openInBackground, record: userOpen,
            origin: userOpen ? 'user' : 'unknown', webHistoryKey: tab.panelHistoryKey });
          if (receivedInitial.current && !tab.openInBackground && owner === bridge.model.workspaceId && (scope === 'workspace' || sessionId === bridge.model.sessionId)) requestShowWorkspace();
        }
      }
      knownTabs.current.add(tab.id);
    }
    if (receivedInitial.current && !bridge.browserTransaction?.busy && payload.activeId !== nativeActive.current && !removed.length) {
      const target = visibleRightTabs(bridge.model).find(tab => tab.content.kind === 'web' && tab.content.browserId === payload.activeId);
      if (target && target.id !== bridge.current?.id) bridge.dispatch({ type: 'select', id: target.id });
    }
    nativeActive.current = payload.activeId;
    reconciledPayload.current = payload;
    // An empty restored set is still an initialized owner. Its first subsequent open must focus.
    if (nativeReady) receivedInitial.current = true;
  }, [payload, nativeReady, openRevision, bridge?.model.hydrated, bridge?.model.tabs, bridge?.model.workspaceId, bridge?.model.sessionId, bridge?.browserTransaction?.busy, shown]);
  useEffect(() => {
    if (!bridge || !nativeReady) return;
    for (const item of bridge.model.tabs) {
      if (item.suspended || item.content.kind !== 'web' || !item.content.browserId) continue;
      const browserId = item.content.browserId;
      const tab = payload.tabs.find(value => value.id === browserId);
      if (!tab) continue;
      const { scope } = item;
      if (tab.workspaceId === item.workspaceId && tab.sessionId === item.sessionId && tab.scope === scope) {
        ownerSync.current.delete(tab.id);
        continue;
      }
      const owner = { id: tab.id, workspaceId: item.workspaceId, sessionId: item.sessionId, scope } as const;
      const key = JSON.stringify(owner);
      if (ownerSync.current.get(tab.id) === key) continue;
      ownerSync.current.set(tab.id, key);
      void window.api.browser.setOwner(owner).then(result => {
        if (!result.ok && ownerSync.current.get(tab.id) === key) ownerSync.current.delete(tab.id); // A concurrent close can retire the tab.
      }).catch(error => {
        if (ownerSync.current.get(tab.id) === key) ownerSync.current.delete(tab.id);
        if (live.current) errorRef.current(error);
      });
    }
  }, [bridge?.model.tabs, payload.tabs, nativeReady]);
  useEffect(() => {
    if (!bridge || !shown || !nativeReady || !bridge.model.hydrated.includes(bridge.model.workspaceId) || bridge.browserTransaction?.busy) return;
    for (const tab of visibleWebTabs) {
      if (tab.content.kind !== 'web' || tab.content.browserId || snapshotBindings.current.has(tab.id) || openingWebTabs.current.has(tab.id)) continue;
      const { id, workspaceId, sessionId, scope } = tab;
      const request = { workspaceId, sessionId, scope, url: tab.content.url };
      openingWebTabs.current.set(id, request);
      void window.api.browser.open({ ...request, background: true, restoreShell: true }).then(async ({ id: browserId }) => {
        const latest = bridgeRef.current;
        if (!live.current || !latest) {
          const result = await window.api.browser.close({ id: browserId });
          if (!result.ok) throw new Error(t('关闭标签页'));
          return;
        }
        if (latest.model.retiredBrowserIds.includes(browserId)) return;
        const target = latest.model.tabs.find(item => item.id === id && !item.suspended);
        if (target?.content.kind === 'web' && !target.content.browserId) {
          latest.dispatch({ type: 'bindWeb', id, browserId });
        } else {
          const result = await window.api.browser.close({ id: browserId });
          if (!result.ok) throw new Error(t('关闭标签页'));
          latest.dispatch({ type: 'nativeClosed', browserIds: [browserId] });
        }
      }).catch(error => {
        if (live.current) errorRef.current(error);
        else console.error('Failed to release a restored browser tab:', error);
      }).finally(() => {
        openingWebTabs.current.delete(id);
        if (live.current) setOpenRevision(revision => revision + 1);
      });
    }
  }, [bridge?.current?.id, bridge?.model.tabs, bridge?.model.hydrated, bridge?.splitPanes, shown, nativeReady, bridge?.browserTransaction?.busy]);

}
