import React, { forwardRef, useCallback, useId, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionMeta } from '../../../../shared/types';
import { AppConfirmDialog } from '../AppConfirmDialog';
import { useArchiveFlow } from '../sessionArchiveFlow';
import { useSessionDeleteFlow } from '../sessionDeleteFlow';
import { notifyComposerError } from './composerNotice';
import { matchComposerSessionCommand } from './composerHelpers';

export type ComposerSessionAction = 'archive' | 'rename' | 'pin' | 'unpin' | 'delete';
export interface ComposerSessionActionItem {
  id: ComposerSessionAction;
  label: string;
  description: string;
}
interface Context {
  workspaceId: string | null;
  sessionId?: string;
  /** The complete public session projection, including descendants and archives. */
  sessions: readonly SessionMeta[];
  enabled: boolean;
}
interface Controller { execute: (action: ComposerSessionAction) => boolean }

function eligible(session: SessionMeta, workspaceId: string | null): boolean {
  return !!workspaceId && session.workspaceId === workspaceId && session.type === 'terminal'
    && !session.hidden && !session.retainedWorktreeOnly && !session.worktreeCleanupPending;
}

/** Local actions never receive or replace composer text. The caller removes only the trigger. */
export function useComposerSessionActions(context: Context): {
  items: ComposerSessionActionItem[];
  execute: Controller['execute'];
  executeText: (text: string) => boolean;
  node: React.ReactNode;
} {
  const { t } = useTranslation();
  const host = useRef<Controller>(null);
  const current = context.sessions.find(s => s.id === context.sessionId && eligible(s, context.workspaceId) && !s.archived);
  const items: ComposerSessionActionItem[] = context.enabled && current ? [
    { id: 'archive', label: '/archive', description: t('归档') },
    { id: 'rename', label: '/rename', description: t('重命名') },
    { id: current.pinned ? 'unpin' : 'pin', label: current.pinned ? '/unpin' : '/pin', description: current.pinned ? t('取消置顶') : t('置顶') },
    { id: 'delete', label: '/delete', description: t('删除会话') }
  ] : [];
  const execute = useCallback((action: ComposerSessionAction) => host.current?.execute(action) ?? false, []);
  // A different view gets a different host: stale confirmation/previews cannot survive switching.
  const key = JSON.stringify([context.workspaceId, context.sessionId]);
  const executeText = (text: string): boolean => {
    const item = matchComposerSessionCommand(items, text);
    return item ? execute(item.id) : false;
  };
  return { items, execute, executeText, node: context.enabled
    ? <SessionActionHost key={key} ref={host} {...context} /> : null };
}

const SessionActionHost = forwardRef<Controller, Context>(function SessionActionHost({ workspaceId, sessionId, sessions }, ref) {
  const { t } = useTranslation();
  const archiveRequested = useRef<string | null>(null);
  const archive = useArchiveFlow(sessions, () => { archiveRequested.current = null; });
  const deleteRequested = useRef(false);
  const deletion = useSessionDeleteFlow(error => {
    deleteRequested.current = false;
    notifyComposerError(error instanceof Error ? error.message : String(error));
  });
  if (!deletion.active) deleteRequested.current = false;
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const [mutating, setMutating] = useState(false);
  const mutation = useRef(false);
  const pinRequested = useRef<{ id: string; value: boolean } | null>(null);
  const inputId = useId();
  const formId = useId();
  const current = sessions.find(s => s.id === sessionId && eligible(s, workspaceId) && !s.archived);
  if (pinRequested.current && (!current || current.id !== pinRequested.current.id ||
    !!current.pinned === pinRequested.current.value)) pinRequested.current = null;
  const currentRef = useRef(current);
  currentRef.current = current;
  // Successful archive waits for the authoritative projection; cancel/error releases via onDismiss.
  if (!current) archiveRequested.current = null;
  const openRef = useRef(!!rename);
  openRef.current = !!rename;
  const renameInput = useRef<HTMLInputElement | null>(null);
  const renameId = rename?.id;
  const focusRenameInput = useCallback((node: HTMLInputElement | null): void => {
    renameInput.current = node;
    if (!node || !renameId) return;
    // Let the dialog capture its return-focus target before moving into the field.
    queueMicrotask(() => {
      if (renameInput.current !== node || !node.isConnected || node.closest('[inert]')) return;
      node.focus({ preventScroll: true });
      node.select();
    });
  }, [renameId]);
  const report = (error: unknown) => notifyComposerError(error instanceof Error ? error.message : String(error));
  const runMutation = async (operation: () => Promise<unknown>): Promise<void> => {
    if (mutation.current) return;
    mutation.current = true;
    setMutating(true);
    try { await operation(); setRename(null); }
    catch (error) { report(error); }
    finally { mutation.current = false; setMutating(false); }
  };
  useImperativeHandle(ref, () => ({ execute(action) {
    if (mutation.current || openRef.current || deleteRequested.current || archiveRequested.current) return true;
    const target = currentRef.current;
    if (!target) return false;
    if (action === 'delete') {
      if (!workspaceId) return false;
      deleteRequested.current = true;
      deletion.requestArchiveDelete(target.id, workspaceId);
    } else if (action === 'archive') {
      if (archiveRequested.current === target.id) return true;
      archiveRequested.current = target.id;
      archive.requestArchive(target, true);
    } else if (action === 'rename') {
      openRef.current = true;
      setRename({ id: target.id, name: target.name });
    } else if (action === 'pin' || action === 'unpin') {
      const pinned = action === 'pin';
      if (!!target.pinned === pinned || (pinRequested.current?.id === target.id && pinRequested.current.value === pinned)) return true;
      pinRequested.current = { id: target.id, value: pinned };
      void runMutation(async () => {
        try { await window.api.sessions.setPinned(target.id, pinned); }
        catch (error) { pinRequested.current = null; throw error; }
      });
    } else return false;
    return true;
  } }));

  return <>
    {archive.archiveFlowNode}
    {deletion.deleteFlowNode}
    <AppConfirmDialog open={!!rename} title={t('重命名')} confirmLabel={t('保存')} formId={formId}
      className="session-rename-dialog" busy={mutating} confirmDisabled={!rename?.name.trim()}
      onCancel={() => { if (!mutation.current) { openRef.current = false; setRename(null); } }}
      content={<form id={formId} className="session-rename-form" onSubmit={event => {
        event.preventDefault();
        const target = rename && currentRef.current?.id === rename.id ? currentRef.current : undefined;
        if (!target || !rename?.name.trim()) return;
        const name = rename.name.trim();
        void runMutation(() => window.api.sessions.rename(target.id, name));
      }}>
        <label htmlFor={inputId}>{t('名称')}</label>
        <input ref={focusRenameInput} id={inputId} value={rename?.name ?? ''} disabled={mutating} maxLength={80}
          onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}
          onChange={event => setRename(value => value ? { ...value, name: event.target.value } : null)} />
      </form>} />
  </>;
});
