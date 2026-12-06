import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { FilesPanelHandle } from '../panels/FilesPanel';
import type { useUiStore } from '../store';

type FileRequest = NonNullable<ReturnType<typeof useUiStore>['openWorkspaceFile']>;
type PendingRequest = { request: FileRequest; owner: string; timer?: ReturnType<typeof setTimeout> };
const PANEL_MOUNT_TIMEOUT_MS = 12_000;

/** Keep a consumed route until its FilePanel commits a handle or the owner changes. */
export function useRightWorkspaceFileRequest(request: FileRequest | null, clear: () => void,
  files: MutableRefObject<FilesPanelHandle | null>, scope: MutableRefObject<string>, workspaceId: string, flashTip: (message: string) => void) {
  const scopeKey = scope.current;
  const pending = useRef(new Map<number, PendingRequest>());
  const consumed = useRef<number>();
  const mounted = useRef(true);
  const [expired, setExpired] = useState<PendingRequest[]>([]);
  const current = useRef({ scope, flashTip });
  current.current = { scope, flashTip };

  const openPending = useCallback(() => {
    const panel = files.current;
    if (!mounted.current || !panel) return;
    for (const [nonce, job] of pending.current) {
      clearTimeout(job.timer);
      pending.current.delete(nonce);
      if (current.current.scope.current !== job.owner) continue;
      const { request: target } = job;
      void panel.openPath(target.fileRef ?? target.path, target.line, target.source ?? 'keep', target.replacePreview, target.scope, target.ownerSessionId)
        .catch(error => { if (mounted.current && current.current.scope.current === job.owner) current.current.flashTip(String(error)); });
    }
  }, [files]);

  const attachFiles = useCallback((panel: FilesPanelHandle | null) => {
    files.current = panel;
    if (panel) queueMicrotask(openPending);
  }, [files, openPending]);

  const enqueue = useCallback((job: PendingRequest) => {
    const nonce = job.request.nonce;
    if (pending.current.has(nonce)) return;
    pending.current.set(nonce, job);
    job.timer = setTimeout(() => {
      if (pending.current.get(nonce) !== job) return;
      pending.current.delete(nonce);
      if (current.current.scope.current === job.owner) setExpired(previous => [...previous, job]);
    }, PANEL_MOUNT_TIMEOUT_MS);
    openPending();
  }, [openPending]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const [nonce, job] of pending.current) {
        clearTimeout(job.timer);
        if (nonce === consumed.current) consumed.current = undefined;
      }
      pending.current.clear();
    };
  }, []);
  useEffect(() => {
    for (const [nonce, job] of pending.current) {
      if (job.owner === scopeKey) continue;
      clearTimeout(job.timer);
      pending.current.delete(nonce);
    }
    setExpired(previous => previous.every(job => job.owner === scopeKey) ? previous : previous.filter(job => job.owner === scopeKey));
    if (!request || consumed.current === request.nonce) return;
    consumed.current = request.nonce;
    clear();
    if (request.ownerWorkspaceId && request.ownerWorkspaceId !== workspaceId) return;
    enqueue({ request, owner: scopeKey });
  }, [request, clear, enqueue, scopeKey, workspaceId]);

  const retry = () => {
    setExpired([]);
    for (const job of expired) if (job.owner === scope.current) enqueue(job);
  };
  return { attachFiles, timedOut: expired.some(job => job.owner === scopeKey), retry };
}
