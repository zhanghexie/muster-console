import { useRightExtensionNavigation } from '../hooks/useRightExtensionNavigation';
import { useRightSessionArchiveLifecycle } from '../hooks/useRightSessionArchiveLifecycle';
import { useAgentCenterFileSurface } from '../hooks/useAgentCenterFileSurface';
import { useRightWorkspacePersistence } from '../hooks/useRightWorkspacePersistence';
import { useRightBookmarks } from '../hooks/useRightBookmarks';
import { useAgentRightPanelControl, useAgentRightPanelCommands } from '../hooks/useAgentRightPanelControl';
import { useRightWorkspaceFileRequest } from '../hooks/useRightWorkspaceFileRequest';
import { useRightTurnReviewRequest } from '../hooks/useRightTurnReviewRequest';
import { useRightPinRequests } from '../hooks/useRightPinRequests';
import { useRightWorkspaceFileClose } from '../hooks/useRightWorkspaceFileClose';
import { usePendingAgentRightOpens } from '../hooks/usePendingAgentRightOpens';
import { useRightPanelPublication } from '../hooks/useRightPanelPublication';
import { useArchivedRightTabsSync } from '../hooks/useArchivedRightTabsSync';
import { useRightBrowserHistoryRetention } from '../hooks/useRightBrowserHistoryRetention';
import { useScopedState } from '../hooks/useScopedState';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { BrandLoading } from '../components/BrandLoader';
import React, { Suspense, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { randomUuid } from '../../../shared/randomUuid';
import { IconChat, IconLayout, IconPlus, IconRefresh, IconTerminal, IconWrench } from '../components/icons';
import { runSessionRestart, sessionRestartActions } from '../sessionRestartActions';
import { centerFileDockKey, releaseCenterFileDock, RightDockHost, rightDockKey, rightDockSnapshot, showInCenter } from '../rightDock';
import { useUiStore, useWorkspaceStore, useSessionStore, useRuntimesStore } from '../store';
import { useWorkspaceFile } from '../hooks/useWorkspaceFile';
import { useKeybinding } from '../keybindings/KeybindingHost';
import { RightWorkspaceContext, rightToolbarHosts, type RightContentToolbarHosts, type RightWorkspaceBridge } from '../rightWorkspace';
import { readArchivedRightTabs } from '../archivedRightTabs';
import type { RightAction } from '../../../shared/rightWorkspace';
import { activeRightTab, initialRightWorkspace, planRightHistory, projectRightTabs, reduceRightWorkspace, rightContentKey, rightResources, rightScope, visibleRightTabs, type ResourcePanel, type RightContent, type RightOpenScope, type RightTab, type RightWebReplay } from '../../../shared/rightWorkspace';
import { RightWorkspaceToolbar, RightWorkspaceContentToolbar } from '../components/RightWorkspaceToolbar';
import { BookmarksPanel } from '../components/BookmarksPanel';
import { ErrorTip } from '../components/ErrorTip';
import type { FilesPanelHandle } from './FilesPanel';
import { SplitPane } from '../components/SplitPane';
import { setExtensionPlacement, useExtensionWorkbenchNavigation } from '../extensionWorkbench';
import { ExtensionTabHost, extensionSurfaceKey } from '../components/ExtensionSurface';
import { usePresence } from '../components/motion';
import { usePaneFullscreen } from '../hooks/usePaneFullscreen';
import { rightLayoutBeside, type RightPanelSplit } from '../../../shared/rightPanelLayout';
import { isBookmarkUrl } from '../../../shared/bookmarks';
import { previewKindForPath } from '../../../shared/filePreview';
import { workspaceFileKey } from '../../../shared/workspaceRoots';
import { publishPaletteRightWorkspace, type PaletteRightTarget } from '../paletteRightWorkspace';
import { useRightWorkspaceSplit } from '../hooks/useRightWorkspaceSplit';
import { RightWorkspaceSnapPicker, RightWorkspaceSplitControls, type RightSnapSource } from '../components/RightWorkspaceSplitControls';
import { isWebGateway } from '../webGatewayEnvironment';

const FilesPanel = React.lazy(() => import('./FilesPanel').then(m => ({ default: m.FilesPanel })));
const GitPanel = React.lazy(() => import('./GitPanel').then(m => ({ default: m.GitPanel })));
const BrowserPage = React.lazy(() => import('../components/BrowserPage').then(m => ({ default: m.BrowserPage })));
const IndependentDiff = React.lazy(() => import('./IndependentDiff').then(m => ({ default: m.IndependentDiff })));
const TurnReviewPanel = React.lazy(() => import('./TurnReviewPanel').then(m => ({ default: m.TurnReviewPanel })));
interface TabOperation {
  browsers: Set<string>;
  requests: Set<string>;
  extensions: string[];
}

function SideToolsPanelInner({ active, pageVisible = true, gitEverActive, transitioning = false, settingsDirty = false, closeViewRef }: {
  active: boolean; pageVisible?: boolean; gitEverActive: boolean; transitioning?: boolean;
  settingsDirty?: boolean; closeViewRef?: React.Ref<(browserId?: string) => void>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const remote = isWebGateway();
  const { activeWorkspaceId, workspaces } = useWorkspaceStore();
  const { activeId, sessions: allSessions } = useSessionStore();
  const workspace = workspaces.find(w => w.id === (activeWorkspaceId ?? workspaces[0]?.id));
  const workspaceId = workspace?.id ?? '', sessionId = activeId ?? '';
  const navigation = useExtensionWorkbenchNavigation(workspaceId);
  const rootScope = JSON.stringify([workspaceId, workspace?.rootsRevision ?? 0]);
  const { cfg, ready, patch, workspaceId: configWorkspaceId } = useWorkspaceFile();
  const { openWorkspaceFile, clearOpenWorkspaceFile, openTurnReview, clearTurnReview, flashTip, requestShowWorkspace } = useUiStore();
  const { runtimes } = useRuntimesStore();
  const [archiveLoad] = useState(readArchivedRightTabs);
  const [model, dispatchModel] = useReducer(reduceRightWorkspace, undefined, () => reduceRightWorkspace(initialRightWorkspace(workspaceId, sessionId), { type: 'restoreArchived', tabs: archiveLoad.tabs }));
  const bookmarkScope = JSON.stringify([workspaceId, workspace?.controlRoot ?? workspace?.path, workspace?.rootsRevision ?? 0]);
  const bookmarks = useRightBookmarks({ workspaceId, activeWorkspaceId, ready, configWorkspaceId, scope: bookmarkScope, dispatch: dispatchModel, hydrated: model.hydrated, defaultsVersion: model.bookmarkDefaultsVersion, flashTip });
  const dispatch = useCallback((action: RightAction): void => {
    if (action.type === 'bookmarkChange') bookmarks.change(action);
    else dispatchModel(action);
  }, [bookmarks.change]);
  const operation = useRef<TabOperation | null>(null);
  const [operationBusy, setOperationBusy] = useState(false);
  if (model.workspaceId !== workspaceId || model.sessionId !== sessionId) dispatch({ type: 'scope', workspaceId, sessionId });
  const reconcileExtensions = useRightExtensionNavigation(workspaceId, operation, dispatch);
  useRightBrowserHistoryRetention(model, remote);
  const modelRef = useRef(model); modelRef.current = model;
  const rightSplitRef = useRef<RightPanelSplit | null>(null);
  const panelReadRef = useRef({ ready, configWorkspaceId });
  panelReadRef.current = { ready, configWorkspaceId };
  useAgentRightPanelControl(modelRef, rightSplitRef, panelReadRef, dispatch);
  const scopeIdentity = JSON.stringify([rootScope, sessionId]);
  const scopeEpoch = useRef({ identity: scopeIdentity, epoch: 0 });
  if (scopeEpoch.current.identity !== scopeIdentity) scopeEpoch.current = { identity: scopeIdentity, epoch: scopeEpoch.current.epoch + 1 };
  const requestScopeRef = useRef(''); requestScopeRef.current = JSON.stringify(scopeEpoch.current);
  const trackAgentOpen = usePendingAgentRightOpens(model, requestScopeRef.current);
  useAgentCenterFileSurface(modelRef, panelReadRef, dispatch);
  useRightPanelPublication(model, workspaceId);
  const filesRef = useRef<FilesPanelHandle | null>(null);
  const flushers = useRef(new Map<string, () => Promise<void>>());
  useRightWorkspaceFileClose(modelRef, flushers, dispatch);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [location, setLocation] = useState<HTMLDivElement | null>(null);
  const [gitReveal, setGitReveal] = useScopedState<{ path: string; nonce: number; workspaceId: string } | null>([rootScope], null);
  const [filesHost, setFilesHost] = useState<HTMLDivElement | null>(null);
  const [gitHost, setGitHost] = useState<HTMLDivElement | null>(null);
  const [browserHost, setBrowserHost] = useState<HTMLDivElement | null>(null);
  const current = activeRightTab(model), tabs = visibleRightTabs(model), resources = rightResources(model);
  const fullscreenRoot = useRef<HTMLDivElement>(null);
  const fullscreenSelection = useRef(false);
  const fullscreen = usePaneFullscreen<string>(JSON.stringify([rootScope, sessionId]), fullscreenRoot,
    id => activeRightTab(modelRef.current)?.id === id && !transitioning);
  const full = fullscreen.target != null;
  const contentActive = active || full, contentVisible = pageVisible || full;
  useLayoutEffect(() => {
    if (!fullscreen.target || fullscreenSelection.current) return;
    if (!current) void fullscreen.exit();
    else if (current.id !== fullscreen.target) void fullscreen.enter(current.id);
  }, [current?.id, fullscreen.target, fullscreen.enter, fullscreen.exit]);
  useIpcEvent('browser:escape', event => {
    if (fullscreen.target && current?.content.kind === 'web' && current.content.browserId === event.tabId) void fullscreen.exit();
  });
  const history = model.histories[rightScope(model)], presence = usePresence(!resources.collapsed);
  useArchivedRightTabsSync(model, archiveLoad);
  const saveError = useRightWorkspacePersistence({ model, workspaceId, configWorkspaceId, ready,
    config: cfg.rightWorkspace, patch, dispatch: dispatchModel });
  const open = useCallback((content: RightContent, source: 'preview' | 'keep' = 'keep', scope: RightOpenScope = 'workspace') => dispatch({ type: 'open', content, source, scope }), []);
  useRightTurnReviewRequest(openTurnReview, clearTurnReview, workspaceId, sessionId, modelRef, dispatch);
  const registerFile = useCallback((id: string, flush: (() => Promise<void>) | null) => { if (flush) flushers.current.set(id, flush); else flushers.current.delete(id); }, []);
  const startTabOperation = useCallback((affected: RightTab[]): TabOperation => {
    const op = {
      browsers: new Set(affected.flatMap(tab => tab.content.kind === 'web' && tab.content.browserId ? [tab.content.browserId] : [])),
      requests: new Set<string>(),
      extensions: affected.flatMap(tab => tab.content.kind === 'extension' ? [tab.content.nodeId] : [])
    };
    operation.current = op;
    setOperationBusy(true);
    return op;
  }, []);
  const finishTabOperation = useCallback(() => {
    operation.current = null;
    setOperationBusy(false);
    reconcileExtensions();
  }, [reconcileExtensions]);
  const flushClosingFiles = useCallback(async (closing: RightTab[]) => {
    for (const tab of closing) {
      if (tab.content.kind !== 'file' && tab.content.kind !== 'image') continue;
      if (rightDockSnapshot().docked.has(centerFileDockKey(tab.id))) throw new Error(t('文件正在中栏使用'));
      await flushers.current.get(tab.id)?.();
    }
  }, [t]);
  const closeTabs = useCallback(async (ids: string[]) => {
    if (operation.current) return;
    const before = modelRef.current;
    const closing = visibleRightTabs(before).filter(tab => ids.includes(tab.id));
    if (!closing.length) return;
    if (settingsDirty && closing.some(tab => tab.content.kind === 'utility' && tab.content.sel === 'settings')) {
      flashTip(t('设置正在使用或有未保存的更改'));
      return;
    }
    const scope = rightScope(before), epoch = requestScopeRef.current;
    const op = startTabOperation(closing);
    const closed: string[] = [];
    try {
      await flushClosingFiles(closing);
      for (const tab of closing) {
        if (requestScopeRef.current !== epoch) break;
        const current = modelRef.current.tabs.find(item => item.id === tab.id && !item.suspended);
        if (!current || rightContentKey(current.content) !== rightContentKey(tab.content)) continue;
        if (current.content.kind === 'extension') await setExtensionPlacement(current.workspaceId, current.content.nodeId, 'center');
        if (current.content.kind === 'web' && current.content.browserId) {
          op.browsers.add(current.content.browserId);
          const result = await window.api.browser.close({ id: current.content.browserId });
          if (!result.ok) throw new Error(t('关闭标签页'));
          // The close acknowledgement also covers a navigation whose last push
          // arrived while this tab was held by the close operation.
          if (result.tab?.panelHistoryKey) {
            const page = result.tab;
            flushSync(() => dispatch({ type: 'web', browserId: page.id, url: page.url, title: page.title, historyKey: page.panelHistoryKey,
              record: page.panelHistoryUserNavigation === true && requestScopeRef.current === epoch && activeRightTab(modelRef.current)?.id === tab.id }));
          }
        }
        closed.push(tab.id);
      }
    } catch (error) {
      flashTip(String(error instanceof Error ? error.message : error));
    } finally {
      if (closed.length) flushSync(() => dispatch({ type: 'close', ids: closed, scope }));
      finishTabOperation();
    }
  }, [finishTabOperation, flashTip, flushClosingFiles, settingsDirty, startTabOperation, t]);
  useImperativeHandle(closeViewRef, () => (browserId?: string) => {
    const selected = activeRightTab(modelRef.current);
    if (!contentActive || transitioning || !selected) return;
    if (browserId && (selected.content.kind !== 'web' || selected.content.browserId !== browserId)) return;
    void closeTabs([selected.id]);
  });
  const selectRightTab = useCallback((id: string): boolean => {
    if (operation.current) return false;
    const tab = visibleRightTabs(modelRef.current).find(item => item.id === id);
    if (!tab) return false;
    if (tab.content.kind === 'file' || tab.content.kind === 'image') {
      const released = releaseCenterFileDock(tab.id);
      if (!released.ok) { flashTip(released.error); return false; }
    }
    dispatch({ type: 'select', id });
    return true;
  }, [flashTip]);
  const navigate = useCallback(async (dir: -1 | 1) => {
    if (operation.current) return;
    const initial = planRightHistory(modelRef.current, dir);
    if (!initial) return;
    const op = startTabOperation([...initial.remove, ...initial.insert.map(item => item.tab)]);
    const prepared: RightWebReplay[] = [];
    const created: string[] = [];
    const closed: string[] = [];
    const moved: Array<{ tab: RightTab; previous: 'tab' | 'center' }> = [];
    try {
      await flushClosingFiles(initial.remove);
      const plan = planRightHistory(modelRef.current, dir, initial.scope, initial.command);
      if (!plan) throw new Error(t('标签页状态已变化，请重试'));
      const selected = plan.insert.find(({ tab }) => tab.id === plan.selected)?.tab ?? modelRef.current.tabs.find(tab => tab.id === plan.selected);
      if (selected && (selected.content.kind === 'file' || selected.content.kind === 'image')) {
        const released = releaseCenterFileDock(selected.id);
        if (!released.ok) throw new Error(released.error);
      }
      for (const { tab } of plan.insert) {
        if (tab.content.kind !== 'web') continue;
        const live = plan.remove.find(item => item.id === tab.id);
        if (live?.content.kind === 'web' && live.content.browserId && live.webHistoryKey === tab.webHistoryKey && live.content.url === tab.content.url) continue;
        const requestId = randomUuid();
        op.requests.add(requestId);
        const result = await window.api.browser.replayPanelHistory({ requestId, browserId: tab.content.browserId || undefined,
          historyKey: tab.webHistoryKey, url: tab.content.url, workspaceId: tab.workspaceId, sessionId: tab.sessionId, scope: tab.scope });
        op.browsers.add(result.id);
        if (result.id !== tab.content.browserId) created.push(result.id);
        prepared.push({ tabId: tab.id, browserId: result.id, historyKey: result.panelHistoryKey, title: result.title, url: result.url });
      }
      for (const { tab } of plan.insert) {
        if (tab.content.kind === 'extension' && !plan.remove.some(old => old.id === tab.id)) {
          await setExtensionPlacement(tab.workspaceId, tab.content.nodeId, 'tab');
          moved.push({ tab, previous: 'center' });
        }
      }
      for (const tab of plan.remove) {
        if (tab.content.kind === 'extension' && !plan.insert.some(item => item.tab.id === tab.id)) {
          await setExtensionPlacement(tab.workspaceId, tab.content.nodeId, 'center');
          moved.push({ tab, previous: 'tab' });
        }
      }
      flushSync(() => {});
      if (!planRightHistory(modelRef.current, dir, initial.scope, initial.command)) throw new Error(t('标签页状态已变化，请重试'));
      for (const tab of plan.remove) {
        if (tab.content.kind !== 'web' || !tab.content.browserId) continue;
        const target = plan.insert.find(item => item.tab.id === tab.id)?.tab.content;
        const binding = prepared.find(item => item.tabId === tab.id)?.browserId ?? (target?.kind === 'web' ? target.browserId : undefined);
        if (binding === tab.content.browserId) continue;
        const result = await window.api.browser.close({ id: tab.content.browserId });
        if (!result.ok) throw new Error(t('关闭标签页'));
        closed.push(tab.content.browserId);
      }
      if (!planRightHistory(modelRef.current, dir, initial.scope, initial.command)) throw new Error(t('标签页状态已变化，请重试'));
      flushSync(() => dispatch({ type: 'history', dir, scope: plan.scope, command: plan.command, web: prepared }));
    } catch (error) {
      const cleanup = await Promise.allSettled([
        ...created.map(id => window.api.browser.close({ id })),
        ...moved.reverse().map(({ tab, previous }) => tab.content.kind === 'extension' && setExtensionPlacement(tab.workspaceId, tab.content.nodeId, previous))
      ]);
      if (closed.length || created.length) flushSync(() => dispatch({ type: 'nativeClosed', browserIds: [...closed, ...created] }));
      flashTip([String(error instanceof Error ? error.message : error), ...cleanup.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : [])].join('\n'));
    } finally {
      finishTabOperation();
    }
  }, [finishTabOperation, flashTip, flushClosingFiles, startTabOperation, t]);
  const selectResource = useCallback((panel: ResourcePanel) => dispatch({ type: 'resources', panel }), []);
  useKeybinding('sideTools.files', () => selectResource('files'), active);
  useKeybinding('sideTools.git', () => selectResource('git'), active);
  useKeybinding('sideTools.browser', () => selectResource('browser'), active);

  // ── 固定到右侧：会话 / 内置工具标签由左栏与中栏请求，项目内共享；视图由中栏 DockSurface 移入 ──
  const sessionsRef = useRef(allSessions ?? []); sessionsRef.current = allSessions ?? [];
  const runtimesRef = useRef(runtimes); runtimesRef.current = runtimes;
  useRightSessionArchiveLifecycle(model, modelRef, sessionsRef, flushers, dispatch, flashTip);
  useRightPinRequests(modelRef, sessionsRef, runtimesRef, dispatch, requestShowWorkspace);
  const dockedTabs = projectRightTabs(model).filter(tab => tab.content.kind === 'session' || tab.content.kind === 'utility');
  useKeybinding('sideTools.back', () => navigate(-1), active);
  useKeybinding('sideTools.forward', () => navigate(1), active);
  const fileRequest = useRightWorkspaceFileRequest(openWorkspaceFile, clearOpenWorkspaceFile, filesRef, requestScopeRef, workspaceId, flashTip);
  const split = useRightWorkspaceSplit(scopeIdentity, tabs, current?.id, full, selectRightTab);
  rightSplitRef.current = split.snapshot;
  const paneStyles = split.styles;
  const splitBody = useRef<HTMLDivElement | null>(null);
  const focusPaneRef = useRef<(event: Event) => void>(() => {});
  const focusPaneListener = useCallback((event: Event) => focusPaneRef.current(event), []);
  const attachSplitBody = useCallback((node: HTMLDivElement | null) => {
    const previous = splitBody.current;
    previous?.removeEventListener('pointerdown', focusPaneListener, true);
    previous?.removeEventListener('focusin', focusPaneListener, true);
    splitBody.current = node;
    node?.addEventListener('pointerdown', focusPaneListener, true);
    node?.addEventListener('focusin', focusPaneListener, true);
  }, [focusPaneListener]);
  const [snapSource, setSnapSource] = useScopedState<(RightSnapSource & { scope: string }) | null>([scopeIdentity, full, transitioning, operationBusy], null);
  const dismissSnap = useCallback(() => setSnapSource(null), []);
  const snap = !full && !transitioning && !operationBusy && snapSource?.scope === scopeIdentity &&
    tabs.some(tab => tab.id === snapSource.id) ? snapSource : null;
  const paletteState = useRef({ full, transitioning, split, scopeIdentity });
  paletteState.current = { full, transitioning, split, scopeIdentity };
  const openFromPalette = async (target: PaletteRightTarget, beside: boolean): Promise<boolean> => {
    const scope = requestScopeRef.current, before = modelRef.current;
    const allowed = () => requestScopeRef.current === scope && !operation.current &&
      !paletteState.current.full && !paletteState.current.transitioning && before.workspaceId === modelRef.current.workspaceId;
    if (!allowed() || remote || !ready || configWorkspaceId !== before.workspaceId) return false;
    const find = (predicate: (tab: RightTab) => boolean) => visibleRightTabs(modelRef.current).find(predicate);
    const stage = (content: RightContent): void => flushSync(() => dispatch({ type: 'openOwned',
      workspaceId: before.workspaceId, sessionId: before.sessionId, content, scope: 'workspace', focus: false, origin: 'user', record: true }));
    let tab: RightTab | undefined;
    if (target.kind === 'tab') tab = find(candidate => candidate.id === target.id && rightContentKey(candidate.content) === target.contentKey);
    else if (target.kind === 'bookmark') {
      if (!isBookmarkUrl(target.url)) return false;
      const matches = (candidate: RightTab) => candidate.content.kind === 'web' && candidate.content.url === target.url;
      tab = find(matches);
      if (!tab) {
        const result = await window.api.browser.open({ url: target.url, workspaceId: before.workspaceId, sessionId: before.sessionId, scope: 'workspace', background: true });
        if (!allowed()) return false;
        const hasBrowserId = (candidate: RightTab) => candidate.content.kind === 'web' && candidate.content.browserId === result.id;
        if (!find(hasBrowserId)) stage({ kind: 'web', browserId: result.id, url: target.url, title: '' });
        tab = find(hasBrowserId);
      }
    } else {
      const { fileRef, line } = target;
      if (fileRef.workspaceId !== before.workspaceId) return false;
      const matches = (candidate: RightTab) => (candidate.content.kind === 'file' || candidate.content.kind === 'image') &&
        !!candidate.content.fileRef && workspaceFileKey(candidate.content.fileRef) === workspaceFileKey(fileRef);
      tab = find(matches);
      if (!tab || line) {
        const result = await window.api.fs.statRef(fileRef);
        if (!allowed()) return false;
        if (!result.ok) throw new Error(result.error);
        if (result.isDirectory) return false;
        stage({ kind: previewKindForPath(fileRef.relativePath) === 'image' ? 'image' : 'file', path: fileRef.relativePath, fileRef,
          ...(line ? { line, revealNonce: Date.now() } : {}) });
        tab = find(matches);
      }
    }
    if (!tab || !allowed()) return false;
    const id = tab.id, currentLayout = paletteState.current;
    const layout = beside ? rightLayoutBeside({ selectedTabId: activeRightTab(modelRef.current)?.id ?? null, split: currentLayout.split.snapshot }, id) : undefined;
    if (layout === null) setSnapSource({ id, scope: currentLayout.scopeIdentity, replaceOccupied: true });
    else {
      if (!selectRightTab(id)) return false;
      if (layout) currentLayout.split.apply(layout);
    }
    requestShowWorkspace();
    return true;
  };
  const paletteOpen = useRef(openFromPalette);
  useLayoutEffect(() => { paletteOpen.current = openFromPalette; });
  useLayoutEffect(() => publishPaletteRightWorkspace({ model, bookmarkError: bookmarks.error, open: (target, beside) => paletteOpen.current(target, beside) }), [model, bookmarks.error]);
  useAgentRightPanelCommands({ modelRef, panelReadRef, dispatch, sessionsRef, runtimesRef, requestScopeRef, trackAgentOpen,
    transitioning, full, operation, snap: !!snap, splitBody, navigation, split });
  const shown = (id: string) => current?.id === id || !!paneStyles?.has(id);
  const isWebVisible = tabs.some(tab => tab.content.kind === 'web' && shown(tab.id));
  // Physical host listeners also see focus from portal-owned toolbars.
  focusPaneRef.current = (event: Event) => {
    if (!split.visible || !contentActive) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('.right-pane-close')) return;
    const pane = target.closest<HTMLElement>('[data-right-split-tab]');
    if (!pane || pane.getAttribute('aria-hidden') === 'true') return;
    const id = pane.dataset.rightSplitTab;
    if (id && id !== activeRightTab(modelRef.current)?.id) selectRightTab(id);
  };
  const paneProps = (id: string) => ({
    style: paneStyles?.get(id),
    'data-right-split-tab': id,
    'aria-hidden': !shown(id),
    ...(!shown(id) ? { inert: '' } : {})
  });
  const [splitToolbars, setSplitToolbars] = useState(() => new Map<string, RightContentToolbarHosts>());
  const registerSplitToolbar = useCallback((id: string, region: keyof RightContentToolbarHosts, node: HTMLElement | null) => {
    setSplitToolbars(previous => {
      const hosts = previous.get(id) ?? { toolbar: null, location: null };
      if (hosts[region] === node) return previous;
      const next = new Map(previous);
      const updated = { ...hosts, [region]: node };
      if (updated.toolbar || updated.location) next.set(id, updated);
      else next.delete(id);
      return next;
    });
  }, []);
  const bridge = useMemo<RightWorkspaceBridge>(() => ({
    model, current, splitPanes: paneStyles, splitToolbars, toolbar, location, resourceHosts: { files: filesHost, git: gitHost, browser: browserHost }, open, dispatch, registerFile,
    browserTransaction: { busy: operationBusy, manages: (id, request) => !!operation.current &&
      (operation.current.browsers.has(id) || (!!request && operation.current.requests.has(request))) }
  }), [model, current, paneStyles, splitToolbars, toolbar, location, filesHost, gitHost, browserHost, open, registerFile, operationBusy]);
  const web = current?.content.kind === 'web';
  const dockedChrome = dockedTabs.filter(tab => shown(tab.id)).map(tab => {
    const docked = tab.content;
    if (docked.kind !== 'session' && docked.kind !== 'utility') return null;
    const session = docked.kind === 'session' ? (allSessions ?? []).find(item => item.id === docked.sessionId) : undefined;
    const hosts = rightToolbarHosts(bridge, tab.id);
    return <React.Fragment key={tab.id}>
    {hosts?.location ? createPortal(<div className="right-git-location">
      {docked.kind === 'utility' ? <IconWrench size={14}/> : docked.chat ? <IconChat size={14}/> : <IconTerminal size={14}/>}
      <span className="right-full-path" title={session?.cwd}>{docked.kind === 'utility' ? t(docked.title) : session?.cwd ?? docked.title}</span>
      {session?.status === 'exited' ? <span className="right-file-status">{t('已退出')}</span> : null}
    </div>, hosts.location) : null}
    {hosts?.toolbar ? createPortal(<>
      {session && (session.status === 'idle' || session.status === 'exited') &&
        docked.kind === 'session' && !docked.chat ? sessionRestartActions(session, runtimes, t).map(action => (
          <button key={action.id} type="button" className="right-icon" title={action.label} aria-label={action.label}
            onClick={() => void runSessionRestart(session.id, action.id).catch(error => flashTip(String(error)))}>
            {action.id === 'new-conversation' ? <IconPlus size={14}/> : <IconRefresh size={14}/>}
          </button>
        )) : null}
      <button type="button" className="right-icon" title={t('移回中栏')} aria-label={t('移回中栏')} onClick={() => {
        dispatch({ type: 'close', ids: [tab.id] });
        void showInCenter(docked.kind === 'session' ? { kind: 'session', sessionId: docked.sessionId } : { kind: 'utility', sel: docked.sel }).catch(error => flashTip(String(error)));
      }}><IconLayout size={14}/></button>
    </>, hosts.toolbar) : null}
  </React.Fragment>;
  });
  const content = <div className="right-workspace-main" {...(operationBusy ? { inert: '' } : {})}>
    {!split.visible && current?.content.kind !== 'extension' && <RightWorkspaceContentToolbar toolbarRef={setToolbar} locationRef={setLocation}/>}
    {fileRequest.timedOut && <div className="ui-row">
      <span role="alert">{t('文件面板加载超时。')}</span>
      <button type="button" className="ui-btn tiny" onClick={fileRequest.retry}>{t('重新打开文件')}</button>
    </div>}
    <div ref={attachSplitBody} className={`right-workspace-content${split.visible ? ' is-split' : ''}`}>
    {gitEverActive ? <Suspense fallback={<div className="right-empty"><BrandLoading>{t('加载中…')}</BrandLoading></div>}>
      <FilesPanel ref={fileRequest.attachFiles} active={contentActive} sideTab={resources.panel} onSideTab={selectResource}/>
      {projectRightTabs(model).filter(tab => !tab.suspended && (tab.content.kind === 'git' || tab.content.kind === 'diff' || tab.content.kind === 'review')).map(tab => {
        // Git and review descendants keep their original tab-specific toolbar
        // contract while the shared tab model remains authoritative.
        const hosts = rightToolbarHosts(bridge, tab.id);
        const tabBridge = split.visible && hosts ? { ...bridge, ...hosts, current: tab } : bridge;
        return <div key={`${rootScope}:${tab.id}`} className={`right-content-page xfade${shown(tab.id) ? ' is-shown' : ''}`} {...paneProps(tab.id)}>
        <RightWorkspaceContext.Provider value={tabBridge}>{tab.content.kind === 'git' ? <GitPanel active={current?.id === tab.id && contentActive} layout="content" tabId={tab.id} fixedRepoPath={tab.content.repoPath} revealAbs={current?.id === tab.id && gitReveal?.workspaceId === workspaceId ? gitReveal : null}/> : tab.content.kind === 'diff' ? <IndependentDiff content={tab.content} active={current?.id === tab.id && contentActive}/> : tab.content.kind === 'review' ? <TurnReviewPanel content={tab.content} active={current?.id === tab.id && contentActive}/> : null}</RightWorkspaceContext.Provider>
        </div>;
      })}
    </Suspense> : null}
    {dockedTabs.map(tab => {
      const content = tab.content as Extract<RightContent, { kind: 'session' | 'utility' }>;
      const dockKey = rightDockKey(content.kind === 'session' ? { kind: 'session', sessionId: content.sessionId } : { kind: 'utility', sel: content.sel })!;
      const missing = content.kind === 'session' && !(allSessions ?? []).some(s => s.id === content.sessionId);
      return <div key={tab.id} className={`right-content-page right-dock-page xfade${shown(tab.id) ? ' is-shown' : ''}`} {...paneProps(tab.id)}>
        {!tab.deferredDock ? <RightDockHost dockKey={dockKey} hostKey={tab.id} shown={contentVisible && shown(tab.id)}/> : null}
        {missing ? <div className="right-empty"><span>{t('会话不存在或尚未加载')}</span></div> : null}
      </div>;
    })}
    {dockedChrome}
    <div className={`right-content-page right-browser-stack xfade${isWebVisible ? ' is-shown' : ''}`} aria-hidden={!isWebVisible}>
      {remote ? (isWebVisible && <div className="right-empty"><span>{t('内置浏览器仅在 Muster 桌面应用中可用。请在桌面应用中继续此操作。')}</span></div>)
        : <Suspense fallback={null}><BrowserPage active={contentActive && web} workspaceActive={contentActive} shown={contentVisible && isWebVisible} sideTab={resources.panel} onSideTab={selectResource}/></Suspense>}
    </div>
    {projectRightTabs(model).filter(tab => tab.content.kind === 'extension').map(tab => tab.content.kind === 'extension' && <div key={tab.id} className={`right-content-page xfade${shown(tab.id) ? ' is-shown' : ''}`} {...paneProps(tab.id)}>
      <ExtensionTabHost surfaceKey={extensionSurfaceKey(workspaceId, tab.content.nodeId)} peek={contentVisible && !contentActive && shown(tab.id)}/>
    </div>)}
    <RightWorkspaceSplitControls split={split} tabs={tabs} selected={current?.id} container={splitBody}
      busy={transitioning || operationBusy} dragSource={snap} registerToolbar={registerSplitToolbar}/>
    {!current ? <div className="right-empty"><span>{t('打开文件、仓库或网页开始查看')}</span><span className="right-empty-hint">{t('单击文件临时预览，双击保留；聊天结果会打开新标签。')}</span></div> : null}
    </div>
  </div>;
  return <RightWorkspaceContext.Provider value={bridge}><div ref={fullscreenRoot} className={`side-tools-panel right-workspace${contentActive ? ' is-active' : ''}${full ? ' is-tab-fullscreen' : ''}`} aria-busy={operationBusy}>
    <ErrorTip message={saveError} />
    <ErrorTip message={bookmarks.error} />
    <RightWorkspaceToolbar transitioning={transitioning} tabs={tabs} current={current} panel={resources.panel} collapsed={resources.collapsed} backDepth={history?.index ?? 0} forwardDepth={history ? history.entries.length - history.index : 0} historyBusy={operationBusy} onHistory={dir => void navigate(dir)} onSelect={selectRightTab} onClose={ids => void closeTabs(ids)} onMove={(id, before) => dispatch({ type: 'move', id, before })} onResource={selectResource} onCollapse={() => dispatch({ type: 'resources', collapsed: !resources.collapsed })} onDropPaths={(panel, paths) => {
      selectResource(panel); const scope = requestScopeRef.current;
      void (async () => {
        if (panel === 'git') { setGitReveal({ path: paths[0]!, nonce: Date.now(), workspaceId }); return; }
        for (const path of paths) {
          if (requestScopeRef.current !== scope) return;
          if (panel === 'files') await filesRef.current?.openPath(path, undefined, 'keep', false, 'workspace');
          else {
            const normalized = path.replace(/\\/g, '/');
            const prefix = normalized.startsWith('//') ? 'file:' : normalized.startsWith('/') ? 'file://' : 'file:///';
            const url = `${prefix}${normalized.split('/').map(encodeURIComponent).join('/')}`.replace(/^file:\/\/\/([a-z])%3A/i, 'file:///$1:');
            await window.api.browser.open({ url, workspaceId, sessionId, scope: 'workspace' });
          }
        }
      })().catch(error => flashTip(String(error)));
    }} onSplit={id => setSnapSource(value => value?.id === id && value.scope === scopeIdentity ? null : { id, scope: scopeIdentity })}
      onSplitDrag={id => setSnapSource(id ? { id, scope: scopeIdentity, dragging: true } : null)}
      splitOpen={split.visible} onUnsplit={split.clear} fullscreenId={fullscreen.target} onFullscreen={id => {
      if (fullscreen.target === id) { void fullscreen.exit(); return; }
      if (operationBusy || transitioning || !tabs.some(tab => tab.id === id)) return;
      fullscreenSelection.current = true;
      try {
        flushSync(() => selectRightTab(id));
        if (activeRightTab(modelRef.current)?.id === id) void fullscreen.enter(id);
      } finally { fullscreenSelection.current = false; }
    }} onAction={(action, id) => { if (id) dispatch({ type: action, id }); }}/>
    <SplitPane axis="row" reverse dividerSize={4} overlayDivider={isWebVisible}
      defaultPrimaryRatio={0.24} primaryRatio={cfg.filesSplitRatio ?? 0.24} onRatioCommit={ratio => void patch({ filesSplitRatio: ratio }, workspaceId)}
      minPrimary={160} minSecondary={360} className={`right-workspace-split${resources.collapsed ? ' resources-collapsed' : ''}`} aria-label={t('调整资源面板宽度')}>
      <div className="right-resources mp-panel" data-mp-stage={presence.stage} aria-hidden={resources.collapsed} {...(operationBusy ? { inert: '' } : {})}>
        <div ref={setFilesHost} className={`right-resource-page xfade${resources.panel === 'files' ? ' is-shown' : ''}`} aria-hidden={resources.panel !== 'files'}/>
        <div ref={setGitHost} className={`right-resource-page xfade${resources.panel === 'git' ? ' is-shown' : ''}`} aria-hidden={resources.panel !== 'git'}/>
        <div ref={setBrowserHost} className={`right-resource-page xfade${resources.panel === 'browser' ? ' is-shown' : ''}`} aria-hidden={resources.panel !== 'browser'}/>
        {gitEverActive ? <Suspense fallback={null}><GitPanel key={rootScope} active={active && resources.panel === 'git' && !resources.collapsed} layout="resources" revealAbs={gitReveal?.workspaceId === workspaceId ? gitReveal : null}/></Suspense> : null}
        <BookmarksPanel/>
      </div>
      {content}
    </SplitPane>
    <RightWorkspaceSnapPicker split={split} tabs={tabs} source={snap} container={splitBody} dismiss={dismissSnap}
      restoreFocus={() => fullscreenRoot.current?.querySelector<HTMLButtonElement>('[data-right-snap-trigger]')?.focus()}/>
  </div></RightWorkspaceContext.Provider>;
}
export const SideToolsPanel = React.memo(SideToolsPanelInner);
