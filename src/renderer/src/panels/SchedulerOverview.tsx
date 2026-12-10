import { useSchedulerOverviewVisibility } from '../hooks/useSchedulerOverviewVisibility';
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { WorkspaceInfo } from '../../../shared/types';
import { getOrchestratorSurface } from '../chatSurface/orchestratorSurface';
import { useSessionNotes, type SessionNotesHost } from '../chatSurface/useSessionNotes';
import { ChatResetDialog, type ChatResetTarget } from '../components/ChatResetDialog';
import { MailEnvelopeViewport } from '../components/MailEnvelopeViewport';
import { IconLayout, IconRefresh, IconShrink, IconStageManager } from '../components/icons';
import { prefersReducedMotion, type Presence } from '../components/motion';
import { subscribeInteractionPreferences } from '../interactionPreferences';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { useUiActionsStore } from '../store';
import { workspaceAvatarImageSrc, workspaceAvatarValue } from '../workspaceIcons';
import { SchedulerConversation, SchedulerIdentity, schedulerMessageRole, useSchedulerActionStyle } from './SchedulerConversation';
import { SchedulerOverviewResize, type SchedulerOverviewSize } from './SchedulerOverviewResize';
import { SchedulerOverviewFilter, SchedulerStatusPicker } from './SchedulerOverviewStatus';
import { animateStageLayout, captureStagePanelBounds, type StagePanelBounds } from './schedulerOverviewStageMotion';
import { captureSchedulerSlotBounds, useSchedulerOverviewReorder, type SchedulerReorderRelease, type SchedulerSlotBounds } from './useSchedulerOverviewReorder';
import { ExpertFriendsPicker, ExpertFriendSheet, useExpertFriends } from './ExpertFriends';
import { assignedOverviewStatus, UNMARKED_STATUS, useSchedulerOverviewStatuses, type SchedulerOverviewStatus } from './schedulerOverviewStatuses';
import type { SchedulerReplySnapshot } from './SchedulerReplyBubble';
import { panelOriginY } from './agentFloatGeom';

const MAX_STAGGER_STEPS = 3;
const PANEL_SIZES_KEY = 'muster.schedulerOverviewSizes.v1';
const PANEL_ORDER_KEY = 'muster.schedulerOverviewOrder.v1';

type StageLayoutChange = { before: StagePanelBounds[]; reveal?: string; focus?: string };
type SlotArrangement = { before: SchedulerSlotBounds[]; thumbnail?: HTMLElement };

function animateArrangement(track: HTMLElement, { before, thumbnail }: SlotArrangement): () => void {
  track.dataset.arranging = 'prepare';
  const scroller = track.parentElement;
  track.toggleAttribute('data-arrange-fits', !track.hasAttribute('data-stage-manager') && !!scroller && scroller.scrollWidth <= scroller.clientWidth);
  const moves = before.flatMap(({ slot, bounds }) => {
    if (slot.parentElement !== track) return [];
    const target = slot.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !target.width || !target.height) return [];
    const x = bounds.left - target.left;
    const y = bounds.top - target.top;
    const scaleX = bounds.width / target.width;
    const scaleY = bounds.height / target.height;
    if (x === 0 && y === 0 && scaleX === 1 && scaleY === 1) return [];
    return [{ slot, transform: `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})` }];
  });
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    delete track.dataset.arranging;
    delete track.dataset.arrangeFits;
    if (thumbnail) delete thumbnail.dataset.schedulerDropSettling;
  };
  if (!moves.length) {
    finish();
    return finish;
  }

  // 布局已经到终态。先将各列绘制回原位置和尺寸，再一次性开始各列的过渡。
  if (thumbnail) thumbnail.dataset.schedulerDropSettling = '';
  for (const { slot, transform } of moves) slot.style.setProperty('--scheduler-arrange-transform', transform);
  void track.offsetWidth;
  track.dataset.arranging = 'play';
  for (const { slot } of moves) slot.style.removeProperty('--scheduler-arrange-transform');
  const transitions = moves.flatMap(({ slot }) => slot.getAnimations?.() ?? []);
  if (transitions.length) void Promise.allSettled(transitions.map(transition => transition.finished)).then(finish);
  else finish();
  return () => {
    finish();
    for (const transition of transitions) transition.cancel();
  };
}

function storedPanelOrder(): string[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(PANEL_ORDER_KEY) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : [];
  } catch { return []; }
}

function storedPanelSizes(): Map<string, SchedulerOverviewSize> {
  const sizes = new Map<string, SchedulerOverviewSize>();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PANEL_SIZES_KEY) ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return sizes;
    for (const [id, entry] of Object.entries(stored as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const size: SchedulerOverviewSize = {};
      for (const axis of ['w', 'h'] as const) {
        const value = (entry as Record<string, unknown>)[axis];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) size[axis] = value;
      }
      if (size.w !== undefined || size.h !== undefined) sizes.set(id, size);
    }
  } catch {
    // 缺失或损坏的偏好使用默认尺寸。
  }
  return sizes;
}

type ConversationNotes = {
  workspaceId: string;
  host: SessionNotesHost;
  viewRef: React.RefObject<HTMLDivElement>;
};

const SchedulerOverviewCard = React.memo(function SchedulerOverviewCard({
  workspace, stage, active, live, thumbnail, stageManager, canReorder, visible, sharedNotes, size, status, statusKinds, onChooseStatus, onResize, onReset
}: {
  workspace: WorkspaceInfo;
  stage: Presence['stage'];
  active: boolean;
  live: boolean;
  thumbnail: boolean;
  stageManager: boolean;
  canReorder: boolean;
  visible: boolean;
  sharedNotes?: ConversationNotes;
  size?: SchedulerOverviewSize;
  status: SchedulerOverviewStatus;
  statusKinds: readonly SchedulerOverviewStatus[];
  onChooseStatus: (workspaceId: string, statusId: string) => void;
  onResize: (workspaceId: string, size: SchedulerOverviewSize) => void;
  onReset: (target: ChatResetTarget) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { flashTip, requestOpenWorkspaceFile } = useUiActionsStore();
  const surface = getOrchestratorSurface(workspace.id);
  const busy = useSyncExternalStore(surface.subscribe, () => surface.getSnapshot().busy);
  const background = useSyncExternalStore(surface.subscribe, () => !!surface.getSnapshot().schedulerBackground);
  const expertView = useExpertFriends(workspace.id, live);
  const viewingExpert = expertView.sheet.presence.mounted;
  const actionStyle = useSchedulerActionStyle(workspace.id);
  const viewRef = useRef<HTMLDivElement>(null);
  const getMessageRole = useCallback((messageId: string) => schedulerMessageRole(surface, messageId), [surface]);
  const notesHost = useSessionNotes({
    sessionId: sharedNotes ? '' : workspace.id,
    draftKey: surface.caps.draftKey,
    getMessageRole,
    viewRef,
    flashTip,
    requestOpenWorkspaceFile
  });
  return (
    <section className="agent-float-panel scheduler-overview-card mp-panel" aria-label={workspace.name} tabIndex={stageManager ? -1 : undefined}
      data-mp-stage={stage} style={actionStyle}>
      <SchedulerOverviewResize workspaceId={workspace.id} name={workspace.name} active={active && !stageManager} size={size} onResize={onResize} />
      <MailEnvelopeViewport mailboxId={`orchestrator:${workspace.id}`} showIncoming={false} enabled={active && visible && !background} />
      <div className="agent-panel-body">
        <header className="agent-header">
          {canReorder ? (
            <div className="scheduler-overview-reorder-handle" data-scheduler-reorder="" tabIndex={0} role="group"
              aria-label={t('调整 {{name}} 面板顺序', { name: workspace.name })} aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"
              title={`${workspace.name} · ${t('长按拖动排序，Shift + 方向键也可调整')}`}>
              <SchedulerIdentity workspace={workspace} />
            </div>
          ) : <SchedulerIdentity workspace={workspace} />}
          <div className="scheduler-overview-card-actions">
            <ExpertFriendsPicker view={expertView} interactive={active} />
            <SchedulerStatusPicker active={active} status={status} kinds={statusKinds}
              onChoose={statusId => onChooseStatus(workspace.id, statusId)} />
            <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" disabled={!active || busy}
              aria-label={t('重置')} title={t('清空聊天并开始新 Pi 会话')}
              onClick={() => onReset({ workspaceId: workspace.id, purpose: 'dispatch', surface })}>
              <IconRefresh size={16} />
            </button>
          </div>
        </header>
        <div className="agent-panel-surfaces">
          <div ref={sharedNotes?.viewRef ?? viewRef} data-agent-purpose="dispatch"
            className="agent-panel-purpose-view agent-panel-dispatch-view"
            aria-hidden={viewingExpert || undefined} {...(viewingExpert ? { inert: '' } : {})}>
            <SchedulerConversation surface={surface} workspace={workspace}
              live={live} interactionActive={active && !viewingExpert} disabled={!active || viewingExpert}
              transcriptActive={thumbnail && !viewingExpert ? live : undefined}
              notesHost={sharedNotes?.host ?? notesHost} findEnabled={active && !viewingExpert} />
          </div>
          <ExpertFriendSheet view={expertView} interactive={active} />
        </div>
      </div>
    </section>
  );
});

export function SchedulerOverview({
  id, open, presence, workspaces, selectedWorkspaceId, stageManager, onStageManagerChange,
  singleNotes, replies, markRead, getWorkspaceAnchor, onClose
}: {
  id: string;
  open: boolean;
  presence: Presence;
  workspaces: readonly WorkspaceInfo[];
  selectedWorkspaceId: string | null;
  stageManager: boolean;
  onStageManagerChange: (stage: boolean) => void;
  singleNotes: ConversationNotes | null;
  replies: Record<string, SchedulerReplySnapshot>;
  markRead: (workspaceId: string, messageId?: string) => void;
  getWorkspaceAnchor: (workspaceId: string) => DOMRect | undefined;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { flashTip } = useUiActionsStore();
  const reducedMotion = useSyncExternalStore(subscribeInteractionPreferences, prefersReducedMotion);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const arrangeFrom = useRef<SlotArrangement | null>(null);
  const reorderFocus = useRef<{ slot: Element | null; handle: HTMLElement | null } | null>(null);
  const stageLayoutChange = useRef<StageLayoutChange | null>(null);
  const splitFocus = useRef<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const filterRef = useRef<HTMLButtonElement>(null);
  const revealedWorkspaceId = useRef<string | null>(null);
  const pressedBlank = useRef<Element | null>(null);
  const [staggerEntry, setStaggerEntry] = useState(true);
  const [resetTarget, setResetTarget] = useState<ChatResetTarget | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [sizes, setSizes] = useState(storedPanelSizes);
  const [panelOrder, setPanelOrder] = useState(() => ({ ids: storedPanelOrder(), announcement: '' }));
  const [focusedWorkspaceId, setFocusedWorkspaceId] = useState<string | null>(null);
  const orderedWorkspaces = useMemo(() => {
    const remaining = new Map(workspaces.map(workspace => [workspace.id, workspace]));
    const ordered = panelOrder.ids.flatMap(id => {
      const workspace = remaining.get(id);
      remaining.delete(id);
      return workspace ? [workspace] : [];
    });
    return ordered.concat([...remaining.values()]);
  }, [panelOrder.ids, workspaces]);
  const statuses = useSchedulerOverviewStatuses();
  const { assignments, assign, hidden } = statuses;
  const shownIds = useMemo(() => new Set(orderedWorkspaces
    .filter(workspace => !hidden.has(assignedOverviewStatus(assignments, workspace.id)))
    .map(workspace => workspace.id)), [assignments, hidden, orderedWorkspaces]);
  const stageFocusId = stageManager ? (
    [focusedWorkspaceId, selectedWorkspaceId].find(workspaceId => workspaceId !== null && shownIds.has(workspaceId))
    ?? shownIds.values().next().value ?? null
  ) : null;
  if (stageManager && focusedWorkspaceId !== stageFocusId) setFocusedWorkspaceId(stageFocusId);
  const readableIds = useMemo(() => stageFocusId ? new Set([stageFocusId]) : shownIds, [stageFocusId, shownIds]);
  const chooseStatus = useCallback((workspaceId: string, statusId: string) => {
    assign(workspaceId, statusId);
    if (hidden.has(statusId)) filterRef.current?.focus({ preventScroll: true });
  }, [assign, hidden]);
  const sizesRef = useRef(sizes);
  const saveSizes = useCallback((next: Map<string, SchedulerOverviewSize>) => {
    sizesRef.current = next;
    setSizes(next);
    try {
      if (next.size) localStorage.setItem(PANEL_SIZES_KEY, JSON.stringify(Object.fromEntries(next)));
      else localStorage.removeItem(PANEL_SIZES_KEY);
    } catch { flashTip(t('面板尺寸保存失败')); }
  }, [flashTip, t]);
  const resizePanel = useCallback((workspaceId: string, size: SchedulerOverviewSize) => {
    saveSizes(new Map(sizesRef.current).set(workspaceId, size));
  }, [saveSizes]);
  const active = open && presence.stage === 'in';
  const visibleIds = useSchedulerOverviewVisibility({ rootRef: scrollerRef, active, workspaces: orderedWorkspaces, shownIds: readableIds, replies, markRead });
  const canArrange = !stageManager && shownIds.size > 0 && workspaces.some(workspace => sizes.has(workspace.id));
  const reorderable = [...shownIds].filter(workspaceId => workspaceId !== stageFocusId);
  const canReorder = active && reorderable.length > 1;
  useOverlayDismiss(open, onClose, { dismissOnEscape: false });

  const rememberSplitFocus = (target: Element): void => {
    if (stageManager) return;
    const workspaceId = target.closest<HTMLElement>('[data-scheduler-workspace]')?.dataset.schedulerWorkspace;
    if (workspaceId) splitFocus.current = workspaceId;
  };

  const toggleStageManager = () => {
    stageLayoutChange.current = { before: captureStagePanelBounds(trackRef.current), reveal: stageFocusId ?? undefined };
    if (!stageManager) setFocusedWorkspaceId(splitFocus.current ?? focusedWorkspaceId);
    else splitFocus.current = stageFocusId;
    onStageManagerChange(!stageManager);
  };

  const focusThumbnail = (workspaceId: string) => {
    stageLayoutChange.current = { before: captureStagePanelBounds(trackRef.current), focus: workspaceId };
    setFocusedWorkspaceId(workspaceId);
  };

  const arrangePanels = () => {
    const track = trackRef.current;
    if (track) {
      const slots = Array.from(track.querySelectorAll<HTMLElement>(':scope > [data-scheduler-workspace]:not([hidden])'));
      arrangeFrom.current = { before: captureSchedulerSlotBounds(slots) };
    }
    saveSizes(new Map());
  };

  const releaseReorder = ({ workspaceId, index, before, handle, cancelled }: SchedulerReorderRelease) => {
    const from = reorderable.indexOf(workspaceId);
    if (from < 0) return;
    const moved = from !== index && !cancelled;
    let ids = panelOrder.ids;
    let announcement = cancelled ? t('已取消面板排序') : '';
    if (moved) {
      const next = [...reorderable];
      next.splice(from, 1);
      next.splice(index, 0, workspaceId);
      let at = 0;
      const eligible = new Set(reorderable);
      ids = orderedWorkspaces.map(workspace => eligible.has(workspace.id) ? next[at++] : workspace.id);
      const name = orderedWorkspaces.find(workspace => workspace.id === workspaceId)?.name;
      announcement = t('{{name}} 已移到第 {{position}} 位', { name, position: index + 1 });
      try { sessionStorage.setItem(PANEL_ORDER_KEY, JSON.stringify(ids)); }
      catch { flashTip(t('面板顺序保存失败')); }
    }
    if (!before.length && !announcement) return;
    const slot = handle.closest<HTMLElement>('[data-scheduler-workspace]');
    arrangeFrom.current = { before, thumbnail: slot?.dataset.stagePanel === 'thumbnail' ? slot : undefined };
    if (moved || cancelled) reorderFocus.current = {
      slot, handle: document.activeElement === handle ? handle : null
    };
    setPanelOrder({ ids, announcement });
  };
  const reorder = useSchedulerOverviewReorder({ active: canReorder, vertical: stageManager,
    scope: reorderable.join('\0'), onRelease: releaseReorder });

  useLayoutEffect(() => {
    const track = trackRef.current;
    const arrangement = arrangeFrom.current;
    arrangeFrom.current = null;
    const focus = reorderFocus.current;
    reorderFocus.current = null;
    if (focus?.slot?.isConnected) {
      focus.slot.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      focus.handle?.focus({ preventScroll: true });
    }
    if (track && arrangement?.before.length && !reducedMotion) return animateArrangement(track, arrangement);
  }, [panelOrder, reducedMotion, shownIds, sizes, stageFocusId, stageManager]);

  useLayoutEffect(() => {
    if (active) closeRef.current?.focus({ preventScroll: true });
    else {
      pressedBlank.current = null;
      setResetTarget(null);
      setFilterOpen(false);
    }
  }, [active]);

  useLayoutEffect(() => {
    if (stageManager || !open || !selectedWorkspaceId || !shownIds.has(selectedWorkspaceId)
      || revealedWorkspaceId.current === selectedWorkspaceId) return;
    const column = Array.from(scrollerRef.current?.querySelectorAll<HTMLElement>('[data-scheduler-workspace]') ?? [])
      .find(element => element.dataset.schedulerWorkspace === selectedWorkspaceId);
    if (!column) return;
    revealedWorkspaceId.current = selectedWorkspaceId;
    column.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [open, selectedWorkspaceId, shownIds, stageManager, orderedWorkspaces]);

  useLayoutEffect(() => {
    const change = stageLayoutChange.current;
    stageLayoutChange.current = null;
    const track = trackRef.current;
    const scroller = scrollerRef.current;
    if (!change || !track || !scroller) return;
    const slotFor = (workspaceId: string | undefined) => Array.from(track.children).find(
      (slot): slot is HTMLElement => slot instanceof HTMLElement && slot.dataset.schedulerWorkspace === workspaceId
    );
    const finish = animateStageLayout(track, reducedMotion ? [] : change.before, () => {
      if (stageManager) scroller.scrollLeft = 0;
      else if (change.reveal) slotFor(change.reveal)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    });
    if (change.focus) slotFor(change.focus)?.querySelector<HTMLElement>('.scheduler-overview-card')?.focus({ preventScroll: true });
    return finish;
  }, [reducedMotion, stageFocusId, stageManager]);

  useLayoutEffect(() => {
    if (presence.stage === 'out') {
      setStaggerEntry(false);
      return;
    }
    if (presence.stage !== 'enter') return;
    const slots = Array.from(scrollerRef.current?.querySelectorAll<HTMLElement>('[data-scheduler-workspace]') ?? []);
    // 槽位提供静止坐标。先取布局，再统一写飞出起点，反向时沿用原值。
    const flights = slots.map(slot => {
      const bounds = slot.getBoundingClientRect();
      const anchor = getWorkspaceAnchor(slot.dataset.schedulerWorkspace!);
      const distance = anchor ? Math.min(148, Math.max(52, (bounds.left - anchor.right) * 0.32)) : 52;
      return { slot, originY: panelOriginY(bounds, anchor), distance };
    });
    for (const { slot, originY, distance } of flights) {
      slot.style.setProperty('--panel-origin-y', originY);
      slot.style.setProperty('--scheduler-flight-x', `${-distance}px`);
    }
  }, [getWorkspaceAnchor, presence.stage]);

  return createPortal(
    <div className="scheduler-overview" data-overlay-root="" {...presence.spread}
      aria-hidden={!active || undefined} {...(!active ? { inert: '' } : {})}
      data-stagger-entry={staggerEntry || undefined}
      onPointerDownCapture={event => {
        const target = event.target;
        const primary = active && event.isPrimary !== false && event.button === 0;
        const track = trackRef.current;
        if (primary && track?.dataset.arranging && target instanceof Element && target.closest('.scheduler-overview-resizer')) {
          delete track.dataset.arranging;
        }
        if (primary && target instanceof Element) rememberSplitFocus(target);
        pressedBlank.current = primary && !filterOpen && target instanceof Element
          && target.hasAttribute('data-scheduler-dismiss') ? target : null;
      }}
      onPointerUpCapture={event => {
        if (event.target !== pressedBlank.current) pressedBlank.current = null;
      }}
      onPointerCancelCapture={() => { pressedBlank.current = null; }}
      onClick={event => {
        const start = pressedBlank.current;
        pressedBlank.current = null;
        if (active && start === event.target) onClose();
      }}>
      <div className="scheduler-overview-backdrop mp-scrim-layer backdrop-blur-overlay mp-scrim" {...presence.spread} aria-hidden />
      <section id={id} className="scheduler-overview-sheet" {...presence.spread}
        role="dialog" aria-labelledby={`${id}-title`} data-scheduler-dismiss="">
        <h2 id={`${id}-title`} className="scheduler-overview-title">{t('工作区对话')}</h2>
        <div className="scheduler-overview-tools mp-scrim" {...presence.spread} data-scheduler-dismiss="">
          <SchedulerOverviewFilter open={active && filterOpen} onOpenChange={setFilterOpen} triggerRef={filterRef}
            statuses={statuses} />
          <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" disabled={!canArrange}
            aria-label={t('整理')} title={t('统一面板尺寸')} data-tooltip-side="" onClick={arrangePanels}>
            <IconLayout size={16} />
          </button>
          <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn scheduler-stage-toggle"
            aria-label={t('台前调度')} title={t('台前调度')} data-tooltip-side="" aria-pressed={stageManager} onClick={toggleStageManager}>
            <IconStageManager size={16} />
          </button>
          <button ref={closeRef} type="button" className="agent-chat-clear-btn agent-panel-icon-btn"
            aria-label={t('收起并排对话')} title={t('收起并排对话')} data-tooltip-side="" onClick={onClose}>
            <IconShrink size={18} />
          </button>
        </div>
        <div className="scheduler-overview-scroller" ref={scrollerRef} tabIndex={0}
          role="region" aria-label={t('工作区对话列表')} data-scheduler-dismiss="">
          <div ref={trackRef} className="scheduler-overview-track" data-scheduler-dismiss=""
            data-stage-manager={stageFocusId ? '' : undefined}
            style={stageFocusId && shownIds.size > 1 ? { '--scheduler-stage-thumbnails': shownIds.size - 1 } as React.CSSProperties : undefined}
            {...reorder}
            onFocusCapture={event => rememberSplitFocus(event.target)}>
            {orderedWorkspaces.map((workspace, index) => {
              const size = sizes.get(workspace.id);
              const shown = shownIds.has(workspace.id);
              const live = active && shown;
              const thumbnail = !!stageFocusId && workspace.id !== stageFocusId;
              const thumbnailLabel = thumbnail ? t('聚焦 {{name}} 面板', { name: workspace.name }) : undefined;
              const avatar = workspaceAvatarValue(workspace.avatar);
              const avatarImage = thumbnail && shown ? workspaceAvatarImageSrc(avatar) : undefined;
              const statusId = assignedOverviewStatus(assignments, workspace.id);
              const status = statuses.kinds.find(kind => kind.id === statusId) ?? UNMARKED_STATUS;
              return (
                <div key={workspace.id} className="scheduler-overview-slot" data-scheduler-workspace={workspace.id}
                  data-stage-panel={stageFocusId ? (thumbnail ? 'thumbnail' : 'main') : undefined}
                  hidden={!shown} data-scheduler-dismiss="" style={{
                    '--scheduler-stagger': Math.min(index, MAX_STAGGER_STEPS),
                    '--scheduler-panel-w': size?.w === undefined ? undefined : `${size.w}px`,
                    '--scheduler-panel-h': size?.h === undefined ? undefined : `${size.h}px`
                  } as React.CSSProperties}>
                  <div className="scheduler-overview-panel-motion">
                    <div className="scheduler-overview-panel-view" aria-hidden={thumbnail || undefined}
                      {...(thumbnail ? { inert: '' } : {})}
                      style={thumbnail ? { transform: 'scale(var(--scheduler-stage-scale))' } : undefined}>
                      <SchedulerOverviewCard workspace={workspace} stage={presence.stage}
                        active={live && !thumbnail} live={live} thumbnail={thumbnail} stageManager={stageManager}
                        canReorder={canReorder && live && !stageManager}
                        visible={visibleIds.has(workspace.id)}
                        sharedNotes={singleNotes?.workspaceId === workspace.id ? singleNotes : undefined}
                        status={status} statusKinds={statuses.kinds} onChooseStatus={chooseStatus}
                        size={size} onResize={resizePanel} onReset={setResetTarget} />
                    </div>
                  </div>
                  {thumbnail && shown ? (
                    <button type="button" className="scheduler-stage-thumbnail" aria-label={thumbnailLabel}
                      data-scheduler-reorder={canReorder ? '' : undefined}
                      aria-keyshortcuts={canReorder ? 'Shift+ArrowUp Shift+ArrowDown' : undefined}
                      title={canReorder ? `${thumbnailLabel} · ${t('长按拖动排序，Shift + 方向键也可调整')}` : thumbnailLabel}
                      onClick={() => focusThumbnail(workspace.id)}>
                      <span className="scheduler-stage-thumbnail-label">
                        <span className="scheduler-stage-thumbnail-icon" aria-hidden="true">
                          {avatarImage ? <img src={avatarImage} alt="" draggable={false} /> : avatar}
                        </span>
                        <span className="scheduler-stage-thumbnail-name">{workspace.name}</span>
                      </span>
                    </button>
                  ) : null}
                </div>
              );
            })}
            {shownIds.size === 0 ? (
              <div className="scheduler-overview-empty">
                <p role="status">{t('没有符合筛选条件的面板')}</p>
                <button type="button" className="btn" onClick={() => statuses.showAll(true)}>{t('显示全部状态')}</button>
              </div>
            ) : null}
          </div>
        </div>
        <div role="status" className="scheduler-overview-reorder-announcement">{panelOrder.announcement}</div>
      </section>
      <ChatResetDialog target={active && workspaces.some(workspace => workspace.id === resetTarget?.workspaceId) ? resetTarget : null}
        onClose={() => setResetTarget(null)} />
    </div>,
    document.body
  );
}
