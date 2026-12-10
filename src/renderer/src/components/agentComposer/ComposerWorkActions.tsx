import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasHandoverDraft } from '../../../../shared/canvasHandover';
import { pathKey } from '../../../../shared/pathKey';
import type { GitRepoLocation, SessionMeta } from '../../../../shared/types';
import { centerSplitFromSession } from '../../centerSplitStore';
import { openTurnReview } from '../../chatSurface/turnReviewNavigation';
import { useCanvasHandoverDraft } from '../../hooks/useCanvasHandoverDraft';
import { useRequestOwner } from '../../hooks/useRequestOwner';
import { GIT_WORKTREE_VIEW_EVENT } from '../../panels/gitpanel/gitNavigationChannel';
import { openAgentRightContent } from '../../rightPanelState';
import { jumpToSession } from '../../sessionJump';
import { useRuntimesStore, useUiActionsStore, useWorkspaceStore } from '../../store';
import { AppConfirmDialog } from '../AppConfirmDialog';
import { NewTaskDialog } from '../NewTaskDialog';
import { delegateTaskSession } from '../../taskCreation';
import { notifyComposerError } from './composerNotice';

export type ComposerWorkAction = 'diff' | 'diff-turn' | 'split' | 'fork';

function contains(root: string, child: string): boolean {
  return child === root || child.startsWith(`${root}/`);
}

export const ComposerWorkActions = forwardRef<{ execute: (action: ComposerWorkAction, argument?: string) => boolean },
  { session: SessionMeta; workspaceId: string; gui: boolean }>(function ComposerWorkActions({ session, workspaceId, gui }, ref) {
  const { t } = useTranslation();
  const { runtimes } = useRuntimesStore();
  const { workspaces } = useWorkspaceStore();
  const { requestShowWorkspace } = useUiActionsStore();
  const workspace = workspaces.find(item => item.id === workspaceId);
  const scope = JSON.stringify([workspaceId, workspace?.rootsRevision, session.id, session.cwd, session.worktreePath]);
  const diffRequest = useRequestOwner(scope);
  const forkRequest = useRequestOwner(scope);
  const forking = useRef(false);
  const [repositoryChoices, setRepositoryChoices] = useState<{ scope: string; items: GitRepoLocation[] }>();
  const [handover, setHandover] = useState<{ draft: CanvasHandoverDraft; open: boolean }>();
  const [created, setCreated] = useState<{ id: string; fork: boolean }>();
  const report = (error: unknown) => notifyComposerError(error instanceof Error ? error.message : String(error));
  const { draft, cancel: cancelDraft } = useCanvasHandoverDraft(report);

  const showRepo = async (repoPath: string, token: number) => {
    if (!diffRequest.isCurrent(token)) return;
    const { tabId } = await openAgentRightContent(workspaceId, { kind: 'git', repoPath }, true, 'user');
    if (!diffRequest.isCurrent(token)) return;
    window.dispatchEvent(new CustomEvent(GIT_WORKTREE_VIEW_EVENT, { detail: tabId }));
    requestShowWorkspace();
  };

  const diff = async (turn: boolean) => {
    const token = diffRequest.begin();
    setRepositoryChoices(undefined);
    try {
      if (turn) {
        const result = await window.api.turnChanges.list({ kind: 'gui', id: session.id });
        if (!diffRequest.isCurrent(token)) return;
        const latest = result.entries?.find(entry => entry.summary.state === 'ready' && entry.summary.files.length);
        if (!result.ok || !latest) throw new Error(result.error ?? t('本轮改动快照不可用'));
        openTurnReview(latest.target);
        return;
      }
      const directory = session.worktreePath || session.cwd;
      const root = session.sourceRoot?.path || workspace?.path;
      if (!directory) throw new Error(t('当前会话没有可用的 Git 仓库'));
      const result = await window.api.git.listRepoLocations(false, workspaceId, [directory]);
      if (!diffRequest.isCurrent(token)) return;
      const cwd = pathKey(directory);
      const match = result.repos.filter(repo => contains(pathKey(repo.path), cwd))
        .sort((a, b) => pathKey(b.path).length - pathKey(a.path).length)[0];
      if (match && (!session.worktreePath || match.worktree)) {
        await showRepo(match.path, token);
        return;
      }
      const candidates = result.repos.filter(repo => session.worktreePath
        ? !!repo.worktree && contains(cwd, pathKey(repo.path))
        : !repo.worktree && !!root && contains(pathKey(root), pathKey(repo.path)));
      if (candidates.length === 1) await showRepo(candidates[0].path, token);
      else if (candidates.length > 1) setRepositoryChoices({ scope, items: candidates });
      else throw new Error(result.issues[0]?.message || t('当前会话没有可用的 Git 仓库'));
    } catch (error) { if (diffRequest.isCurrent(token)) report(error); }
  };

  const fork = async (name?: string) => {
    if (forking.current || handover?.open) return;
    forking.current = true;
    setCreated(undefined);
    const token = forkRequest.begin();
    try {
      const result = await window.api.sessions.composerFork({ sessionId: session.id, workspaceId, name });
      if (!forkRequest.isCurrent(token)) {
        if (result.ok && 'handover' in result) await window.api.sessions.canvasHandoverCancel(result.handover.id);
        return;
      }
      if (!result.ok) throw new Error(result.error);
      if ('sessionId' in result) setCreated({ id: result.sessionId, fork: true });
      else {
        draft.current = result.handover.id;
        setHandover({ draft: result.handover, open: true });
      }
    } catch (error) { if (forkRequest.isCurrent(token)) report(error); }
    finally { forking.current = false; }
  };

  const split = (targetId?: string) => {
    if (!centerSplitFromSession(workspaceId, session.id, targetId)) report(t('无法添加分屏，请检查当前布局和空余位置'));
  };

  useImperativeHandle(ref, () => ({ execute(action, argument) {
    if (action === 'diff' || action === 'diff-turn' && gui) void diff(action === 'diff-turn');
    else if (action === 'split') split();
    else if (action === 'fork' && gui) void fork(argument);
    else return false;
    return true;
  } }));

  return <>
    {created && <div className="composer-actions-header composer-fork-result">
      <span role="status">{created.fork ? t('分支已创建，沿用当前工作目录') : t('交接会话已创建')}</span>
      <div className="composer-fork-result-actions">
        <button type="button" className="btn small" onClick={() => { void jumpToSession({ sessionId: created.id }).catch(report); }}>{t('打开')}</button>
        <button type="button" className="btn small" onClick={() => split(created.id)}>{t('并排查看')}</button>
        <button type="button" className="btn small" onClick={() => setCreated(undefined)}>{t('关闭')}</button>
      </div>
    </div>}
    <AppConfirmDialog open={repositoryChoices?.scope === scope} containFocus focusCancel
      title={t('选择仓库')} onCancel={() => setRepositoryChoices(undefined)}
      content={<ul className="composer-repository-choices">{repositoryChoices?.items.map(repo => <li key={repo.path}>
        <button type="button" className="btn" onClick={() => {
          setRepositoryChoices(undefined);
          const token = diffRequest.begin();
          void showRepo(repo.path, token).catch(error => { if (diffRequest.isCurrent(token)) report(error); });
        }}>{repo.path}</button>
      </li>)}</ul>} />
    {gui && handover && <NewTaskDialog open={handover.open} workspace={workspace} runtimes={runtimes}
      initialName={handover.draft.name} initialSource={handover.draft.sourceRoot} lockedTask={handover.draft.lockedTask}
      onClose={() => { cancelDraft(); setHandover({ ...handover, open: false }); }}
      onBlankSession={async () => { throw new Error(t('请确认交接任务')); }}
      onDelegate={async ({ advanced, source, supplement, ...input }) => {
        if (!handover.open) throw new Error(t('请确认交接任务'));
        const token = forkRequest.begin();
        const result = await delegateTaskSession({ ...input, ...advanced, ...source, select: false,
          handoverDraftId: handover.draft.id, handoverSupplement: supplement ?? '' });
        if (result.session && forkRequest.isCurrent(token)) setCreated({ id: result.session.id, fork: false });
        return result;
      }} />}
  </>;
});
