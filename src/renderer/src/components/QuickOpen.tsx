import { ErrorTip } from './ErrorTip';
import { useScopedState } from '../hooks/useScopedState';
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { rankWorkspaceFiles } from '../../../shared/workspaceQuery';
import { sourceRootsFor, workspaceFileKey, workspaceRootLabel } from '../../../shared/workspaceRoots';
import {
  PALETTE_FILTERS,
  collectGotoHits,
  collectSettingsHits,
  cyclePaletteFilter,
  effectivePaletteFilter,
  initialPaletteQuery,
  isPaletteRowEnabled,
  markPreviewHits,
  modeToFilter,
  paletteConfirmAction,
  paletteNeedsContent,
  paletteNeedsFiles,
  parsePaletteQuery,
  setPaletteMode,
  splitHighlight,
  themeGroupsToSettingsItems,
  type GotoHit,
  type PaletteFilter,
  type PaletteMode,
  type SettingsHit,
  type SettingsTabId
} from '../../../shared/commandPalette';
import type { WorkspaceFileRef, WorkspaceQueryRootStatus } from '../../../shared/types';
import { THEME_UI_GROUPS } from '../../../shared/theme';
import {
  eventToChord,
  formatChordSerialized,
  matchKeybindingSearch,
  serializeChord
} from '../../../shared/keybindings';
import { joinUnderRoot } from '../../../shared/workspaceRelPath';
import { useKeybindings, useOverlayDismiss } from '../keybindings/KeybindingHost';
import { useSessionStore, useUiStore, useWorkspaceStore } from '../store';
import { useWorkspaceTransitSwitch } from '../workspaceTransit';
import { isWebGateway } from '../webGatewayEnvironment';
import { jumpToSession } from '../sessionJump';
import type { PresenceStage } from './motion';
import { useQuickOpenContent, useQuickOpenFiles } from './useQuickOpenQueries';
import { readPaletteRightWorkspace, usePaletteRightWorkspace, type PaletteRightTarget } from '../paletteRightWorkspace';
import { useWorkflowNavigation, useWorkflowSessionIds } from '../hooks/useWorkflowNavigation';
import { isWorkflowBoardSession } from '../../../shared/boardStatus';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import type { ExtensionNavigationNode } from '../../../shared/extensionNavigation';
import { quickOpenBookmarkRows, quickOpenPanelRows, quickOpenTabRows, rankQuickOpenResources, type QuickOpenResource } from './quickOpenResources';

const RESULT_LIMIT = 40;

type GotoItem = { key: string; kind: 'workspace' | 'session'; hit: GotoHit };
type FileItem = { key: string; kind: 'file'; path: string; fileRef: WorkspaceFileRef; absolutePath: string };
type CommandItem = {
  key: string;
  kind: 'command';
  id: string;
  title: string;
  chord: string | null;
  enabled: boolean;
};
type SuggestItem = {
  key: string;
  kind: 'suggest';
  id: 'session.newTask';
  title: string;
  enabled: boolean;
};
type SettingItem = { key: string; kind: 'setting'; hit: SettingsHit };
type ContentItem = {
  key: string;
  kind: 'content';
  path: string;
  line: number;
  preview: string;
  fileRef: WorkspaceFileRef;
};
type ResourceItem = { kind: 'resource'; key: string; resource: QuickOpenResource };
type NavItem = GotoItem | FileItem | CommandItem | SuggestItem | SettingItem | ContentItem | ResourceItem;

function isGotoItem(item: NavItem): item is GotoItem {
  return item.kind === 'workspace' || item.kind === 'session';
}

function Highlighted({ text, query }: { text: string; query: string }): React.JSX.Element {
  const parts = splitHighlight(text, query);
  return (
    <>
      {parts.map((p, i) =>
        p.mark ? (
          <mark key={i} className="quick-open-mark">
            {p.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        )
      )}
    </>
  );
}

function fileBaseName(rel: string): string {
  return rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
}

export function QuickOpen({
  workspaceId,
  mode,
  seq,
  stage = 'in',
  onRequestMode,
  onOpenSettings,
  panels,
  onOpenPanel,
  onOpenSessionBeside,
  onClose
}: {
  workspaceId: string;
  mode: PaletteMode;
  seq: number;
  /** presence 进出场阶段（App 侧 usePresence 驱动；缺省 in 兼容直接挂载） */
  stage?: PresenceStage;
  onRequestMode: (mode: PaletteMode) => void;
  onOpenSettings: (tab: SettingsTabId, focusId?: string) => void;
  panels?: ExtensionNavigationNode[];
  onOpenPanel?: (selection: string, beside: boolean) => boolean;
  onOpenSessionBeside?: (sessionId: string) => boolean;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [query, setQuery] = useState(() => initialPaletteQuery(mode));
  const [filter, setFilter] = useState<PaletteFilter>(() => modeToFilter(mode));
  const [selection, setSelection] = useState<{ scope: string; key: string | null } | null>(null);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [allBookmarks, setAllBookmarks] = useState(false);
  const opening = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { sessions, activeId } = useSessionStore();
  const { workspaces, activeWorkspaceId, switchWorkspace: switchDirect } = useWorkspaceStore();
  const switchWorkspace = useWorkspaceTransitSwitch(switchDirect);
  const { requestOpenWorkspaceFile, flashTip } = useUiStore();
  const { rows, handlerEpoch, isActionRegistered, runAction, resolvedChord } = useKeybindings();

  const search = parsePaletteQuery(query).search;
  const activeFilter = effectivePaletteFilter(query, filter);
  const otherSources = activeFilter === 'all' && !!search.trim();
  const showBookmarks = otherSources || activeFilter === 'bookmarks';
  const showPanels = otherSources || activeFilter === 'panels';
  const showTabs = otherSources || activeFilter === 'tabs';
  const right = usePaletteRightWorkspace();
  const rightScope = right?.model.workspaceId === workspaceId ? right : null;
  const workflows = useWorkflowNavigation(stage !== 'out' && showPanels && onOpenPanel ? workspaceId : null);
  const workflowSessionIds = useWorkflowSessionIds(sessions);
  const otherWorkspaces = workspaces.filter(item => item.id !== workspaceId);
  const crossScopeKey = JSON.stringify([workspaceId, otherWorkspaces.map(item => [item.id, item.rootsRevision])]);
  const crossBookmarks = useAsyncQuery(allBookmarks && search.trim() && showBookmarks && stage !== 'out' ? [crossScopeKey] : null,
    async () => ({ key: crossScopeKey, results: await Promise.all(otherWorkspaces.map(async item => {
      try {
        const result = await window.api.workspaceBookmarks.peek(item.id);
        return result.ok ? { workspaceId: item.id, nodes: result.snapshot.bookmarks } : { workspaceId: item.id, error: result.error };
      } catch (error) { return { workspaceId: item.id, error: String(error) }; }
    })) }));
  const otherBookmarks = allBookmarks && crossBookmarks.data?.key === crossScopeKey ? crossBookmarks.data.results : [];
  const needFiles = paletteNeedsFiles(activeFilter, search);
  const needContent = paletteNeedsContent(activeFilter);
  const workspace = workspaces.find(w => w.id === workspaceId);
  const revision = workspace?.rootsRevision ?? 0;
  let roots: ReturnType<typeof sourceRootsFor> = [];
  try { if (workspace) roots = sourceRootsFor(workspace); } catch { /* 无效配置不提供文件导航 */ }
  const filesQuery = useQuickOpenFiles(workspaceId, revision, needFiles && stage !== 'out' && !!workspace, search.trim());
  const contentQuery = useQuickOpenContent(workspaceId, revision, needContent && stage !== 'out' && !!workspace, search.trim(), caseSensitive);
  const validRef = (ref: WorkspaceFileRef | undefined): ref is WorkspaceFileRef =>
    !!ref && ref.workspaceId === workspaceId && roots.some(root => root.id === ref.rootId);
  const displayPath = (ref: WorkspaceFileRef): string => {
    const root = roots.find(root => root.id === ref.rootId);
    return roots.length > 1 && root ? `${workspaceRootLabel(root)}/${ref.relativePath}` : ref.relativePath;
  };
  const rootFailures = (statuses?: WorkspaceQueryRootStatus[]): string => statuses?.filter(root => root.error || root.timedOut)
    .map(status => {
      const root = roots.find(root => root.id === status.rootId);
      return root ? `${workspaceRootLabel(root)} (${root.path})` : status.rootId;
    }).join(', ') ?? '';
  const loading = filesQuery.loading;
  const contentLoading = contentQuery.loading;
  const error = filesQuery.error ?? filesQuery.result?.error;
  const contentError = contentQuery.error ?? contentQuery.result?.error;
  const fileFailures = rootFailures(filesQuery.result?.roots);
  const contentFailures = rootFailures(contentQuery.result?.roots);

  const [lastCommand, setLastCommand] = useState({ mode, seq });
  if (lastCommand.mode !== mode || lastCommand.seq !== seq) {
    setLastCommand({ mode, seq });
    setQuery(previous => setPaletteMode(previous, mode));
    setFilter(modeToFilter(mode));
  }

  const attachInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
    node?.focus();
  }, []);

  const files = (filesQuery.result?.items ?? []).filter(file => validRef(file.fileRef));
  const ranked = needFiles ? rankWorkspaceFiles(files, search, RESULT_LIMIT) : [];
  const contentHits = (contentQuery.result?.items ?? []).filter(hit => validRef(hit.fileRef));

  const commandHits = useMemo(() => {
    void handlerEpoch;
    return matchKeybindingSearch(search, rows).map((row) => ({
      ...row,
      enabled: isPaletteRowEnabled(row.id, isActionRegistered(row.id))
    }));
  }, [search, rows, handlerEpoch, isActionRegistered]);

  const themeSettingItems = useMemo(() => themeGroupsToSettingsItems(THEME_UI_GROUPS), []);
  const settingsHits = useMemo(
    () => collectSettingsHits(search, themeSettingItems, isWebGateway()),
    [search, themeSettingItems]
  );

  const gotoHits = useMemo(
    () => collectGotoHits(workspaces, sessions.filter(session => !isWorkflowBoardSession(session, workflowSessionIds)), search, activeWorkspaceId, activeId),
    [workspaces, sessions, search, activeWorkspaceId, activeId, workflowSessionIds]
  );

  const limit = activeFilter === 'all' ? 6 : RESULT_LIMIT;
  const bookmarkTrees = [{ workspaceId, workspaceName: allBookmarks ? workspace?.name : undefined, nodes: rightScope?.model.bookmarks[workspaceId] ?? [] },
    ...otherWorkspaces.flatMap(item => {
      const nodes = otherBookmarks.find(result => result.workspaceId === item.id)?.nodes;
      return nodes ? [{ workspaceId: item.id, workspaceName: item.name, nodes }] : [];
    })];
  const resourceItems = [
    ...(showBookmarks ? rankQuickOpenResources(quickOpenBookmarkRows(bookmarkTrees, search, t), search, limit) : []),
    ...(showPanels && onOpenPanel ? rankQuickOpenResources(quickOpenPanelRows(workspaceId, panels ?? [], workflows, isActionRegistered, t), search, limit) : []),
    ...(showTabs && rightScope ? rankQuickOpenResources(quickOpenTabRows(rightScope.model, new Set(sessions.filter(item => item.archived).map(item => item.id))), search, limit) : [])
  ];

  const resultItems = useMemo((): NavItem[] => {
    const items: NavItem[] = [];
    const wantWs = activeFilter === 'all' || activeFilter === 'workspaces';
    const wantSess = activeFilter === 'all' || activeFilter === 'sessions';
    const wantFiles = activeFilter === 'files' || (activeFilter === 'all' && !!search.trim());
    const wantCmd = activeFilter === 'commands' || (activeFilter === 'all' && !!search.trim());
    const wantSettings = activeFilter === 'settings' || (activeFilter === 'all' && !!search.trim());
    const wantContent = activeFilter === 'content';

    if (wantWs) {
      for (const hit of gotoHits.workspaces) {
        items.push({ key: `ws:${hit.id}`, kind: 'workspace', hit });
      }
    }
    if (wantSess) {
      for (const hit of gotoHits.sessions) {
        items.push({ key: `sess:${hit.id}`, kind: 'session', hit });
      }
    }
    for (const resource of resourceItems) items.push({ key: resource.key, kind: 'resource', resource });
    if (wantCmd) {
      for (const row of commandHits) {
        items.push({
          key: `cmd:${row.id}`,
          kind: 'command',
          id: row.id,
          title: row.title,
          chord: row.chord,
          enabled: row.enabled
        });
      }
    }
    if (wantSettings) {
      for (const hit of settingsHits) {
        items.push({ key: `set:${hit.id}`, kind: 'setting', hit });
      }
    }
    if (wantFiles) {
      for (const file of ranked) {
        items.push({ key: `file:${workspaceFileKey(file.fileRef)}`, kind: 'file', path: file.path, fileRef: file.fileRef, absolutePath: file.absolutePath });
      }
    }
    if (wantContent) {
      for (let i = 0; i < contentHits.length; i++) {
        const hit = contentHits[i]!;
        items.push({
          key: `content:${workspaceFileKey(hit.fileRef)}:${hit.line}:${i}`,
          kind: 'content',
          path: hit.path,
          line: hit.line,
          preview: hit.preview,
          fileRef: hit.fileRef
        });
      }
    }
    return items;
  }, [activeFilter, gotoHits, commandHits, settingsHits, ranked, search, contentHits, resourceItems]);

  // Keep the previous page visible only within the same workspace, root revision and tab.
  // It is display-only: keyboard navigation and all actions use live resultItems.
  const filePending = needFiles && loading;
  const searching = filePending || (needContent && contentLoading);
  const source = needFiles ? filesQuery.result : needContent ? contentQuery.result : undefined;
  const [previous, setPrevious] = useScopedState<{
    source: typeof source; items: NavItem[]; search: string; caseSensitive: boolean;
  } | null>([workspaceId, revision, !!workspace, activeFilter, seq], null);
  if (!searching && previous?.source !== source) {
    setPrevious(source ? {
      source, items: resultItems.filter(item => item.kind === 'file' || item.kind === 'content'), search, caseSensitive
    } : null);
  }
  const retained = searching && previous?.items.length ? previous : null;
  const displayItems = retained ? [...resultItems, ...retained.items] : resultItems;
  const highlight = retained?.search ?? search;

  const suggestNewTask =
    (activeFilter === 'all' || activeFilter === 'sessions') &&
    isActionRegistered('session.newTask');

  const suggestItems = useMemo((): SuggestItem[] => {
    if (!suggestNewTask) return [];
    const q = search.trim();
    return [
      {
        key: 'suggest:new-task',
        kind: 'suggest',
        id: 'session.newTask',
        title: q ? t('新建任务：「{{q}}」', { q }) : t('新建任务'),
        enabled: true
      }
    ];
  }, [suggestNewTask, search, t]);

  const navItems = useMemo(
    () => [...resultItems, ...suggestItems],
    [resultItems, suggestItems]
  );

  const selectionScope = JSON.stringify([workspaceId, revision, query, activeFilter, seq]);
  const selectedIdx = selection?.scope === selectionScope && selection.key !== null
    ? navItems.findIndex(item => item.key === selection.key) : -1;
  // 新范围或候选消失时在渲染中复位，避免晚到的 effect 覆盖刚按下的方向键。
  if (selection?.scope !== selectionScope || (selection.key !== null && selectedIdx < 0)) {
    setSelection({ scope: selectionScope, key: null });
  }
  const activeIdx = Math.max(0, selectedIdx);
  const selectIndex = (index: number): void => {
    setSelection({ scope: selectionScope, key: navItems[index]?.key ?? null });
  };
  const moveSelection = (delta: number): void => {
    setSelection(current => {
      const index = current?.scope === selectionScope && current.key !== null
        ? navItems.findIndex(item => item.key === current.key) : -1;
      const next = Math.max(0, Math.min(Math.max(0, index) + delta, navItems.length - 1));
      return { scope: selectionScope, key: navItems[next]?.key ?? null };
    });
  };

  useLayoutEffect(() => {
    if (retained && !resultItems.length && !selection?.key) return;
    const el = listRef.current?.querySelector(`[data-idx="${activeIdx}"]`);
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, activeFilter, selectionScope, retained, selection?.key, resultItems.length]);

  const pickFile = useCallback(
    (ref: WorkspaceFileRef, line?: number, source: 'preview' | 'keep' = 'keep') => {
      const ws = workspaces.find(w => w.id === workspaceId);
      if (!ws || activeWorkspaceId !== workspaceId) {
        flashTip(t('请先打开工作区'));
        return;
      }
      const root = sourceRootsFor(ws).find(root => root.id === ref.rootId);
      if (!root || ref.workspaceId !== ws.id) return;
      requestOpenWorkspaceFile({ path: joinUnderRoot(root.path, ref.relativePath), fileRef: ref, source, scope: 'workspace', replacePreview: source === 'keep', ...(line ? { line } : {}) });
      if (source === 'keep') onClose();
    },
    [workspaces, workspaceId, activeWorkspaceId, flashTip, requestOpenWorkspaceFile, onClose, t]
  );

  const pickGoto = useCallback(
    (hit: GotoHit) => {
      onClose();
      if (hit.kind === 'workspace') {
        if (hit.id === activeWorkspaceId) return;
        void (async () => {
          const r = await switchWorkspace(hit.id);
          if (!r.ok) flashTip(t('无法跳转：{{message}}', { message: r.message ?? t('工作区可能已关闭') }));
        })();
        return;
      }
      void (async () => {
        const s = sessions.find((x) => x.id === hit.id && !x.archived);
        if (!s) return;
        const r = await jumpToSession({
          sessionId: hit.id,
          workspaceId: s?.workspaceId,
          activeWorkspaceId,
          switchWorkspace
        });
        if (!r.ok) {
          flashTip(t('无法跳转：{{message}}', { message: r.message ?? t('工作区可能已关闭') }));
        }
      })();
    },
    [onClose, activeWorkspaceId, switchWorkspace, flashTip, sessions, t]
  );

  const openRight = async (target: PaletteRightTarget, beside: boolean, owner = workspaceId): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    try {
      if (owner !== workspaceId) {
        const switched = await switchWorkspace(owner);
        if (!switched.ok) throw new Error(switched.message ?? t('工作区可能已关闭'));
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      const current = readPaletteRightWorkspace();
      if (current?.model.workspaceId !== owner || !await current.open(target, beside)) throw new Error(t('目标暂时无法打开，请重试'));
      if (owner === workspaceId) onClose();
    } catch (error) { flashTip(error instanceof Error ? error.message : String(error)); }
    finally { opening.current = false; }
  };

  const openResource = (resource: QuickOpenResource, beside: boolean): void => {
    if (resource.kind === 'panel-action') {
      if (runAction(resource.actionId)) onClose();
    } else if (resource.kind === 'panel') {
      if (onOpenPanel?.(resource.selection, beside)) onClose();
    } else if (resource.kind === 'bookmark') {
      void openRight({ kind: 'bookmark', url: resource.url }, beside, resource.workspaceId);
    } else void openRight(resource, beside);
  };

  const runCommand = useCallback(
    (id: string, enabled: boolean) => {
      if (!enabled) return;
      const action = paletteConfirmAction(id);
      if (action.kind === 'switch-mode') {
        onRequestMode(action.mode);
        return;
      }
      if (action.kind === 'close') {
        onClose();
        return;
      }
      if (runAction(id)) onClose();
    },
    [onRequestMode, onClose, runAction]
  );

  const activate = (item: NavItem, source: 'preview' | 'keep' = 'keep', beside = false): void => {
    if (item.kind === 'resource') {
      openResource(item.resource, beside);
      return;
    }
    if (beside && item.kind === 'session') {
      if (onOpenSessionBeside?.(item.hit.id)) onClose();
      return;
    }
    if (item.kind === 'file' || item.kind === 'content') {
      const line = item.kind === 'content' ? item.line : undefined;
      if (beside) void openRight({ kind: 'file', fileRef: item.fileRef, line }, true);
      else pickFile(item.fileRef, line, source);
      return;
    }
    if (isGotoItem(item)) {
      pickGoto(item.hit);
      return;
    }
    if (item.kind === 'command') {
      runCommand(item.id, item.enabled);
      return;
    }
    if (item.kind === 'setting') {
      onOpenSettings(item.hit.tab, item.hit.id);
      onClose();
      return;
    }
    if (item.enabled && runAction(item.id)) onClose();
  };

  const selectedItem = navItems[activeIdx];
  const canOpenBeside = !!selectedItem && (selectedItem.kind === 'file' || selectedItem.kind === 'content' ? !!rightScope :
    selectedItem.kind === 'session' ? !!onOpenSessionBeside && sessions.some(session => session.id === selectedItem.hit.id && session.workspaceId === workspaceId && session.type === 'terminal') :
    selectedItem.kind === 'resource' && (selectedItem.resource.kind === 'bookmark' || selectedItem.resource.kind === 'tab' || selectedItem.resource.kind === 'panel' && selectedItem.resource.beside));

  useOverlayDismiss(stage !== 'out', onClose);

  const gotoChord = resolvedChord('palette.goto');
  const fileChord = resolvedChord('files.quickOpen');
  const contentChord = resolvedChord('files.findInFiles');

  const emptyHint =
    activeFilter === 'content'
      ? t('无匹配内容')
      : activeFilter === 'files'
        ? t('无匹配文件')
        : activeFilter === 'commands'
          ? t('无匹配命令')
          : activeFilter === 'settings'
            ? t('无匹配设置项')
            : t('无匹配结果');

  return createPortal(
    <div
      className="quick-open-mask mp-fly-overlay"
      data-mp-stage={stage}
      role="presentation"
      {...(stage === 'out' ? { inert: '' } : {})}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mp-scrim-layer backdrop-blur-overlay mp-scrim" data-mp-stage={stage} aria-hidden />
      <div
        className="quick-open mp-panel mp-panel-fly"
        data-mp-stage={stage}
        role="dialog"
        aria-label={t('搜索')}
      >
        <input
          ref={attachInput}
          className="quick-open-input"
          type="text"
          role="combobox"
          aria-label={t('全局搜索')}
          aria-expanded="true"
          aria-controls="quick-open-listbox"
          aria-activedescendant={
            navItems[activeIdx] ? `quick-open-opt-${activeIdx}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          placeholder={
            activeFilter === 'content'
              ? t('搜索所有文件内容…')
              : t('搜索会话、文件、书签、面板和命令…')
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            const chord = eventToChord(e);
            const serialized = chord ? serializeChord(chord) : '';
            if (serialized && gotoChord && serialized === gotoChord) {
              e.preventDefault();
              e.stopPropagation();
              onRequestMode('goto');
              return;
            }
            if (serialized && fileChord && serialized === fileChord) {
              e.preventDefault();
              e.stopPropagation();
              onRequestMode('file');
              return;
            }
            if (serialized && contentChord && serialized === contentChord) {
              e.preventDefault();
              e.stopPropagation();
              onRequestMode('content');
              return;
            }
            if (e.key === 'Tab') {
              e.preventDefault();
              setQuery((q) => parsePaletteQuery(q).search);
              setFilter((cur) =>
                cyclePaletteFilter(effectivePaletteFilter(query, cur), e.shiftKey ? -1 : 1)
              );
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              moveSelection(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              moveSelection(-1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const hit = navItems[activeIdx];
              if (hit && (!e.shiftKey || canOpenBeside)) activate(hit, 'keep', e.shiftKey);
            }
          }}
        />
        <div className="quick-open-tabs" role="tablist" aria-label={t('筛选')}>
          {PALETTE_FILTERS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeFilter === tab.id}
              className={`quick-open-tab${activeFilter === tab.id ? ' is-active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setQuery((q) => parsePaletteQuery(q).search);
                setFilter(tab.id);
              }}
            >
              {t(tab.label)}
            </button>
          ))}
        </div>
        <div className="quick-open-list" ref={listRef} role="listbox" id="quick-open-listbox" aria-busy={searching}>
          <div className="quick-open-section-title">{t('结果')}
            {searching && <span role="status">{filePending ? t('枚举文件中…') : t('搜索中…')}</span>}
          </div>
          {searching && !retained && !resultItems.length && !suggestItems.length ? (
            <div className="quick-open-loading" aria-hidden="true">
              <div className="ws-skel-block quick-open-loading-row w90" />
              <div className="ws-skel-block quick-open-loading-row w70" />
              <div className="ws-skel-block quick-open-loading-row w82" />
              <div className="ws-skel-block quick-open-loading-row w60" />
            </div>
          ) : null}
          {needFiles && error ? <ErrorTip message={error} /> : null}
          {needFiles && fileFailures ? <ErrorTip message={t('部分文件夹搜索失败：{{folders}}', { folders: fileFailures })} /> : null}
          {needFiles && filesQuery.result?.truncated ? <div className="quick-open-hint">{t('搜索结果已截断，请缩小范围')}</div> : null}
          {needContent && contentError ? <ErrorTip message={contentError} /> : null}
          {needContent && contentFailures ? <ErrorTip message={t('部分文件夹搜索失败：{{folders}}', { folders: contentFailures })} /> : null}
          {needContent && contentQuery.result?.truncated ? <div className="quick-open-hint">{t('搜索结果已截断，请缩小范围')}</div> : null}
          {showBookmarks && rightScope?.bookmarkError ? <ErrorTip message={rightScope.bookmarkError} /> : null}
          {showBookmarks && allBookmarks && crossBookmarks.loading ? <div className="quick-open-hint" role="status">{t('搜索中…')}</div> : null}
          {showBookmarks && otherBookmarks.filter(result => result.error).map(result => <ErrorTip key={result.workspaceId}
            message={`${workspaces.find(item => item.id === result.workspaceId)?.name ?? result.workspaceId} · ${result.error}`} />)}
          {resultItems.length === 0 &&
          !searching ? (
            <div className="quick-open-hint">
              {(needContent || activeFilter === 'bookmarks') && !search.trim() ? t('输入关键字开始搜索') : emptyHint}
            </div>
          ) : null}
          {displayItems.map((item, idx) => {
            const stale = idx >= resultItems.length;
            const disabled = item.kind === 'command' && !item.enabled;
            const stacked = item.kind === 'content';
            return (
              <button
                key={item.key}
                type="button"
                id={stale ? undefined : `quick-open-opt-${idx}`}
                data-idx={stale ? undefined : idx}
                role="option"
                aria-selected={!stale && idx === activeIdx}
                disabled={stale}
                aria-disabled={stale || disabled}
                className={`quick-open-item${stacked ? '' : ' is-row'}${
                  !stale && idx === activeIdx ? ' is-active' : ''
                }${disabled ? ' is-disabled' : ''}`}
                onMouseEnter={() => { if (!stale) selectIndex(idx); }}
                onClick={() => activate(item, 'preview')}
                onDoubleClick={() => { if (!stale) activate(item, 'keep'); }}
              >
                {isGotoItem(item) ? (
                  <>
                    <span className="quick-open-item-name">
                      <Highlighted text={item.hit.title} query={search} />
                      {item.hit.current ? t(' · 当前') : ''}
                    </span>
                    <span className="quick-open-item-meta">{item.hit.detail}</span>
                  </>
                ) : item.kind === 'file' ? (
                  <>
                    <span className="quick-open-item-name">
                      <Highlighted text={fileBaseName(item.path)} query={highlight} />
                    </span>
                    <span className="quick-open-item-meta" title={item.absolutePath}>{displayPath(item.fileRef)}</span>
                  </>
                ) : item.kind === 'command' ? (
                  <>
                    <span className="quick-open-item-name">
                      <Highlighted text={item.title} query={search} />
                    </span>
                    {item.chord ? (
                      <span className="quick-open-item-meta">{formatChordSerialized(item.chord)}</span>
                    ) : null}
                  </>
                ) : item.kind === 'setting' ? (
                  <>
                    <span className="quick-open-item-name">
                      <Highlighted text={item.hit.title} query={search} />
                    </span>
                    <span className="quick-open-item-meta">{item.hit.detail}</span>
                  </>
                ) : item.kind === 'resource' ? (
                  <>
                    <span className="quick-open-item-name"><Highlighted text={item.resource.title} query={search} /></span>
                    <span className="quick-open-item-meta" title={item.resource.detail}>{item.resource.detail}</span>
                  </>
                ) : item.kind === 'content' ? (
                  <>
                    <span className="quick-open-item-name">
                      <Highlighted text={fileBaseName(item.path)} query={highlight} />
                    </span>
                    <span className="quick-open-item-path">
                      {displayPath(item.fileRef)}:{item.line}
                    </span>
                    <span className="quick-open-item-preview">
                      {markPreviewHits(item.preview, highlight, retained?.caseSensitive ?? caseSensitive).map((p, i) =>
                        p.mark ? (
                          <mark key={i}>{p.text}</mark>
                        ) : (
                          <React.Fragment key={i}>{p.text}</React.Fragment>
                        )
                      )}
                    </span>
                  </>
                ) : null}
              </button>
            );
          })}
          {suggestItems.length > 0 ? (
            <>
              <div className="quick-open-section-title">{t('建议')}</div>
              {suggestItems.map((item, i) => {
                const idx = resultItems.length + i;
                return (
                  <button
                    key={item.key}
                    type="button"
                    id={`quick-open-opt-${idx}`}
                    data-idx={idx}
                    role="option"
                    aria-selected={idx === activeIdx}
                    className={`quick-open-item is-row${idx === activeIdx ? ' is-active' : ''}`}
                    onMouseEnter={() => selectIndex(idx)}
                    onClick={() => activate(item, 'preview')}
                    onDoubleClick={() => activate(item, 'keep')}
                  >
                    <span className="quick-open-item-name">+ {item.title}</span>
                  </button>
                );
              })}
            </>
          ) : null}
        </div>
        <div className="quick-open-footer">
          {activeFilter === 'bookmarks' && otherWorkspaces.length > 0 ? <button type="button" className={`quick-open-case${allBookmarks ? ' is-on' : ''}`}
            aria-pressed={allBookmarks} onMouseDown={e => e.preventDefault()} onClick={() => setAllBookmarks(value => !value)}>{t('所有工作区')}</button> : null}
          {canOpenBeside && selectedItem ? <button type="button" className="quick-open-case" onMouseDown={e => e.preventDefault()}
            onClick={() => activate(selectedItem, 'keep', true)}><kbd>Shift+Enter</kbd> {t('在旁边打开')}</button> : null}
          {selectedItem?.kind === 'resource' && selectedItem.resource.kind === 'bookmark' ? <button type="button" className="quick-open-case"
            onMouseDown={e => e.preventDefault()} onClick={async () => {
              const bookmark = selectedItem.resource;
              if (bookmark.kind !== 'bookmark') return;
              try {
                await navigator.clipboard.writeText(bookmark.url);
                flashTip(t('链接已复制'));
              } catch (error) { flashTip(t('复制链接失败：{{error}}', { error: String(error) })); }
            }}>{t('复制链接')}</button> : null}
          {needContent ? (
            <button
              type="button"
              className={`quick-open-case${caseSensitive ? ' is-on' : ''}`}
              aria-pressed={caseSensitive}
              title={t('区分大小写')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setCaseSensitive((v) => !v)}
            >
              Aa
            </button>
          ) : null}
          <span>
            <kbd>↑↓</kbd> {t('选择')}
          </span>
          <span>
            <kbd>Enter</kbd> {t('打开')}
          </span>
          <span>
            <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> {t('切换分类')}
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}
