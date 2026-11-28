import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { FilesPanelHandle } from '../panels/FilesPanel';
import type { useUiStore } from '../store';

/** Acknowledge file routes and own their bounded wait for the matching file surface. */
export function useRightWorkspaceFileRequest(request: ReturnType<typeof useUiStore>['openWorkspaceFile'], clear: () => void,
  files: RefObject<FilesPanelHandle | null>, scope: RefObject<string>, workspaceId: string, flashTip: (message: string) => void, gitEverActive: boolean): void {
  const { t } = useTranslation();
  const jobs = useRef(new Set<{ live: boolean; timer?: ReturnType<typeof setTimeout> }>());
  useEffect(() => () => {
    for (const job of jobs.current) { job.live = false; clearTimeout(job.timer); }
    jobs.current.clear();
  }, []);
  useEffect(() => {
    if (!request) return;
    const owner = scope.current;
    const job: { live: boolean; timer?: ReturnType<typeof setTimeout> } = { live: true };
    jobs.current.add(job);
    let attempts = 0;
    clear();
    if (request.ownerWorkspaceId && request.ownerWorkspaceId !== workspaceId) { jobs.current.delete(job); return; }
    const finish = () => { job.live = false; jobs.current.delete(job); };
    const poll = (): void => {
      if (!job.live || scope.current !== owner) { finish(); return; }
      if (files.current) {
        void files.current.openPath(request.fileRef ?? request.path, request.line, request.source ?? 'keep', request.replacePreview, request.scope, request.ownerSessionId)
          .catch(error => { if (job.live && scope.current === owner) flashTip(String(error)); }).finally(finish);
      } else if (attempts++ < 40) job.timer = setTimeout(poll, 50);
      else { flashTip(String(new Error(t('文件面板尚未就绪')))); finish(); }
    };
    poll();
  }, [request, clear, flashTip, gitEverActive, t, files, scope, workspaceId]);
}
