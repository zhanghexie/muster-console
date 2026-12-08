import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { AgentRuntimeEntry, SessionMeta, ShellProfile, WorkspaceInfo } from '../../../shared/types';
import type { SplitPaneRef } from '../../../shared/centerSplit';
import { AppLogo } from './AppLogo';
import { IconSearch, IconTerminal } from './icons';
import { NewTaskDialog } from './NewTaskDialog';
import { createTaskSession, delegateTaskSession } from '../taskCreation';
import { usePresence } from './motion';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { useScopedState } from '../hooks/useScopedState';

/** Mounted only for an empty pane, keyed by workspace: late creation cannot fill another pane/workspace. */
export function SplitContentPicker({ choices, sessions, workspace, runtimes, labelFor, onSelect, testIdPrefix, onOpenWorkerSettings,
  searchFocusRequest, onSearchFocused }: {
  choices: SplitPaneRef[];
  sessions: SessionMeta[];
  workspace?: WorkspaceInfo;
  runtimes: AgentRuntimeEntry[];
  labelFor: (ref: SplitPaneRef) => string;
  onSelect: (ref: SplitPaneRef) => void;
  testIdPrefix: string;
  onOpenWorkerSettings?: () => void;
  searchFocusRequest?: number;
  onSearchFocused?: (request: number) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = searchRef.current;
    if (searchFocusRequest == null || !input || input.closest('[inert], [aria-hidden="true"]')) return;
    input.focus({ preventScroll: true });
    if (document.activeElement === input) onSearchFocused?.(searchFocusRequest);
  }, [searchFocusRequest, onSearchFocused]);
  const [taskOpen, setTaskOpen] = useScopedState([workspace?.id], false);
  const [shellOpen, setShellOpen] = useScopedState([workspace?.id], false);
  const shellPresence = usePresence(shellOpen);
  const shellTrigger = useRef<HTMLButtonElement>(null);
  const profilesQuery = useAsyncQuery<ShellProfile[]>([], () => window.api.shell.listProfiles());
  const profiles = profilesQuery.data ?? [];
  const [busy, setBusy] = useScopedState([workspace?.id], false);
  const [error, setError] = useScopedState([workspace?.id], '');
  const [createdId, setCreatedId] = useScopedState<string | null>([workspace?.id], null);
  const closeShell = (): void => {
    if (busy) return;
    setShellOpen(false);
    shellTrigger.current?.focus();
  };
  useOverlayDismiss(shellOpen, closeShell);
  const requestOwner = useRequestOwner(workspace?.id);
  const bindShellPanel = useCallback((node: HTMLDivElement | null) => {
    if (node && shellOpen) node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [shellOpen]);
  const readyId = createdId && sessions.some(session => session.id === createdId && session.workspaceId === workspace?.id)
    ? createdId : null;
  const claimedId = useRef<string | null>(null);
  const bindPicker = useCallback((node: HTMLDivElement | null) => {
    if (!node || !readyId || claimedId.current === readyId) return;
    claimedId.current = readyId;
    setCreatedId(null);
    onSelect({ kind: 'session', sessionId: readyId });
  }, [readyId, onSelect]);
  const created = (session: SessionMeta | undefined, request: number): void => {
    if (requestOwner.isCurrent(request) && session?.id) {
      claimedId.current = null;
      setCreatedId(session.id);
    }
  };
  const visibleError = error || (profilesQuery.error ? String(profilesQuery.error) : '');
  const filtered = choices.filter(ref => labelFor(ref).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <div ref={bindPicker} className="center-split-pane-empty">
    <div className="center-snap-picker">
      <p className="hint-muted">{t('选择内容')}</p>
      <label className="center-snap-search"><IconSearch size={16} />
        <input ref={searchRef} type="search" aria-label={t('搜索会话、终端或工具')} placeholder={t('搜索会话、终端或工具')}
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <div className="center-snap-create">
        <button type="button" className="ui-btn ghost" disabled={!workspace || busy} onClick={() => setTaskOpen(true)}>{t('新建会话')}</button>
        <button ref={shellTrigger} type="button" className="ui-btn ghost" disabled={!workspace || busy || !profiles.length}
          aria-haspopup="dialog" aria-expanded={shellOpen} onClick={() => { setError(''); setShellOpen(true); }}>{t('新建终端')}</button>
      </div>
      {visibleError && !shellOpen && <p role="alert" className="hint-muted">{visibleError}</p>}
      <div className="center-snap-assist" aria-label={t('选择内容')}>
        {filtered.map(choice => {
          const id = choice.kind === 'session' ? choice.sessionId : choice.kind === 'utility' ? choice.sel : 'empty';
          const shell = choice.kind === 'session' && sessions.find(session => session.id === choice.sessionId)?.launchKind === 'shell';
          return <button type="button" className="center-snap-assist-choice" key={`${choice.kind}:${id}`}
            data-testid={`${testIdPrefix}-${id}`} onClick={() => onSelect(choice)}>
            {shell ? <IconTerminal size={18} /> : <AppLogo size={18} />}<span>{labelFor(choice)}</span>
          </button>;
        })}
        {!filtered.length && <p className="hint-muted">{query.trim() ? t('没有匹配的内容') : t('暂无可选内容')}</p>}
      </div>
    </div>
    {shellPresence.mounted && createPortal(
      <div className="new-task-overlay mp-scrim" {...shellPresence.spread}
        ref={element => { if (element) { if (shellOpen) element.removeAttribute('inert'); else element.setAttribute('inert', ''); } }} aria-hidden={!shellOpen || undefined}
        onMouseDown={event => { if (event.target === event.currentTarget) closeShell(); }}>
        <div ref={bindShellPanel} className="new-task-dialog split-shell-dialog mp-panel" {...shellPresence.spread}
          role="dialog" aria-modal="true" aria-label={t('选择 Shell')}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeShell(); }
            if (event.key === 'Tab') {
              const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
              const first = buttons[0], last = buttons[buttons.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
          }}>
          <h3>{t('选择 Shell')}</h3>
          <div className="split-shell-list">
            {profiles.map(profile => <button type="button" className="center-snap-assist-choice" key={profile.id} disabled={busy}
              onClick={async () => {
                if (!workspace || busy) return;
                setBusy(true); setError('');
                const request = requestOwner.begin();
                try {
                  created(await window.api.sessions.create({ shellProfileId: profile.id, workspaceId: workspace.id, rootsRevision: workspace.rootsRevision, activate: false }), request);
                  if (requestOwner.isCurrent(request)) { setShellOpen(false); shellTrigger.current?.focus(); }
                } catch (reason) { if (requestOwner.isCurrent(request)) setError(String(reason)); }
                finally { if (requestOwner.isCurrent(request)) setBusy(false); }
              }}><IconTerminal size={18} /><span>{profile.label}</span></button>)}
          </div>
          {error && <p role="alert">{error}</p>}
          <button type="button" className="ui-btn ghost" disabled={busy} onClick={closeShell}>{busy ? t('创建中…') : t('取消')}</button>
        </div>
      </div>, document.body)}
    <NewTaskDialog open={taskOpen} runtimes={runtimes} workspace={workspace} onClose={() => setTaskOpen(false)}
      onOpenWorkerSettings={onOpenWorkerSettings ? () => { setTaskOpen(false); onOpenWorkerSettings(); } : undefined}
      onBlankSession={async (runtime, name, advanced, source, isolation) => {
        const request = requestOwner.begin();
        created(await createTaskSession({ runtime, name: name || undefined, ...advanced, ...source, ...isolation, activate: false }), request);
      }}
      onDelegate={async ({ task, attachments, submissionId, runtime, isolate, isolationGroups, name, advanced, source }) => {
        const request = requestOwner.begin();
        const result = await delegateTaskSession({ task, submissionId, ...(attachments?.length ? { attachments } : {}), runtime, isolate, isolationGroups, name: name || undefined, ...advanced, ...source, select: false });
        created(result.session, request);
        return result;
      }} />
  </div>;
}
