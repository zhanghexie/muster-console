import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ExpertFriendSummary } from '../../../shared/expertFriends';
import { ChatSurfaceView } from '../chatSurface/ChatSurfaceView';
import { useAgentSessionSurface } from '../chatSurface/agentSessionSurface';
import { IconChevronDown } from '../components/icons';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { MOTION, usePresence, usePresenceValue } from '../components/motion';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useDomEvent } from '../hooks/useDomEvent';
import { useExternalEvent } from '../hooks/useExternalEvent';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { subagentAvatarUrl } from '../subagentAvatars';
import { jumpToSession } from '../sessionJump';

const noExperts: ExpertFriendSummary[] = [];
const subscribeSessions = (listener: (event: void) => void) => window.api.on('sessions:changed', () => listener());

export function useExpertFriends(workspaceId: string | null, active: boolean) {
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<{ workspaceId: string; expertId: string } | null>(null);
  const [recent, setRecent] = useState<Record<string, string>>({});
  const pickerDismiss = useRef<(() => void) | null>(null);
  const ready = active && Boolean(workspaceId) && typeof window.api.expertFriends?.list === 'function';
  useExternalEvent<void>(ready ? subscribeSessions : null, () => setRevision(value => value + 1));
  const rosterQuery = useAsyncQuery(ready ? [workspaceId, revision] : null, async () => ({
    workspaceId, experts: await window.api.expertFriends.list(workspaceId!)
  }));
  const experts = rosterQuery.data?.workspaceId === workspaceId ? rosterQuery.data?.experts ?? noExperts : noExperts;
  const expert = ready && open?.workspaceId === workspaceId ? experts.find(item => item.id === open.expertId) : undefined;
  const sheet = usePresenceValue(expert);
  return {
    available: ready,
    experts,
    rosterError: rosterQuery.error,
    loading: rosterQuery.loading,
    selectedId: workspaceId ? expert?.id ?? recent[workspaceId] : undefined,
    open: !!expert,
    sheet,
    revision,
    pickerDismiss,
    refresh: () => setRevision(value => value + 1),
    close: () => setOpen(null),
    select(expertId: string) {
      if (!workspaceId || !experts.some(item => item.id === expertId)) return;
      setRecent(previous => ({ ...previous, [workspaceId]: expertId }));
      setOpen({ workspaceId, expertId });
    }
  };
}

function Avatar({ expert }: { expert: ExpertFriendSummary }) {
  return <img src={subagentAvatarUrl(expert.avatarId)} alt="" draggable={false} />;
}

function expertStatus(expert: ExpertFriendSummary, t: TFunction): string {
  if (expert.state === 'paused') return t('已暂停');
  if (expert.assignment?.phase === 'blocked') return t('需要处理');
  if (expert.assignment?.phase === 'waiting') return t('等待事件');
  if (expert.assignment?.phase === 'working') return t('进行中');
  return t('待命');
}

export function ExpertFriendsPicker({ view, onSelect }: {
  view: ReturnType<typeof useExpertFriends>;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [requested, setRequested] = useState(false);
  const [focused, setFocused] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const jumpToToolbar = useRef(false);
  const restoringFocus = useRef(false);
  const id = useId();
  const open = requested && view.available;
  const presence = usePresence(open, MOTION.microMs);
  const nativeFocusGroup = typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;
  const focusId = view.experts.find(item => item.id === focused)?.id ??
    view.experts.find(item => item.id === view.selectedId)?.id ?? view.experts[0]?.id;

  function dismiss(restoreFocus = false) {
    setRequested(false);
    jumpToToolbar.current = false;
    if (restoreFocus && root.current?.contains(document.activeElement)) {
      restoringFocus.current = true;
      trigger.current?.focus({ preventScroll: true });
      restoringFocus.current = false;
    }
  }
  useOverlayDismiss(open, () => dismiss(true));
  useDomEvent(open ? document : null, 'pointerdown', (event: PointerEvent) => {
    if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss();
  });
  useLayoutEffect(() => {
    if (!view.available) dismiss();
  }, [view.available]);
  useLayoutEffect(() => {
    if (!open) return;
    const close = () => dismiss(true);
    view.pickerDismiss.current = close;
    return () => { if (view.pickerDismiss.current === close) view.pickerDismiss.current = null; };
  }, [open, view.pickerDismiss]);
  useLayoutEffect(() => {
    if (!open || !toolbar.current || !jumpToToolbar.current) return;
    jumpToToolbar.current = false;
    (toolbar.current.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
      toolbar.current.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
  }, [open, presence.mounted]);

  function moveFocus(event: KeyboardEvent) {
    if (nativeFocusGroup) return;
    const buttons = Array.from(toolbar.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const current = buttons.findIndex(button => button === event.target);
    if (current === -1) return;
    const rtl = toolbar.current && getComputedStyle(toolbar.current).direction === 'rtl';
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      case 'ArrowRight': next = current + (rtl ? -1 : 1); break;
      case 'ArrowLeft': next = current + (rtl ? 1 : -1); break;
      default: return;
    }
    event.preventDefault();
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  if (!view.available && !presence.mounted) return null;
  return <div ref={root} className="expert-friends-picker"
    onPointerLeave={event => {
      if (event.pointerType !== 'touch' && !root.current?.querySelector('button:focus-visible')) dismiss();
    }}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) dismiss();
    }}>
    <button ref={trigger} type="button" className="agent-chat-clear-btn agent-panel-icon-btn expert-friends-trigger"
      aria-label={t('专家朋友')} title={open ? undefined : t('专家朋友')}
      aria-expanded={open} aria-controls={presence.mounted ? id : undefined}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setRequested(true); }}
      onFocus={event => {
        if (!restoringFocus.current && event.currentTarget.matches(':focus-visible')) setRequested(true);
      }}
      onKeyDown={event => {
        if (!['ArrowDown', 'Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        jumpToToolbar.current = true;
        if (open && toolbar.current) {
          jumpToToolbar.current = false;
          (toolbar.current.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
            toolbar.current.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
        } else setRequested(true);
      }}
      onClick={() => setRequested(true)}>
      {view.experts.length ? <span className="expert-friends-stack" aria-hidden="true">
        {view.experts.map(expert => <span key={expert.id}><Avatar expert={expert} /></span>)}
      </span> : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m1 3a5 5 0 0 1 4 5v1" />
      </svg>}
    </button>
    {presence.mounted ? <div id={id} className="expert-friends-popover filter-popover-surface mp-pop"
      {...presence.spread} {...(!open ? { inert: '' } : {})} aria-hidden={!open || undefined}>
      {view.experts.length ? <div ref={toolbar} className="expert-friends-toolbar" role="toolbar"
        aria-label={t('切换专家朋友')} {...{ focusgroup: 'toolbar wrap' }} onKeyDown={moveFocus}>
        {view.experts.map(expert => {
          const label = `${expert.name} · ${expert.specialty} · ${expertStatus(expert, t)}`;
          return <button key={expert.id} type="button" aria-label={label} title={label}
            aria-pressed={view.selectedId === expert.id} tabIndex={nativeFocusGroup ? undefined : focusId === expert.id ? 0 : -1}
            onFocus={() => setFocused(expert.id)} onClick={() => onSelect(expert.id)}>
            <Avatar expert={expert} />
          </button>;
        })}
      </div> : view.rosterError ? <button type="button" className="btn" onClick={view.refresh}>{t('重新读取')}</button> :
        <span className="expert-friends-empty">{view.loading ? t('加载中…') : t('暂无专家朋友，可在调度对话中创建。')}</span>}
    </div> : null}
  </div>;
}

function ExpertConversation({ expert, live }: { expert: ExpertFriendSummary; live: boolean }) {
  const { t } = useTranslation();
  const surface = useAgentSessionSurface({ sessionId: expert.id, visible: live, runtimeId: expert.runtimeId, variant: 'extension' });
  const empty = useSyncExternalStore(surface.subscribe, () => {
    const snapshot = surface.getSnapshot();
    return !snapshot.historyLoading && !snapshot.historyError && snapshot.messages.length === 0;
  });
  const paused = expert.state === 'paused';
  return <ChatSurfaceView surface={surface} cwd={expert.cwd} workspaceId={expert.workspaceId} live={live}
    interactionActive={live} disabled={!live || paused} remindersEnabled={false} findEnabled={live}
    header={paused || empty ? <div className="empty-hint memory-curator-welcome">
      <p className="hint-muted">{paused ? t('这位专家朋友已暂停，请通过调度恢复后再发消息。') : t('会话还没有消息，直接发消息即可')}</p>
    </div> : undefined} />;
}

export function ExpertFriendSheet({ view }: { view: ReturnType<typeof useExpertFriends> }) {
  const { t } = useTranslation();
  const { presence, value: expert } = view.sheet;
  const details = useAsyncQuery(view.open && expert ? [expert.workspaceId, expert.id, view.revision] : null,
    () => window.api.expertFriends.detail(expert!.workspaceId, expert!.id));
  const displayed = details.data?.expert.id === expert?.id && details.data?.expert.workspaceId === expert?.workspaceId
    ? details.data : undefined;
  useOverlayDismiss(view.open, () => (view.pickerDismiss.current ?? view.close)());
  if (!presence.mounted || !expert) return null;
  const { assignment } = expert;
  return <div className="agent-memory-sheet-host" data-expert-friend-sheet={expert.id}>
    <div className="agent-memory-sheet-backdrop mp-scrim" {...presence.spread} aria-hidden="true" onClick={view.close} />
    <section className="agent-memory-sheet expert-friend-sheet mp-panel" role="dialog" aria-label={expert.name}
      {...(!view.open ? { inert: '' } : {})} aria-hidden={!view.open || undefined} {...presence.spread}>
      <header className="expert-friend-header">
        <Avatar expert={expert} />
        <div><h2>{expert.name}</h2><p>{expert.specialty}</p></div>
        <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" aria-label={t('关闭专家详情')}
          onClick={view.close}><IconChevronDown size={18} /></button>
      </header>
      <div className="expert-friend-summary">
        {expert.functions.length > 0 && <p>{expert.functions.join(' · ')}</p>}
        <strong>{expertStatus(expert, t)}</strong>
        {assignment && <p>{assignment.goal}</p>}
        {assignment?.report?.text && <p>{assignment.report.text}</p>}
        {displayed && (displayed.workers.length > 0 || displayed.automations.length > 0) ? <AnimatedDetails
          summary={t('关联会话与定时任务')}>
          <ul>
            {displayed.workers.map(worker => <li key={worker.id}>
              <button className="expert-friend-worker-link" type="button" onClick={() => {
                view.close();
                void jumpToSession({ sessionId: worker.id });
              }}>{worker.name}</button>{worker.archived ? ` · ${t('已归档')}` : ''}
            </li>)}
            {displayed.automations.map(task => <li key={task.id}>
              {task.name} · {t(task.enabled ? '已启用' : '已停用')}
              {task.runs.map(run => <p key={run.id}>
                {new Date(run.startedAt).toLocaleString()} · {t(run.status === 'ok' ? '已启动' : run.status === 'error' ? '失败' : run.status === 'running' ? '进行中' : '已跳过')}
              </p>)}
            </li>)}
          </ul>
        </AnimatedDetails> : null}
        {details.error && !displayed ? <button className="btn" type="button" onClick={view.refresh}>{t('重新读取')}</button> : null}
      </div>
      <ExpertConversation key={expert.id} expert={expert} live={view.open} />
    </section>
  </div>;
}
