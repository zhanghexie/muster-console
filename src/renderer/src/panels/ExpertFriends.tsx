import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { MAX_EXPERT_FRIENDS, type ExpertFriendSummary } from '../../../shared/expertFriends';
import { SUBAGENT_CHARACTERS } from '../../../shared/subagentCharacters';
import { ChatSurfaceView } from '../chatSurface/ChatSurfaceView';
import { useAgentSessionSurface } from '../chatSurface/agentSessionSurface';
import { IconChevronDown, IconPencil, IconPlus } from '../components/icons';
import { MOTION, usePresence, usePresenceValue } from '../components/motion';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useDomEvent } from '../hooks/useDomEvent';
import { useExternalEvent } from '../hooks/useExternalEvent';
import { useScopedState } from '../hooks/useScopedState';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { subagentAvatarUrl } from '../subagentAvatars';
import { ExpertFriendEditor, type ExpertFriendEditorTarget } from './ExpertFriendEditor';

const noExperts: ExpertFriendSummary[] = [];
const subscribeSessions = (listener: (event: void) => void) => window.api.on('sessions:changed', () => listener());

export function useExpertFriends(workspaceId: string | null, active: boolean) {
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<{ workspaceId: string; expertId: string } | null>(null);
  const [recent, setRecent] = useState<Record<string, string>>({});
  const pickerDismiss = useRef<(() => void) | null>(null);
  const ready = active && Boolean(workspaceId) && typeof window.api.expertFriends?.list === 'function';
  const [editor, setEditor] = useScopedState<ExpertFriendEditorTarget | null>([workspaceId, ready], null);
  useExternalEvent<void>(ready ? subscribeSessions : null, () => setRevision(value => value + 1));
  const rosterQuery = useAsyncQuery(ready ? [workspaceId, revision] : null, async () => ({
    workspaceId, experts: await window.api.expertFriends.list(workspaceId!)
  }));
  const experts = rosterQuery.data?.workspaceId === workspaceId ? rosterQuery.data?.experts ?? noExperts : noExperts;
  const expert = ready && open?.workspaceId === workspaceId ? experts.find(item => item.id === open.expertId) : undefined;
  const sheet = usePresenceValue(expert);
  const atLimit = experts.length >= MAX_EXPERT_FRIENDS;
  const rosterReady = !!rosterQuery.data && rosterQuery.data.workspaceId === workspaceId;
  function showExpert(expertId: string) {
    if (!workspaceId) return;
    setRecent(previous => ({ ...previous, [workspaceId]: expertId }));
    setOpen({ workspaceId, expertId });
  }
  return {
    available: ready,
    experts,
    rosterError: rosterQuery.error,
    loading: !rosterReady && rosterQuery.loading,
    atLimit,
    canCreate: rosterReady && !atLimit,
    selectedId: workspaceId ? expert?.id ?? recent[workspaceId] : undefined,
    open: !!expert,
    sheet,
    editor,
    pickerDismiss,
    refresh: () => setRevision(value => value + 1),
    close: () => setOpen(null),
    select(expertId: string) {
      if (experts.some(item => item.id === expertId)) showExpert(expertId);
    },
    create() {
      if (!workspaceId || !rosterReady || atLimit) return;
      const available = SUBAGENT_CHARACTERS.filter(character => !experts.some(item => item.avatarId === character.id));
      setEditor({ workspaceId, avatarId: available[Math.floor(Math.random() * available.length)].id });
    },
    edit() {
      if (expert) setEditor({ workspaceId: expert.workspaceId, avatarId: expert.avatarId, expert });
    },
    closeEditor: () => setEditor(null),
    saveEditor(saved: ExpertFriendSummary) {
      if (saved.workspaceId !== workspaceId) return;
      showExpert(saved.id);
      setEditor(null);
      setRevision(value => value + 1);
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

export function ExpertFriendsPicker({ view, onOpen }: {
  view: ReturnType<typeof useExpertFriends>;
  onOpen?: () => void;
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
  const focusId = focused === 'create' ? focused : view.experts.find(item => item.id === focused)?.id ??
    view.experts.find(item => item.id === view.selectedId)?.id ?? view.experts[0]?.id ?? 'create';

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
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      case 'ArrowDown': next = current + 1; break;
      case 'ArrowUp': next = current - 1; break;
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
      {view.loading ? <span className="expert-friends-empty" role="status">{t('加载中…')}</span> : null}
      {view.rosterError ? <button type="button" className="btn" onClick={view.refresh}>{t('重新读取')}</button> : null}
      <div ref={toolbar} className="expert-friends-toolbar" role="toolbar" aria-orientation="vertical"
        aria-label={t('切换专家朋友')} {...{ focusgroup: 'toolbar wrap block' }} onKeyDown={moveFocus}>
        {view.experts.map(expert => {
          const label = `${expert.name} · ${expert.specialty} · ${expertStatus(expert, t)}`;
          return <button key={expert.id} type="button" aria-label={label}
            aria-pressed={view.selectedId === expert.id} tabIndex={nativeFocusGroup ? undefined : focusId === expert.id ? 0 : -1}
            onFocus={() => setFocused(expert.id)} onClick={() => { onOpen?.(); view.select(expert.id); }}>
            <Avatar expert={expert} />
            <span>{expert.name}</span>
          </button>;
        })}
        <button type="button" className="expert-friends-create" aria-disabled={!view.canCreate || undefined}
          title={view.atLimit ? t('每个工作区最多创建 {{count}} 位专家朋友', { count: MAX_EXPERT_FRIENDS }) : undefined}
          tabIndex={nativeFocusGroup ? undefined : focusId === 'create' ? 0 : -1}
          onFocus={() => setFocused('create')} onClick={() => {
            if (!view.canCreate) return;
            dismiss(true);
            onOpen?.();
            view.create();
          }}><IconPlus size={16} /><span>{t('新建专家')}</span></button>
      </div>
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
  useOverlayDismiss(view.open && !view.editor, () => (view.pickerDismiss.current ?? view.close)());
  return <>{presence.mounted && expert ? <div className="agent-memory-sheet-host" data-expert-friend-sheet={expert.id}>
    <div className="agent-memory-sheet-backdrop mp-scrim" {...presence.spread} aria-hidden="true" onClick={view.close} />
    <section className="agent-memory-sheet expert-friend-sheet mp-panel" role="dialog" aria-label={expert.name}
      {...(!view.open ? { inert: '' } : {})} aria-hidden={!view.open || undefined} {...presence.spread}>
      <header className="expert-friend-header">
        <Avatar expert={expert} />
        <div><h2 title={expert.name}>{expert.name}</h2><p title={expert.specialty}>{expert.specialty}</p></div>
        <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" aria-label={t('编辑专家资料')}
          onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            view.edit();
          }}><IconPencil size={16} /></button>
        <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" aria-label={t('关闭专家详情')}
          onClick={view.close}><IconChevronDown size={18} /></button>
      </header>
      <ExpertConversation key={expert.id} expert={expert} live={view.open} />
    </section>
  </div> : null}
    <ExpertFriendEditor target={view.editor} onClose={view.closeEditor} onSaved={view.saveEditor} />
  </>;
}
