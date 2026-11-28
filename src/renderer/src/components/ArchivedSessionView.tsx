import React, { Suspense } from 'react';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { useScopedState } from '../hooks/useScopedState';
import { useTranslation } from 'react-i18next';
import type { GuiWorkerHistoryPage } from '../../../shared/guiWorker';
import type { SessionMeta } from '../../../shared/types';

const ArchivedGuiTranscript = React.lazy(() => import('./ArchivedGuiTranscript'));

export function ArchivedSessionView({ session, chat, style }: {
  session: SessionMeta; chat: boolean; style?: React.CSSProperties;
}): React.JSX.Element {
  const { t } = useTranslation();
  const scope = JSON.stringify([session.id, chat]);
  const archived = useAsyncQuery([scope], async () => ({
    scope,
    content: chat ? await window.api.agentSession.historyRange(session.id, undefined, 80)
      : await window.api.sessions.archivedTerminalHistory(session.id)
  }));
  const content = archived.data?.scope === scope ? archived.data.content : null;
  const [earlier, setHistory] = useScopedState<GuiWorkerHistoryPage | null>([scope], null);
  const [actionError, setActionError] = useScopedState<string | null>([scope], null);
  const [busy, setBusy] = useScopedState([scope], false);
  const requests = useRequestOwner(scope);
  const history = earlier ?? (typeof content === 'string' ? null : content);
  const terminal = typeof content === 'string' ? content : '';
  const loading = archived.loading;
  const error = actionError ?? (!loading && archived.error ? String(archived.error) : '');

  function run(action: (isCurrent: () => boolean) => Promise<unknown>): void {
    if (busy) return;
    const token = requests.begin();
    const isCurrent = (): boolean => requests.isCurrent(token);
    setBusy(true);
    setActionError('');
    void action(isCurrent).catch(cause => {
      if (isCurrent()) setActionError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (isCurrent()) setBusy(false); });
  }

  return <section className="archived-session-view" style={style}>
    <header className="archived-session-header">
      <span>{t('归档历史 · 只读')}</span>
      <button className="btn small" disabled={busy || session.worktreeCleanupPending}
        onClick={() => run(() => window.api.sessions.continueArchived(session.id))}>{t('继续会话')}</button>
    </header>
    <div className="archived-session-history">
      {session.meta?.archiveWorktreeCleaned && <p>{t('隔离环境已清理。继续会话将在来源目录 {{path}} 中执行。', { path: session.cwd })}</p>}
      {session.worktreeGroups?.groups.some(group => group.cleanup?.some(entry => entry.treeRemoved)) &&
        <p>{t('原隔离环境不完整，请先处理 worktree 保留项。')}</p>}
      {error && <p role="alert">{error}</p>}
      {terminal && <pre>{terminal}</pre>}
      {history && (history.messages.length > 0 || history.hasEarlier) && <Suspense fallback={<p role="status">{t('加载中…')}</p>}>
        <ArchivedGuiTranscript session={session} history={history} onLoadEarlier={() => run(async isCurrent => {
          const previous = await window.api.agentSession.historyRange(session.id, history.before, 80);
          if (previous && isCurrent()) setHistory({ ...previous, messages: [...previous.messages, ...history.messages] });
        })} />
      </Suspense>}
      {loading && <p role="status">{t('加载中…')}</p>}
      {!loading && !history?.messages.length && !history?.hasEarlier && !terminal && !error && <p>{t('没有可显示的归档记录')}</p>}
    </div>
  </section>;
}
