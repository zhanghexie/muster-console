import { useCanvasHandoverDraft } from '../hooks/useCanvasHandoverDraft';
import { useDomEvent } from '../hooks/useDomEvent';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { ErrorTip } from '../components/ErrorTip';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { WorktreeCleanupErrorDialog, worktreeCleanupFailure, type WorktreeCleanupFailure } from '../components/WorktreeCleanupErrorDialog';
import { useTranslation } from 'react-i18next';
import { useSessionStore, useRuntimesStore, useUiStore, useWorkspaceStore } from '../store';
import { useWorkspaceTransitSwitch } from '../workspaceTransit';
import type { SessionMeta } from '../../../shared/types';
import { currentWorkerDelivery } from '../../../shared/workerDelivery';
import { sessionEventWriteGuidance, sessionEventWriteTitle } from '../../../shared/sessionEventWriteFault';
import { isGlobalBoardSession, isWorkflowBoardSession } from '../../../shared/boardStatus';
import { boardIcon, boardStateText, boardTone, compareBoardItems, nextBoardItem, type BoardGroup, type BoardSummary } from '../../../shared/boardNext';
import { queueLabel } from '../../../shared/boardQueueLabel';
import { cardAction, cardExplanation } from './boardCardCopy';
import { BOARD_ZONE_PRESENTATION } from './boardPresentation';
import { BoardCard } from './BoardCard';
import { BoardColumnScroll } from './BoardColumnScroll';
import { IconChevronDown, IconFilter, IconFolder, IconFolderOpen, IconPlus } from '../components/icons';
import { MOTION, usePresence } from '../components/motion';
import { canReviewSession } from '../../../shared/boardReview';
import {
  dimensionGateBadgeLabel,
  dimensionGateDetailText,
  isDimensionGateRedSession
} from '../../../shared/dimensionGates';
import { BoardReviewDialog } from '../components/BoardReviewDialog';
import { useBoardAcceptance } from '../components/boardAcceptance';
import { FreeCanvas, type FreeCanvasHandle, type FreeCanvasItem } from './FreeCanvas';
import {
  getFreeViewLayout,
  setBoardFilterPanelIds,
  setBoardFilterWorkspaceIds,
  setFilterActiveWorkspace,
  setFreeViewMode,
  useFreeViewOptions
} from './freeViewStore';
import { BOARD_FILTER_PANEL_ORDER, type BoardFilterPanel } from './freeViewGeom';
import { markNeedsUnread, useNeedsRead } from './needsReadStore';
import { jumpToSession } from '../sessionJump';
import { legacyForkMessageId } from './freeCanvas/forkSource';
import { ContextMenu } from '../components/ContextMenu';
import { runSessionRestart, sessionRestartActions } from '../sessionRestartActions';
import { NewTaskDialog } from '../components/NewTaskDialog';
import { createTaskSession, delegateTaskSession } from '../taskCreation';
import { rememberQueuedHandover, useQueuedHandoverPlacement } from './freeCanvas/useQueuedHandoverPlacement';
import { AppConfirmDialog } from '../components/AppConfirmDialog';
import { AppLogo } from '../components/AppLogo';
import { useArchiveFlow } from '../components/sessionArchiveFlow';
import { useSessionDeleteFlow } from '../components/sessionDeleteFlow';
import { archivedWorktreeLabel, useSessionWorktreeFlow } from '../components/sessionWorktreeFlow';
import { useHoverPinMenu } from '../hooks/useHoverPinMenu';
import { useChordLabel } from '../keybindings/KeybindingHost';
import { forkSupportOf } from '../../../shared/forkCapability';
import { runtimeSurface } from '../../../shared/types';
import type { FreePoint } from './freeViewGeom';
import { useBoardClock } from './boardClock';
import { StatusTicker } from './BoardStatusTicker';
import { sessionHarness } from '../sessionHarness';
import type { BoardTodo } from '../../../shared/boardTodo';
import { useBoardTodos } from './useBoardTodos';
import { BoardTodoCard } from './BoardTodoCard';
import { BoardFilterMenu, type BoardFilterOption } from './BoardFilterMenu';

interface CtxMenuState {
  sessionId: string;
  x: number;
  y: number;
  /** 右键时的会话快照：标记完成 / 归档分流需要 phase / worktree 等事实 */
  session: SessionMeta;
  archived: boolean;
  orphanWorktree?: string;
  /** 遗留原因：dirty=有未提交改动 / unmerged=分支有未合入提交 / locked=删除失败 */
  orphanWorktreeReason?: string;
  orphanWorktreeBranch?: string;
}

/** 右键 / 「⋯」共用：指定坐标（右键=光标处；⋯=按钮右下角）构造菜单快照 */
function snapshotCtxMenu(s: SessionMeta, x: number, y: number): CtxMenuState {
  const reason = s.worktreePath && s.meta?.orphanWorktree ? s.meta.orphanWorktree : undefined;
  return {
    sessionId: s.id,
    x,
    y,
    session: s,
    archived: !!s.archived,
    orphanWorktree: reason ? s.worktreePath : undefined,
    // 旧数据只有 '1' 标记，一律按 dirty 处理
    orphanWorktreeReason: reason === '1' ? 'dirty' : reason,
    orphanWorktreeBranch: s.worktreeBranch
  };
}

interface CardItem {
  s: SessionMeta;
  next: BoardSummary;
}

const mainGroups = ['needsYou', 'working', 'done'] as const;
const recentLimit = 5;
type Scope = 'overview' | 'focus' | 'todo' | 'other' | 'archived' | 'attention';

/** Only mount the selected list and its outgoing sibling. Hidden actions never receive focus. */
function BoardPage({ shown, children }: { shown: boolean; children: () => React.ReactNode }): React.JSX.Element | null {
  const presence = usePresence(shown, MOTION.exitMs);
  if (!presence.mounted) return null;
  return <div className={`xfade board-body board-page${shown && presence.stage === 'in' ? ' is-shown' : ''}`}
    aria-hidden={!shown} ref={el => { el?.toggleAttribute('inert', !shown); }} {...presence.spread}>
    {children()}
  </div>;
}

function Column({ zone, count, unreadCount, detail, children }: {
  zone: BoardFilterPanel;
  count: number;
  unreadCount?: number;
  detail?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const visual = zone === 'todo' ? { label: t('代办'), headClass: 'board-head-todo' } : BOARD_ZONE_PRESENTATION[zone];
  return (
    <section className="board-column" data-zone={zone} aria-label={visual.label}>
      <header className="board-column-head">
        <span className={`board-head-dot ${visual.headClass}`} />
        <h2 className="board-column-title">{visual.label}</h2>
        <span className="board-column-count">{count}</span>
        {unreadCount ? <span className="board-column-unread">{t('{{n}} 未读', { n: unreadCount })}</span> : null}
        {detail ? <span className="board-column-detail" title={detail}>{detail}</span> : null}
      </header>
      <BoardColumnScroll label={t('滚动{{name}}列表', { name: visual.label })}>{children}</BoardColumnScroll>
    </section>
  );
}

/** 分组的开合状态由看板持有，切换过滤或列变化时不丢失。 */
function WorkspaceGroup({ name, count, expanded, onToggle, children }: {
  name: string; count: number; expanded: boolean; onToggle: () => void; children: React.ReactNode;
}): React.JSX.Element {
  const id = React.useId();
  const presence = usePresence(expanded, MOTION.exitMs);
  return <section className="board-workspace-group">
    <button type="button" className="board-workspace-heading" aria-label={`${name} · ${count}`} aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
      {expanded ? <IconFolderOpen size={15} /> : <IconFolder size={15} />}
      <span className="board-workspace-name" title={name}>{name}</span>
      <span className="board-workspace-count">{count}</span>
      <span className="board-workspace-chevron" aria-hidden><IconChevronDown size={13} /></span>
    </button>
    <div id={id} className={`acc board-workspace-body${expanded && presence.stage === 'in' ? ' is-open' : ''}`}
      {...presence.spread} aria-hidden={!expanded} ref={el => { el?.toggleAttribute('inert', !expanded); }}>
      <div className="acc-body">{presence.mounted ? <div className="board-workspace-cards">{children}</div> : null}</div>
    </div>
  </section>;
}

export interface BoardPanelProps {
  onClose?: () => void;
  onOpenWorkerSettings?: () => void;
  active?: boolean;
  workflowSessionIds?: ReadonlySet<string>;
}

/**
 * 主视图按下一步分组。待处理按紧急程度跨工作区排序，最近结果保留归档入口。
 * 右键和跳转沿用相同的会话身份。次级列表按工作区分组。
 * 看板过滤菜单按工作区和面板多选；过滤只改渲染，不改自由画布 nodes 位置。
 */
export function BoardPanel({ onClose, onOpenWorkerSettings, active = true, workflowSessionIds }: BoardPanelProps): React.JSX.Element {
  const { t } = useTranslation();
  const { sessions, activeId, boardQueues = [] } = useSessionStore();
  const { todos, error: todoError, loaded: todosLoaded } = useBoardTodos();
  const { runtimes } = useRuntimesStore();
  const { workspaces, activeWorkspaceId, switchWorkspace: switchDirect } = useWorkspaceStore();
  const switchWorkspace = useWorkspaceTransitSwitch(switchDirect);
  const { flashTip } = useUiStore();
  const freeLayout = useFreeViewOptions();
  const needsRead = useNeedsRead();
  const isFreeView = freeLayout.view === 'free';
  const freeCanvasRef = useRef<FreeCanvasHandle>(null);
  useQueuedHandoverPlacement(sessions, freeCanvasRef, isFreeView);
  const followsActiveWorkspace = freeLayout.filterActiveWorkspace && freeLayout.filterWorkspaceIds === null;
  const workspaceFilterIds = freeLayout.filterWorkspaceIds ??
    (followsActiveWorkspace && activeWorkspaceId ? [activeWorkspaceId] : null);
  const panelFilterIds = freeLayout.filterPanelIds;
  const workspaceMatches = (workspaceId?: string): boolean =>
    workspaceFilterIds === null || workspaceFilterIds.includes(workspaceId ?? '');
  const panelMatches = (panel: BoardFilterPanel): boolean =>
    panelFilterIds === null || panelFilterIds.includes(panel);
  const filterOn = workspaceFilterIds !== null;
  const globalBoardChord = useChordLabel('globalBoard.toggle');
  const scopedSessions = useMemo(() => {
    return sessions.filter(s => isGlobalBoardSession(s) && workspaceMatches(s.workspaceId) &&
      !isWorkflowBoardSession(s, workflowSessionIds));
  }, [sessions, workspaceFilterIds, workflowSessionIds]);
  const scopedTodos = useMemo(() => todos.filter(todo => workspaceMatches(todo.workspaceId)), [todos, workspaceFilterIds]);
  // 相对时间刷新节拍（broadcast 之外的低频兜底）
  const tick = useBoardClock();
  /** 会话卡片及自由画布共用右键菜单。 */
  const sessionMenu = useHoverPinMenu<CtxMenuState>((a, b) => a.sessionId === b.sessionId);
  const ctxMenu = sessionMenu.data ?? null;
  const closeCtxMenu = sessionMenu.close;
  const reportError = useCallback((err: unknown): void => {
    flashTip(err instanceof Error ? err.message : String(err));
  }, [flashTip]);
  const [taskOpen, setTaskOpen] = useState(false);
  const taskOpenRef = useRef(false);
  taskOpenRef.current = taskOpen;
  const [taskSeed, setTaskSeed] = useState<{
    world?: FreePoint;
    initialTask?: string;
    stickyId?: string;
    todo?: BoardTodo;
    handover?: { draft: import('../../../shared/canvasHandover').CanvasHandoverDraft; fromPort: import('./freeViewGeom').FreePort };
  }>({});
  const { draft: handoverDraftRef, cancel: cancelHandoverDraft } = useCanvasHandoverDraft(reportError);
  const closeTask = useCallback(() => {
    taskOpenRef.current = false;
    setTaskOpen(false);
    cancelHandoverDraft();
  }, [cancelHandoverDraft]);
  const [discardConfirm, setDiscardConfirm] = useState<{
    sessionId: string;
    path: string;
    reason?: string;
    branch?: string;
  } | null>(null);
  const [cleanupError, setCleanupError] = useState<WorktreeCleanupFailure | null>(null);
  const reportCleanupError = useCallback((err: unknown, sessionId?: string, intent?: 'delete'): void => {
    setCleanupError(worktreeCleanupFailure(err, scopedSessions.find(session => session.id === sessionId), intent));
  }, [scopedSessions]);
  const { requestDelete, deleteFlowNode } = useSessionDeleteFlow(reportCleanupError);
  const { showWorktree, worktreeFlowNode } = useSessionWorktreeFlow(scopedSessions, reportCleanupError);
  const [rejectTarget, setRejectTarget] = useState<SessionMeta | null>(null);
  /** R-14：打回默认意见（红灯时预填维度门详情，随打回注入 Worker） */
  const [rejectDefaultNote, setRejectDefaultNote] = useState<string | undefined>();
  const { requestAcceptance, acceptanceDialog } = useBoardAcceptance(s => {
    setRejectDefaultNote(dimensionGateDetailText(s.dimensionGates) || undefined);
    setRejectTarget(s);
  });

  const runtimeLabelOf = useCallback(
    (id?: string): string => (id && runtimes.find((r) => r.id === id)?.label) || id || 'Agent',
    [runtimes]
  );

  const buckets = useMemo(() => {
    const result: Record<BoardGroup, CardItem[]> = { working: [], needsYou: [], done: [], archived: [], other: [], attention: [] };
    for (const s of scopedSessions) {
      const next = nextBoardItem(s, tick);
      const card = { s, next };
      if (panelMatches(next.group)) result[next.group].push(card);
      if (s.archived && next.group !== 'archived' && panelMatches('archived')) result.archived.push(card);
    }
    for (const items of Object.values(result)) items.sort((a, b) =>
      compareBoardItems(a.next, b.next) || a.s.id.localeCompare(b.s.id));
    return result;
  }, [scopedSessions, tick, panelFilterIds]);
  const [requestedScope, setScope] = useState<Scope>('overview');
  const [allResults, setAllResults] = useState(false);
  const enabled = mainGroups.filter(panelMatches);
  const scopes: Array<{ id: Scope; label: string; count: number }> = [];
  const queues = panelMatches('working') ? boardQueues.filter(row => workspaceMatches(row.workspaceId)) : [];
  const waitingForSlot = queues.reduce((total, row) => total + row.queued, 0);
  const launching = queues.reduce((total, row) => total + row.starting, 0);
  const workingCount = buckets.working.length + waitingForSlot + launching;
  const overviewTotal = waitingForSlot + launching + buckets.needsYou.length + buckets.working.length + buckets.done.length + buckets.attention.length;
  if (enabled.length || panelMatches('attention')) scopes.push({ id: 'overview', label: t('工作概览'), count: overviewTotal });
  if (panelMatches('todo')) scopes.push({ id: 'todo', label: t('代办'), count: scopedTodos.length });
  for (const id of ['other', 'archived'] as const) {
    if (panelMatches(id)) scopes.push({ id, label: BOARD_ZONE_PRESENTATION[id].label, count: buckets[id].length });
  }
  const scope = requestedScope === 'focus' && panelMatches('needsYou') ||
    requestedScope === 'attention' && panelMatches('attention') || scopes.some(option => option.id === requestedScope)
    ? requestedScope : scopes[0]?.id;
  const [filterOpen, setFilterOpen] = useState(false);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const boardRootRef = useRef<HTMLElement>(null);

  // 左右方向键在「状态｜自由」两视图间切换。仅无修饰键的纯方向键；
  // 输入态（input/textarea/contentEditable，含终端与背后面板）忽略；
  // 焦点不在看板内（如打开看板前聚焦的文件树）也不接管，避免误伤别处的方向键导航。
  useDomEvent(window, 'keydown', (e: KeyboardEvent) => {
    const isTyping = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (isTyping(e.target)) return;
      const target = e.target instanceof Node ? e.target : null;
      const root = boardRootRef.current;
      const inBoard =
        target === document.body ||
        target === document.documentElement ||
        (root != null && root.contains(target));
      if (!inBoard) return;
      e.preventDefault();
      setFreeViewMode(getFreeViewLayout().view === 'free' ? 'status' : 'free');
  });

  // 卡片重命名：与左栏同款内联输入（Enter 提交 / Esc 取消 / 失焦提交）
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const renamingRef = useRef(renaming);
  renamingRef.current = renaming;
  const renameInputRef = useCallback((input: HTMLInputElement | null) => {
    input?.select();
  }, []);

  const commitRename = useCallback((): void => {
    const r = renamingRef.current;
    renamingRef.current = null;
    setRenaming(null);
    if (r?.name.trim()) void window.api.sessions.rename(r.id, r.name.trim()).catch(reportError);
  }, [reportError]);

  const cancelRename = useCallback((): void => { renamingRef.current = null; setRenaming(null); }, []);

  const changeRename = useCallback((value: string): void => {
    setRenaming((r) => (r ? { ...r, name: value } : r));
  }, []);

  /** 工作区名兜底：close 工作区时会话保留（id 悬空）→「已关闭工作区」；
   * 无 id 的历史会话 →「未归属」。自由视图里这两类都归入「未分区」hull。 */
  const workspaceNameOf = useCallback(
    (wsId?: string): string | undefined => {
      if (!wsId) return t('未归属');
      return workspaces.find((w) => w.id === wsId)?.name ?? t('已关闭工作区');
    },
    [workspaces, t]
  );

  const workspaceAlive = useCallback(
    (wsId?: string): boolean => !!wsId && workspaces.some((w) => w.id === wsId),
    [workspaces]
  );

  /** 自由视图节点数据：非归档的工作会话（列视图同口径、去掉归档桶），入参原始值。
   * 过滤后的列表只用于渲染；位置同步走 allFreeIds。 */
  const toFreeItem = useCallback(
    (s: SessionMeta, next: BoardSummary): FreeCanvasItem => {
      const harness = sessionHarness(s, runtimeLabelOf(s.runtime));
      return {
        id: s.id, name: s.name,
        runtimeLabel: harness?.name ?? runtimeLabelOf(s.runtime),
        harnessId: harness?.id, status: boardIcon(next),
        liveLabel: t(boardStateText[next.state]), liveKind: boardTone(next),
        liveSummary: cardExplanation(s, next, tick),
        branch: s.worktreeBranch, branchTitle: s.worktreePath,
        workspaceName: workspaceNameOf(s.workspaceId), zoneId: workspaceAlive(s.workspaceId) ? s.workspaceId! : '',
        isActive: s.id === activeId, runtime: s.runtime,
        forkSupport: forkSupportOf(s.runtime, runtimeSurface(runtimes.find(r => r.id === s.runtime))),
        needsUnread: next.group === 'needsYou' ? !needsRead.has(s.id) : undefined,
        orchestrated: s.orchestrated === true
      };
    },
    [runtimeLabelOf, workspaceNameOf, workspaceAlive, activeId, runtimes, needsRead, tick, t]
  );

  const onCardReview = useCallback((id: string, kind: 'review' | 'reject') => {
    const s = scopedSessions.find(row => row.id === id);
    if (!s || !canReviewSession(s)) return;
    if (kind === 'reject') {
      setRejectDefaultNote(undefined);
      setRejectTarget(s);
    } else void requestAcceptance(s);
  }, [scopedSessions, requestAcceptance]);

  const renderCard = (item: CardItem, grouped = false): React.JSX.Element => {
    const { next } = item;
    const needsReview = ['review', 'held', 'decide'].includes(next.state) && canReviewSession(item.s, tick);
    const gateRed = next.state === 'blocked' && isDimensionGateRedSession(item.s);
    const harness = sessionHarness(item.s, runtimeLabelOf(item.s.runtime));
    const fault = next.state === 'recover' ? item.s.eventWriteFault : undefined;
    const statusOnly = !item.s.archived && !!currentWorkerDelivery(item.s)?.deliveryRef &&
      ['blocked', 'stored', 'waiting', 'verifying', 'verified', 'integrate'].includes(next.state);
    const detail = cardExplanation(item.s, next, tick);
    const isRenaming = !isFreeView && renaming?.id === item.s.id;
    return (
      <BoardCard
        key={item.s.id}
        sessionId={item.s.id}
        deviceLabel={item.s.deviceExecution?.label}
        replyPreview={fault || gateRed ? undefined : detail}
        workspaceName={grouped || workspaceFilterIds?.length === 1 ? undefined : workspaceNameOf(item.s.workspaceId)}
        stateLabel={t(boardStateText[next.state])}
        pending={next.pending}
        deadlineAt={next.deadlineAt}
        actionLabel={statusOnly ? undefined : cardAction(next, needsReview)}
        actionKind={needsReview ? next.state === 'decide' ? 'reject' : 'review' : undefined}
        onReview={onCardReview}
        name={item.s.name}
        runtimeLabel={harness?.name ?? runtimeLabelOf(item.s.runtime)}
        harnessId={harness?.id}
        status={boardIcon(next)}
        liveKind={boardTone(next)}
        liveSummary={fault ? sessionEventWriteGuidance(fault) : detail}
        failureTitle={fault ? sessionEventWriteTitle(fault.reason) : undefined}
        branch={item.s.worktreeBranch}
        branchTitle={item.s.worktreePath}
        orphanWorktree={!!item.s.meta?.orphanWorktree}
        relTimeTs={next.since}
        isActive={item.s.id === activeId}
        archived={item.s.archived}
        onArchive={archiveFromCard}
        onDelete={deleteFromCard}
        worktreeStatus={archivedWorktreeLabel(item.s, t)}
        onWorktree={showWorktree}
        onSelect={select}
        onContextMenu={openCtxMenuBySessionId}
        needsUnread={
          next.group === 'needsYou'
            ? !needsRead.has(item.s.id)
            : undefined
        }
        orchestrated={item.s.orchestrated === true}
        gateRedLabel={gateRed ? dimensionGateBadgeLabel(item.s.dimensionGates) || undefined : undefined}
        gateRedDetail={gateRed ? dimensionGateDetailText(item.s.dimensionGates) || undefined : undefined}
        renaming={isRenaming}
        renameValue={isRenaming ? renaming.name : ''}
        renameInputRef={isRenaming ? renameInputRef : undefined}
        onRenameChange={changeRename}
        onRenameCommit={commitRename}
        onRenameCancel={cancelRename}
      />
    );
  };
  const freeItems = useMemo<FreeCanvasItem[]>(() =>
    Object.values(buckets).flatMap(items => items.filter(({ s }) => !s.archived).map(({ s, next }) => toFreeItem(s, next))),
    [buckets, toFreeItem]);

  // 自动布局使用全量会话，以免筛选改变分区或分叉的先后次序。
  const { allFreeIds, allFreeZones, createdAtById, forkParents } = useMemo(() => {
    const allFreeIds: string[] = [];
    const allFreeZones: Record<string, string> = {};
    const createdAtById: Record<string, number> = {};
    const forkParents = new Map<string, string>();
    for (const s of sessions) {
      if (!isGlobalBoardSession(s) || s.archived) continue;
      allFreeIds.push(s.id);
      allFreeZones[s.id] = workspaceAlive(s.workspaceId) ? s.workspaceId! : '';
      createdAtById[s.id] = s.createdAt;
      if (s.forkOrigin?.sessionId) forkParents.set(s.id, s.forkOrigin.sessionId);
    }
    return { allFreeIds, allFreeZones, createdAtById, forkParents };
  }, [sessions, workspaceAlive]);

  /** 侧栏工作区顺序（自动布局的簇排布顺序；ChromeBar 即按此数组序渲染） */
  const workspaceOrder = useMemo(() => workspaces.map((w) => w.id), [workspaces]);

  const workspaceFilterOptions = useMemo<BoardFilterOption[]>(() => {
    const ids = new Set<string>(workspaces.map(workspace => workspace.id));
    for (const session of sessions) if (isGlobalBoardSession(session)) ids.add(session.workspaceId ?? '');
    for (const todo of todos) ids.add(todo.workspaceId ?? '');
    return [...ids].sort((a, b) => {
      if (a === '') return 1;
      if (b === '') return -1;
      const ai = workspaceOrder.indexOf(a);
      const bi = workspaceOrder.indexOf(b);
      return (ai < 0 ? Infinity : ai) - (bi < 0 ? Infinity : bi) ||
        (workspaceNameOf(a) ?? '').localeCompare(workspaceNameOf(b) ?? '');
    }).map(id => ({ id, label: workspaceNameOf(id || undefined) ?? t('未归属') }));
  }, [sessions, todos, workspaces, workspaceOrder, workspaceNameOf, t]);

  const panelFilterOptions = BOARD_FILTER_PANEL_ORDER.map(id => ({
    id, label: id === 'todo' ? t('代办') : BOARD_ZONE_PRESENTATION[id].label
  }));
  const toggleWorkspaceFilter = useCallback((id: string): void => {
    const all = workspaceFilterOptions.map(option => option.id);
    const current = workspaceFilterIds ?? all;
    const next = current.includes(id) ? current.filter(value => value !== id) : [...current, id];
    setBoardFilterWorkspaceIds(next.length === all.length ? null : next);
  }, [workspaceFilterIds, workspaceFilterOptions]);
  const togglePanelFilter = useCallback((id: BoardFilterPanel): void => {
    const current = panelFilterIds ?? BOARD_FILTER_PANEL_ORDER;
    const next = current.includes(id) ? current.filter(value => value !== id) : [...current, id];
    setBoardFilterPanelIds(next.length === BOARD_FILTER_PANEL_ORDER.length ? null : next);
  }, [panelFilterIds]);
  const filtersCustomized = workspaceFilterIds !== null || panelFilterIds !== null;

  const unreadNeedsCount = buckets.needsYou.filter(item => !needsRead.has(item.s.id)).length;

  // 点击卡片：选中并聚焦终端（reveal 会自动收回本面板切回工作页）。
  // 点跨工作区卡片：先切工作区再选中，否则终端不可见。
  const selection = useRequestOwner(active);
  const select = useCallback(
    (sessionId: string, forkChildId?: string): void => {
      const token = selection.begin();
      const todo = todos.find(item => item.id === sessionId);
      if (todo) {
        if (taskOpenRef.current) return;
        taskOpenRef.current = true;
        setTaskSeed({ todo, world: getFreeViewLayout().nodes[todo.id] });
        setTaskOpen(true);
        return;
      }
      void (async () => {
        const s = scopedSessions.find((x) => x.id === sessionId);
        let messageId: string | undefined;
        let lookupError: string | undefined;
        if (forkChildId && s) {
          const child = scopedSessions.find(row => row.id === forkChildId);
          const origin = child?.forkOrigin;
          if (origin?.sessionId === sessionId) messageId = origin.messageId;
          else if (!origin && child && forkSupportOf(s.runtime, runtimeSurface(runtimes.find(r => r.id === s.runtime))) === 'gui') {
            try {
              messageId = await legacyForkMessageId(sessionId, forkChildId, () => selection.isCurrent(token));
            } catch (error) {
              lookupError = error instanceof Error ? error.message : String(error);
            }
            if (!selection.isCurrent(token)) return;
          }
        }
        // 看板收起动画（200ms）与工作区切换过场（360ms 滑屏 + 后台预热）同帧并行启动：
        // 点击瞬间立刻平滑收板，露出同步进行的工作区切换动画，不再等切区完全结束才关看板。
        onClose?.();
        const r = await jumpToSession({
          sessionId,
          messageId,
          workspaceId: s?.workspaceId,
          activeWorkspaceId,
          switchWorkspace
        });
        if (!r.ok) {
          flashTip(t('无法跳转：{{message}}', { message: r.message ?? t('工作区可能已关闭') }));
        } else if (forkChildId && !messageId) {
          flashTip(lookupError
            ? t('已打开原会话，分叉记录读取失败：{{message}}', { message: lookupError })
            : t('已打开原会话，找不到对应的分叉消息'));
        }
      })().catch(reportError);
    },
    [todos, scopedSessions, runtimes, selection, onClose, activeWorkspaceId, switchWorkspace, flashTip, reportError, t]
  );

  const { requestArchive, archiveFlowNode } = useArchiveFlow(scopedSessions);

  /** 卡片底部 / 右键：标记完成 / 取消完成标记（按点击时的 phase 快照分流） */
  const markDoneFromCard = useCallback(
    (sessionId: string): void => {
      const s = scopedSessions.find((x) => x.id === sessionId);
      if (!s) return;
      const cancel = s.phase?.value === 'done' && s.phase.source === 'user';
      void window.api.sessions.setPhase(sessionId, { value: cancel ? 'idle' : 'done' }).catch(reportError);
    },
    [scopedSessions, reportError]
  );

  /** 与左栏相同的归档入口（未完成的隔离会话走同一确认分流）。 */
  const archiveFromCard = useCallback(
    (sessionId: string): void => {
      const s = scopedSessions.find((x) => x.id === sessionId);
      if (!s) return;
      requestArchive(s, !s.archived);
    },
    [scopedSessions, requestArchive]
  );

  /** 卡片底部 / 右键：删除（后端仅对已归档会话放行） */
  const deleteFromCard = useCallback((sessionId: string): void => requestDelete([sessionId]), [requestDelete]);

  const openCtxMenu = useCallback((e: React.MouseEvent, s: SessionMeta): void => {
    e.preventDefault();
    e.stopPropagation();
    sessionMenu.openFixed(snapshotCtxMenu(s, e.clientX, e.clientY));
  }, [sessionMenu]);

  const openCtxMenuBySessionId = useCallback(
    (e: React.MouseEvent, sessionId: string): void => {
      const s = scopedSessions.find((x) => x.id === sessionId);
      if (s) openCtxMenu(e, s);
    },
    [scopedSessions, openCtxMenu]
  );

  // 状态列内按侧栏工作区顺序归组；已关闭及无归属会话按各自身份保留。
  const renderWorkspaceGroups = (zone: BoardGroup, items: CardItem[]): React.ReactNode => {
    const groups = new Map<string | undefined, CardItem[]>();
    for (const card of items) {
      const group = groups.get(card.s.workspaceId) ?? [];
      group.push(card);
      groups.set(card.s.workspaceId, group);
    }
    const order = new Map(workspaces.map((workspace, index) => [workspace.id, index]));
    return [...groups.entries()].sort(([a], [b]) => (order.get(a ?? '') ?? Infinity) - (order.get(b ?? '') ?? Infinity))
      .map(([id, groupItems]) => {
        const key = JSON.stringify([zone, id ?? null]);
        return <WorkspaceGroup key={key} name={workspaceNameOf(id) ?? ''} count={groupItems.length}
          expanded={!collapsedGroups.has(key)} onToggle={() => setCollapsedGroups(previous => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          })}>
          {groupItems.map(item => renderCard(item, true))}
        </WorkspaceGroup>;
      });
  };

  // 视图主体：空态块与列网格（状态视图）——与自由画布 xfade 叠放互切。
  // 空态判定只看工作会话；调度入口位于左栏工作区回复气泡。
  const emptyBlock = (
    <div className="ui-empty board-empty">
      <div className="empty-logo" aria-hidden>
        <AppLogo size={56} />
      </div>
      <p className="ui-empty-desc">
        {filterOn ? t('当前工作区还没有工作会话') : t('所有工作区都还没有工作会话')}
      </p>
      <p className="hint-muted">{t('点击左栏 ＋ 新建任务，或问调度 Agent 派活')}</p>
    </div>
  );

  const activeCount = launching + buckets.working.filter(({ next }) => boardTone(next) === 'active').length;
  const firstException = buckets.attention[0];
  const overview = (focus: boolean) => {
    const groups = focus ? ['needsYou'] as const : enabled;
    return <>
      {!focus && firstException && <button type="button" className="board-exceptions" onClick={() => setScope('attention')}>
        <strong>{t('{{n}} 项需核对', { n: buckets.attention.length })}</strong>
        <span>{t(boardStateText[firstException.next.state])} · {firstException.s.name}</span>
        <span>{t('逐项查看')}</span>
      </button>}
      <div className="board-grid" style={{ '--board-panel-count': Math.max(1, groups.length) } as React.CSSProperties}>
        {groups.includes('needsYou') && <Column zone="needsYou" count={buckets.needsYou.length} unreadCount={unreadNeedsCount}>
          {buckets.needsYou.map(item => renderCard(item))}
          {!buckets.needsYou.length && <p className="board-list-empty">{t('暂无需要处理的项目')}</p>}
        </Column>}
        {!focus && panelMatches('working') && <Column zone="working" count={workingCount}
          detail={workingCount ? t('{{active}} 执行 · {{waiting}} 等待',
            { active: activeCount, waiting: workingCount - activeCount }) : undefined}>
          {queues.map(queue => <div key={queue.workspaceId} className="board-queue-line">
            <span>{workspaceNameOf(queue.workspaceId)}</span>
            <strong>{queueLabel(queue)}</strong>
          </div>)}
          {buckets.working.map(item => renderCard(item))}
          {!workingCount && (!scopedSessions.length ? emptyBlock : <p className="board-list-empty">{t('暂无进行中的任务')}</p>)}
        </Column>}
        {!focus && panelMatches('done') && <Column zone="done" count={buckets.done.length} detail={t('近 7 天')}>
          {(allResults ? buckets.done : buckets.done.slice(0, recentLimit)).map(item => renderCard(item))}
          {!buckets.done.length && <p className="board-list-empty">{t('最近 7 天还没有结果')}</p>}
          {buckets.done.length > recentLimit && <button type="button" className="board-show-all" aria-expanded={allResults}
            onClick={() => setAllResults(value => !value)}>
            {allResults ? t('收起结果') : t('查看全部 {{n}} 项结果', { n: buckets.done.length })}
          </button>}
        </Column>}
        {!groups.length && !firstException && <p className="board-list-empty">{t('暂无需要核对的项目')}</p>}
      </div>
    </>;
  };
  const statusBody = <>
    <div className="board-scopes" role="group" aria-label={t('显示范围')}>
      {scopes.map(option => <button type="button" key={option.id} data-scope={option.id}
        aria-pressed={scope === option.id} onClick={() => setScope(option.id)}>
        {option.label} <span>{option.count}</span>
      </button>)}
      {panelMatches('needsYou') && <button type="button" className="board-focus" aria-pressed={scope === 'focus'}
        onClick={() => setScope(scope === 'focus' ? 'overview' : 'focus')}>
        {t('只看等你')} <span>{buckets.needsYou.length}</span>
      </button>}
    </div>
    <div className="xfade-stack board-pages">
      {!scopes.length && <div className="board-filter-empty hint-muted">{t('未选择面板')}</div>}
      <BoardPage shown={scope === 'overview'}>{() => overview(false)}</BoardPage>
      <BoardPage shown={scope === 'focus'}>{() => overview(true)}</BoardPage>
      <BoardPage shown={scope === 'todo'}>{() => <Column zone="todo" count={scopedTodos.length}>
            {Array.from(new Set(scopedTodos.map(todo => todo.workspaceId))).sort((a, b) =>
              workspaceOrder.indexOf(a ?? '') - workspaceOrder.indexOf(b ?? '')).map(workspaceId => {
              const group = scopedTodos.filter(todo => todo.workspaceId === workspaceId).sort((a, b) => b.updatedAt - a.updatedAt);
              const key = JSON.stringify(['todo', workspaceId ?? null]);
              return <WorkspaceGroup key={key} name={workspaceNameOf(workspaceId) ?? ''} count={group.length}
                expanded={!collapsedGroups.has(key)} onToggle={() => setCollapsedGroups(previous => {
                  const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next;
                })}>
                {group.map(todo => <BoardTodoCard key={todo.id} id={todo.id} name={todo.name} task={todo.task} onEdit={() => select(todo.id)} />)}
              </WorkspaceGroup>;
            })}
            {!scopedTodos.length ? <p className="board-todo-empty hint-muted">{t('在新建任务中添加代办')}</p> : null}
          </Column>}</BoardPage>
      {(['other', 'archived', 'attention'] as const).map(zone => <BoardPage key={zone} shown={scope === zone}>
        {() => <Column zone={zone} count={buckets[zone].length}
          detail={zone === 'other' ? t('空闲、已搁置和较早的会话') : undefined}>
          {renderWorkspaceGroups(zone, buckets[zone])}
          {!buckets[zone].length && <p className="board-list-empty">{t('暂无项目')}</p>}
        </Column>}
      </BoardPage>)}
    </div>
  </>;

  return (
    <main ref={boardRootRef} className="board-utility-panel">
      <header className="prompt-task-toolbar board-toolbar">
        <div>
          <h1 title={globalBoardChord || undefined}>{t('全局看板')}</h1>
        </div>
        <div
          className="board-view-switch"
          data-setup-target="global-board-views"
          role="tablist"
          aria-label={t('看板视图')}
          title={t('左右方向键切换视图')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={!isFreeView}
            className="board-view-tab"
            onClick={() => setFreeViewMode('status')}
          >
            {t('状态')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isFreeView}
            className="board-view-tab"
            onClick={() => setFreeViewMode('free')}
          >
            {t('自由')}
          </button>
        </div>
        <div className="prompt-task-toolbar-actions board-management board-management-actions">
          <button
            type="button"
            className="ui-btn board-filter board-icon-btn"
            ref={filterButtonRef}
            aria-expanded={filterOpen}
            aria-haspopup="dialog"
            aria-label={t('过滤')}
            data-filtered={filtersCustomized ? 'true' : undefined}
            onClick={() => setFilterOpen(value => !value)}
          >
            <IconFilter size={15} />
          </button>
          <button
            type="button"
            className="ui-btn primary board-new board-icon-btn"
            aria-label={t('新建')}
            onClick={() => {
              setTaskSeed({});
              setTaskOpen(true);
            }}
          >
            <IconPlus size={15} />
          </button>
        </div>
      </header>

      <BoardFilterMenu
        open={filterOpen}
        anchorRef={filterButtonRef}
        workspaceOptions={workspaceFilterOptions}
        selectedWorkspaceIds={workspaceFilterIds}
        panelOptions={panelFilterOptions}
        selectedPanelIds={panelFilterIds}
        onToggleWorkspace={toggleWorkspaceFilter}
        onTogglePanel={togglePanelFilter}
        currentWorkspaceId={activeWorkspaceId}
        followsActiveWorkspace={followsActiveWorkspace}
        onSelectCurrentWorkspace={() => {
          if (activeWorkspaceId) setFilterActiveWorkspace(true);
        }}
        onSelectAllWorkspaces={() => setBoardFilterWorkspaceIds(null)}
        onSelectAllPanels={() => setBoardFilterPanelIds(null)}
        onClose={() => setFilterOpen(false)}
      />

      <div className="board-panel">
        {todoError ? <ErrorTip message={t('读取代办失败：{{message}}', { message: todoError })} /> : null}
        <div className="xfade-stack board-view-stack">
          <div className={`xfade board-slide board-body board-status-body${!isFreeView ? ' is-shown' : ''}`}
            aria-hidden={isFreeView} ref={element => { element?.toggleAttribute('inert', isFreeView); }}>{statusBody}</div>
          <div className={`xfade board-slide board-body board-free-body${isFreeView ? ' is-shown' : ''}`}
            aria-hidden={!isFreeView} ref={element => { element?.toggleAttribute('inert', !isFreeView); }}>
            {todosLoaded ? <FreeCanvas
              ref={freeCanvasRef}
              items={[...freeItems, ...(panelMatches('todo') ? scopedTodos : []).map(todo => ({
                id: todo.id, name: todo.name.trim() || todo.task.trim().split('\n')[0], runtimeLabel: t('代办'), status: 'idle' as const,
                todoTask: todo.task, workspaceName: workspaceNameOf(todo.workspaceId),
                zoneId: workspaceAlive(todo.workspaceId) ? todo.workspaceId! : '', isActive: false
              }))]}
              createdAtById={createdAtById}
              forkParents={forkParents}
              aliveIds={[...allFreeIds, ...todos.map(todo => todo.id)]}
              zones={{ ...allFreeZones, ...Object.fromEntries(todos.map(todo => [todo.id, workspaceAlive(todo.workspaceId) ? todo.workspaceId! : ''])) }}
              workspaceOrder={workspaceOrder}
              active={isFreeView && !taskOpen}
              sessionRename={active && isFreeView && renaming ? {
                id: renaming.id,
                input: {
                  value: renaming.name,
                  inputRef: renameInputRef,
                  onChange: changeRename,
                  onCommit: commitRename,
                  onCancel: cancelRename
                }
              } : undefined}
              onSelectSession={select}
              onContextMenu={(event, id) => { if (todos.some(todo => todo.id === id)) select(id); else openCtxMenuBySessionId(event, id); }}
              onRequestCreate={({ world, initialTask, stickyId, handover }) => {
                if (taskOpenRef.current) throw new Error(t('请先完成或关闭当前新建任务窗口'));
                taskOpenRef.current = true;
                handoverDraftRef.current = handover?.draft.id;
                setTaskSeed({ world, initialTask, stickyId, handover });
                setTaskOpen(true);
              }}
            /> : null}
          </div>
        </div>
      </div>
      <StatusTicker unreadCount={unreadNeedsCount} needsCount={buckets.needsYou.length} />

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          onHoverEnter={sessionMenu.onSurfaceEnter}
          onHoverLeave={sessionMenu.onSurfaceLeave}
          hold={sessionMenu.hold ?? undefined}
          items={[
            ...(isFreeView
              ? [
                  {
                    id: 'note',
                    label: getFreeViewLayout().notes?.[ctxMenu.sessionId]
                      ? t('编辑备注')
                      : t('添加备注')
                  },
                  ...(getFreeViewLayout().notes?.[ctxMenu.sessionId]
                    ? [{ id: 'clear-note', label: t('清除备注') }]
                    : []),
                  { id: 'note-sep', separator: true }
                ]
              : []),
            { id: 'rename', label: t('重命名') },
            ...(ctxMenu.session.launchKind !== 'shell' && needsRead.has(ctxMenu.sessionId)
              ? [{ id: 'mark-unread', label: t('标记未读') }] : []),
            { id: 'pin', label: ctxMenu.session.pinned ? t('取消置顶') : t('置顶') },
            // 标记完成 / 取消完成标记（仅未归档的 agent 会话；model 已判 done 的无需再标）
            ...(!ctxMenu.archived &&
            ctxMenu.session.type === 'terminal' &&
            ctxMenu.session.launchKind !== 'shell'
              ? ctxMenu.session.phase?.value === 'done'
                ? ctxMenu.session.phase.source === 'user'
                  ? [{ id: 'mark-done', label: t('取消完成标记') }]
                  : []
                : [{ id: 'mark-done', label: t('标记完成') }]
              : []),
            { id: 'archive', label: ctxMenu.archived ? t('取消归档') : t('归档') },
            ...(!ctxMenu.archived &&
            ctxMenu.session.phase?.value === 'needs_you'
              ? [{ id: 'mark-processed', label: t('标记完成并归档') }]
              : []),
            ...(canReviewSession(ctxMenu.session) && !isDimensionGateRedSession(ctxMenu.session) &&
                ['review', 'held', 'decide'].includes(nextBoardItem(ctxMenu.session).state)
              ? [
                { id: 'review-accept', label: nextBoardItem(ctxMenu.session).state === 'decide' ? t('查看交付')
                  : ctxMenu.session.worktreePath && ctxMenu.session.worktreeBranch ? t('验收并合入') : t('验收并归档') },
                { id: 'review-reject', label: t('打回重做') },
                ...(nextBoardItem(ctxMenu.session).state === 'review' ? [{ id: 'review-defer', label: t('稍后验收') }] : [])
              ] : []),
            // R-14 维度门红灯专属：打回（自动附红灯详情）与强制验收（确认框跳过门+留痕）
            ...(isDimensionGateRedSession(ctxMenu.session)
              ? [
                  { id: 'gate-reject', label: t('打回重做（附维度门详情）') },
                  { id: 'gate-force', label: t('强制验收（跳过维度门）'), danger: true }
                ]
              : []),
            ...sessionRestartActions(ctxMenu.session, runtimes, t),
            ...(ctxMenu.orphanWorktree
              ? [
                  {
                    id: 'discard-worktree',
                    label:
                      ctxMenu.orphanWorktreeReason === 'unmerged'
                        ? t('清理 worktree（未合入分支将保留）')
                        : ctxMenu.orphanWorktreeReason === 'dirty'
                          ? t('放弃 worktree 改动并清理')
                          : t('强制清理 worktree'),
                    danger: true
                  }
                ]
              : []),
            // 删除只对已归档会话开放（后端 sessions.close 同样校验）
            ...(ctxMenu.archived ? [{ id: 'delete', label: t('永久删除'), danger: true }] : [])
          ]}
          onClose={closeCtxMenu}
          onSelect={(id) => {
            if (id === 'mark-unread') {
              markNeedsUnread([ctxMenu.sessionId]);
              return;
            }
            if (id === 'note') {
              const sid = ctxMenu.sessionId;
              requestAnimationFrame(() => freeCanvasRef.current?.startNoteEdit(sid));
            } else if (id === 'clear-note') {
              freeCanvasRef.current?.clearNote(ctxMenu.sessionId);
            } else if (id === 'rename') {
              setRenaming({ id: ctxMenu.sessionId, name: ctxMenu.session.name });
            } else if (id === 'pin') {
              const s = ctxMenu.session;
              if (typeof window.api.sessions.setPinned !== 'function') {
                reportError(new Error(t('请完全重启应用后重试')));
                return;
              }
              void window.api.sessions.setPinned(s.id, !s.pinned).catch(reportError);
            } else if (id === 'mark-done') {
              const s = ctxMenu.session;
              markDoneFromCard(s.id);
            } else if (id === 'mark-processed') {
              requestArchive(ctxMenu.session, true, undefined, true);
            } else if (id === 'review-accept') {
              void requestAcceptance(ctxMenu.session);
            } else if (id === 'review-defer') {
              const s = ctxMenu.session;
              void window.api.sessions.review({ sessionId: s.id, decision: 'deferred',
                ...(s.workerDelivery?.deliveryRef ? { deliveryRef: s.workerDelivery.deliveryRef } : {})
              }).then(result => {
                if (result?.ok === false) flashTip(result.error || result.message || t('验收失败，请重新核对交付。'));
                else flashTip(t('已搁置，可在其他会话中继续验收。'));
              }).catch(reportError);
            } else if (id === 'review-reject') {
              setRejectDefaultNote(undefined);
              setRejectTarget(ctxMenu.session);
            } else if (id === 'gate-reject') {
              // 打回默认意见预填红灯详情：Worker 第一时间知道被哪个维度挡下、缺什么
              const detail = dimensionGateDetailText(ctxMenu.session.dimensionGates);
              setRejectDefaultNote(detail || undefined);
              setRejectTarget(ctxMenu.session);
            } else if (id === 'gate-force') {
              void requestAcceptance(ctxMenu.session, true);
            } else if (id === 'archive') {
              requestArchive(ctxMenu.session, !ctxMenu.archived);
            } else if (id === 'respawn' || id === 'new-conversation') {
              void runSessionRestart(ctxMenu.sessionId, id).catch(reportError);
            } else if (id === 'discard-worktree') {
              setDiscardConfirm({
                sessionId: ctxMenu.sessionId,
                path: ctxMenu.orphanWorktree!,
                reason: ctxMenu.orphanWorktreeReason,
                branch: ctxMenu.orphanWorktreeBranch
              });
            } else if (id === 'delete') {
              deleteFromCard(ctxMenu.sessionId);
            }
          }}
        />
      )}

      <AppConfirmDialog
        open={!!discardConfirm}
        title={t('清理遗留 worktree')}
        detail={
          discardConfirm?.reason === 'unmerged'
            ? t(
                'worktree 本身没有未提交改动，但分支 {{branch}} 有未合入提交。\n将删除目录：{{path}}\n分支保留，回主仓 git merge {{branch}} 可取回工作。此操作不可撤销。',
                { branch: discardConfirm.branch ?? '', path: discardConfirm.path }
              )
            : t(
                '将强制删除会话的隔离 worktree{{dirtySuffix}}：\n{{path}}\n{{mergedNote}}此操作不可撤销。',
                {
                  dirtySuffix: discardConfirm?.reason === 'dirty' ? t('（含未提交改动）') : '',
                  path: discardConfirm?.path ?? '',
                  mergedNote: discardConfirm?.branch
                    ? t('分支 {{branch}} 若已合入将一并删除，未合入则保留。\n', {
                        branch: discardConfirm.branch
                      })
                    : ''
                }
              )
        }
        confirmLabel={t('放弃并清理')}
        danger
        onCancel={() => setDiscardConfirm(null)}
        onConfirm={() => {
          if (!discardConfirm) return;
          const { sessionId } = discardConfirm;
          setDiscardConfirm(null);
          closeCtxMenu();
          void window.api.sessions.discardWorktree(sessionId).then(result => {
            if (!result.ok) reportCleanupError(new Error(result.message || t('清理 worktree 失败')), sessionId);
            else if (result.message) reportError(new Error(result.message));
          }).catch(error => reportCleanupError(error, sessionId));
        }}
      />
      <WorktreeCleanupErrorDialog failure={cleanupError} onClose={() => setCleanupError(null)} onFailure={reportCleanupError} onRetryDelete={deleteFromCard} />
      {deleteFlowNode}
      {worktreeFlowNode}
      <NewTaskDialog
        open={taskOpen}
        runtimes={runtimes}
        workspace={workspaces.find(w => w.id === (taskSeed.todo ? taskSeed.todo.workspaceId : taskSeed.handover?.draft.workspaceId ?? activeWorkspaceId))}
        todo={taskSeed.todo}
        extensionSkillNames={taskSeed.todo?.advanced.extensionSource?.skillNames}
        onTodoSaved={todo => {
          if (!isFreeView && panelMatches('todo')) setScope('todo');
          if (taskSeed.world) freeCanvasRef.current?.placeSession(todo.id, taskSeed.world, taskSeed.stickyId ? { id: taskSeed.stickyId } : undefined);
        }}
        initialTask={taskSeed.initialTask}
        initialName={taskSeed.handover?.draft.name}
        initialSource={taskSeed.handover?.draft.sourceRoot}
        lockedTask={taskSeed.handover?.draft.lockedTask}
        onClose={closeTask}
        onOpenWorkerSettings={onOpenWorkerSettings ? () => {
          closeTask();
          // The board floats above Settings; close it before navigating there.
          onClose?.();
          onOpenWorkerSettings();
        } : undefined}
        onDelegate={async ({ task, attachments, submissionId, supplement, runtime, isolate, name, advanced, source, isolationGroups }) => {
          const seed = taskSeed;
          const r = await delegateTaskSession({
            task, submissionId, ...(attachments?.length ? { attachments } : {}),
            runtime,
            isolate,
            name: name || undefined,
            ...(isolationGroups ? { isolationGroups } : {}),
            ...(seed.handover ? { handoverDraftId: seed.handover.draft.id, handoverSupplement: supplement ?? '' } : {}),
            ...source,
            ...advanced
          });
          if (r.queued && seed.handover && seed.world && !rememberQueuedHandover({ id: seed.handover.draft.id,
            from: seed.handover.draft.sourceId, port: seed.handover.fromPort, world: seed.world })) {
            flashTip(t('交接任务已排队，但无法保存画布落点；创建后请从会话列表打开'));
          }
          if (seed.world && r.session) {
            freeCanvasRef.current?.placeSession(
              r.session.id,
              seed.world,
              seed.handover ? { id: seed.handover.draft.sourceId, port: seed.handover.fromPort, kind: 'handover' } :
                seed.stickyId ? { id: seed.stickyId } : undefined
            );
          }
          return r;
        }}
        onBlankSession={async (runtime, name, advanced, source, isolation) => {
          const seed = taskSeed;
          await createTaskSession({ runtime, ...(name ? { name } : {}), ...advanced, ...source, ...isolation })
            .then((s) => {
              if (seed.world && s?.id) {
                freeCanvasRef.current?.placeSession(
                  s.id,
                  seed.world,
                  seed.stickyId ? { id: seed.stickyId } : undefined
                );
              }
            });
        }}
      />
      {archiveFlowNode}
      <BoardReviewDialog
        open={!!rejectTarget}
        title={[t('打回「{{name}}」', { name: rejectTarget?.name ?? '' }),
          rejectTarget?.workerDelivery?.round ? t('第 {{round}} 轮交付', { round: rejectTarget.workerDelivery.round }) : ''
        ].filter(Boolean).join(' · ')}
        confirmLabel={t('打回并继续改')}
        defaultNote={rejectDefaultNote ?? t('请按验收意见继续修改')}
        onCancel={() => {
          setRejectTarget(null);
          setRejectDefaultNote(undefined);
        }}
        onConfirm={(note) => {
          const s = rejectTarget;
          setRejectTarget(null);
          setRejectDefaultNote(undefined);
          if (!s) return;
          void window.api.sessions
            .review({ sessionId: s.id, decision: 'rejected', note,
              ...(s.workerDelivery?.deliveryRef ? { deliveryRef: s.workerDelivery.deliveryRef } : {})
            })
            .then((r) => {
              if (r?.ok === false) flashTip(r.error || r.message || t('验收失败，请重新核对交付。'));
            })
            .catch((err: unknown) => {
              flashTip(err instanceof Error ? err.message : String(err));
            });
        }}
      />
      {acceptanceDialog}
    </main>
  );
}
