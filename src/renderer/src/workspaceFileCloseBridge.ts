import { useEffect, useLayoutEffect, useRef } from 'react';
import { prepareWorkspaceFileClose, type WorkspaceFileCloseTransaction } from './workspaceFileClose';

export type WorkspaceCloseEvent =
  | { kind: 'pending'; pending: boolean }
  | { kind: 'committed'; workspaceId: string };

/** Bind the native close protocol to a renderer surface and its prepared file transaction. */
export function subscribeWorkspaceFileClose(
  appShell: HTMLElement | null,
  workspaceExists: (id: string) => boolean,
  publish: (event: WorkspaceCloseEvent) => void
): () => void {
  const pending = new Map<string, { workspaceId: string; cancelled: boolean; sent: boolean; transaction?: WorkspaceFileCloseTransaction; hadInert: boolean }>();
  const unlock = (id: string): void => {
    const state = pending.get(id); if (!state) return;
    pending.delete(id);
    if (appShell && !state.hadInert) appShell.removeAttribute('inert');
    if (!pending.size) publish({ kind: 'pending', pending: false });
  };
  const stopPrepare = window.api.on('workspace:close-prepare-request', request => {
    if (!appShell || pending.size) { window.api.workspaces.replyClosePrepare(request.requestId, { ok: false, error: 'Workspace close surface is unavailable or busy' }); return; }
    const state = { workspaceId: request.workspaceId, cancelled: false, sent: false, transaction: undefined as WorkspaceFileCloseTransaction | undefined, hadInert: appShell.hasAttribute('inert') };
    pending.set(request.requestId, state); appShell.setAttribute('inert', '');
    publish({ kind: 'pending', pending: true });
    void prepareWorkspaceFileClose(request.workspaceId).then(transaction => {
      state.transaction = transaction;
      if (state.cancelled) { try { transaction.rollback(); } finally { unlock(request.requestId); } return; }
      state.sent = true;
      window.api.workspaces.replyClosePrepare(request.requestId, { ok: true });
    }).catch(error => {
      if (!state.cancelled) window.api.workspaces.replyClosePrepare(request.requestId, { ok: false, error: String(error) });
      else console.error('[workspace close] cancelled preparation failed', error);
      unlock(request.requestId);
    });
  });
  const stopClosed = window.api.on('workspace:close-prepare-closed', ({ requestId }) => {
    const state = pending.get(requestId);
    if (state && !state.sent) { state.cancelled = true; unlock(requestId); }
  });
  const stopFinish = window.api.on('workspace:close-finish-request', request => { void (async () => {
    const state = pending.get(request.preparationId);
    let finalized = false;
    try {
      if (!state?.transaction || !state.sent || state.workspaceId !== request.workspaceId) throw new Error('Workspace close preparation is unavailable');
      if (request.committed) {
        await new Promise<void>((resolve, reject) => {
          const deadline = Date.now() + 5000;
          const check = (): void => {
            if (pending.get(request.preparationId) !== state || state.cancelled) { reject(new Error('Workspace close preparation was cancelled')); return; }
            if (!workspaceExists(request.workspaceId)) { resolve(); return; }
            if (Date.now() >= deadline) { reject(new Error('Closed workspace state was not observed')); return; }
            setTimeout(check, 25);
          };
          check();
        });
        finalized = true;
        state.transaction.commit();
        publish({ kind: 'committed', workspaceId: request.workspaceId });
      } else { finalized = true; state.transaction.rollback(); }
      window.api.workspaces.replyCloseFinish(request.requestId, { ok: true });
    } catch (error) {
      let message = String(error);
      if (!finalized && state?.transaction && !state.cancelled) {
        try { state.transaction.rollback(); } catch (rollbackError) { message += `; rollback failed: ${String(rollbackError)}`; }
      }
      window.api.workspaces.replyCloseFinish(request.requestId, { ok: false, error: message });
    }
    finally { unlock(request.preparationId); }
  })(); });
  const stopAbort = window.api.on('workspace:close-abort', ({ preparationId }) => {
    const state = pending.get(preparationId);
    if (!state) return;
    state.cancelled = true;
    if (!state.transaction) { unlock(preparationId); return; }
    try { state.transaction.rollback(); } catch (error) { console.error('[workspace close] rollback failed', error); }
    finally { unlock(preparationId); }
  });
  return () => {
    stopPrepare(); stopClosed(); stopFinish(); stopAbort();
    for (const [id, state] of pending) {
      state.cancelled = true;
      try { state.transaction?.rollback(); } catch (error) { console.error('[workspace close] rollback failed', error); }
      unlock(id);
    }
  };
}

export function useWorkspaceFileCloseBridge(
  shell: HTMLElement | null,
  workspaceExists: (id: string) => boolean,
  onEvent: (event: WorkspaceCloseEvent) => void
): void {
  const committed = useRef({ workspaceExists, onEvent });
  useLayoutEffect(() => { committed.current = { workspaceExists, onEvent }; }, [workspaceExists, onEvent]);
  useEffect(() => subscribeWorkspaceFileClose(shell,
    id => committed.current.workspaceExists(id),
    event => committed.current.onEvent(event)), [shell]);
}
