import React, { useCallback, useMemo, useState } from 'react';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import { parseWorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import type { WorkflowRunView, WorkflowUnavailableDescendant } from '../../../shared/workflow';
import { pendingWorkflowApprovalNodeId } from '../../../shared/workflowApprovalReview';
import { legacyWorkflowGraphErrorCode, workflowGraphErrorMessage } from '../../../shared/workflowRunErrors';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { StatusBadge } from '../components/StatusBadge';
import { WorkflowAskForm } from './WorkflowAskForm';
import { WorkflowApprovalDialog, type WorkflowApprovalReview } from './WorkflowApprovalDialog';
import { WorkflowGraphRun } from './WorkflowGraphRun';
import { WorkflowSessionDialog } from './WorkflowSessionDialog';
import { useInterval } from '../hooks/useInterval';

function RunStatus({ run }: { run: WorkflowRunView }): React.JSX.Element {
  const labels = {
    running: t('运行中'), waiting: t('等待中'), completed: t('已完成'),
    failed: t('失败'), cancelled: t('已取消'), interrupted: t('已中断')
  };
  return <StatusBadge
    className={`workflow-run-status is-${run.status}`}
    attention={run.pendingAsk?.to === 'human'}
    label={run.graphStatus === 'blocked' ? t('已阻塞') : labels[run.status]}
  />;
}

export function WorkflowRunWorkspace({ workspaceId, runId, sessions, renderSession, visible = true, refreshKey = 0 }: {
  workspaceId: string;
  runId: string;
  sessions: readonly SessionMeta[];
  renderSession: (session: SessionMeta) => React.ReactNode;
  visible?: boolean;
  refreshKey?: number;
}): React.JSX.Element {
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState({ workspaceId, runId, selected: runId });
  const [review, setReview] = useState<{ scope: string; snapshot: WorkflowApprovalReview } | null>(null);
  const [sessionView, setSessionView] = useState<{ scope: string; id: string; trigger: HTMLElement | null } | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const reviewScope = `${workspaceId}/${runId}`;
  const answerKey = (askedRunId: string, askId: string) => JSON.stringify([workspaceId, askedRunId, askId]);
  if (review && (!visible || review.scope !== reviewScope)) setReview(null);
  if (sessionView && (!visible || sessionView.scope !== reviewScope)) setSessionView(null);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useIpcEvent('workflow:changed', payload => {
    if (payload?.workspaceId === workspaceId) reload();
  });
  const query = useAsyncQuery([workspaceId, runId, revision, refreshKey], async () => {
    if (typeof window.api.workflow?.runDetails !== 'function') {
      throw new Error(t('工作流接口未就绪，请完全重启应用（勿只靠热更新）'));
    }
    return { workspaceId, runId, details: await window.api.workflow.runDetails(workspaceId, runId) };
  });
  const received = query.data?.workspaceId === workspaceId && query.data.runId === runId ? query.data.details : undefined;
  const { details, runs, corrupt, unavailable } = useMemo(() => {
    const runs: WorkflowRunView[] = [];
    const unavailable: WorkflowUnavailableDescendant[] = [];
    if (!received) return { details: received, runs, corrupt: false, unavailable };
    if (!('run' in received) || !parseWorkflowGraphSnapshot(received.run.graph, received.run.runId)) {
      return { details: null, runs, corrupt: true, unavailable };
    }
    runs.push(received.run);
    unavailable.push(...received.unavailableDescendants ?? []);
    for (const child of received.descendants) {
      if (parseWorkflowGraphSnapshot(child.graph, child.runId)) runs.push(child);
      else unavailable.push({ runId: child.runId, parentRunId: child.parentRunId ?? received.run.runId, reason: 'corrupt' });
    }
    return { details: received, runs, corrupt: false, unavailable };
  }, [received]);
  const selectedId = selection.workspaceId === workspaceId && selection.runId === runId ? selection.selected : runId;
  const selected = runs.find(run => run.runId === selectedId) ?? details?.run;
  useInterval(visible && runs.some(run => run.graph?.status === 'running') ? 5000 : null, reload);
  const questions = runs.filter(item => item.pendingAsk?.to === 'human' && !answered.has(answerKey(item.runId, item.pendingAsk.askId)));
  const knownSessions = useMemo(() => new Map(sessions.filter(session => session.workspaceId === workspaceId)
    .map(session => [session.id, session])), [sessions, workspaceId]);
  const currentSession = visible && sessionView?.scope === reviewScope ? knownSessions.get(sessionView.id) ?? null : null;
  const openSession = (id: string): void => {
    if (!visible || !knownSessions.has(id)) return;
    setSessionView({ scope: reviewScope, id, trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  };
  const approvals = new Map(questions.map(item => [item.runId, pendingWorkflowApprovalNodeId(item)]));
  const approvalFor = (item: WorkflowRunView | undefined, nodeId: string): WorkflowApprovalReview | null => {
    const graph = item?.graph;
    const node = graph?.definition.nodes.find(candidate => candidate.id === nodeId && candidate.type === 'approval');
    const instance = graph?.nodes[nodeId];
    if (!item || !graph || !node || !instance) return null;
    const ask = approvals.get(item.runId) === nodeId ? item.pendingAsk : undefined;
    if (ask || (instance.attempts.length && ['succeeded', 'failed', 'cancelled'].includes(instance.status))) {
      return { graph, node, instance, ask };
    }
    return null;
  };
  const openApproval = (item: WorkflowRunView, nodeId: string): boolean => {
    const approval = approvalFor(item, nodeId);
    if (!approval) return false;
    setReview({ scope: reviewScope, snapshot: approval });
    return true;
  };
  const activeReview = (): WorkflowApprovalReview | null => {
    if (!visible || review?.scope !== reviewScope) return null;
    const snapshot = review.snapshot;
    const current = approvalFor(runs.find(item => item.runId === snapshot.graph.runId), snapshot.node.id);
    const sameAttempt = current && current.instance.attempts.at(-1)?.id === snapshot.instance.attempts.at(-1)?.id;
    if (sameAttempt && current.ask?.askId === snapshot.ask?.askId) return current;
    if (sameAttempt && !current.ask) {
      const code = current.instance.errorCode ?? legacyWorkflowGraphErrorCode(current.instance.error);
      return { ...current, question: snapshot.ask?.question, resolution: code === 'approval_expired' ? 'expired' : 'settled' };
    }
    return { ...snapshot, question: snapshot.ask?.question, ask: undefined, resolution: 'expired' };
  };

  return (
    <section className="workflow-run-workspace" data-testid="workflow-run-workspace" aria-label={t('工作流运行')}>
      <div className="workflow-run-content">
        {query.error != null && !query.loading && <p className="workflow-run-error" role="alert">{String(query.error instanceof Error ? query.error.message : query.error)}</p>}
        {details === undefined && query.loading && <p role="status">{t('加载中…')}</p>}
        {details === null && !query.loading && (corrupt
          ? <p className="workflow-run-error" role="alert">{t('运行记录已损坏，无法读取。')}</p>
          : <p className="workflow-run-muted">{t('运行记录不存在')}</p>)}
        {details && selected && <>
          {questions.length > 0 && <section className="workflow-run-questions" aria-label={t('待你答复')}>
            {questions.map(item => {
              const nodeId = approvals.get(item.runId);
              const approvalNode = nodeId ? item.graph?.definition.nodes.find(node => node.id === nodeId) : undefined;
              return <div key={`${item.runId}-${item.pendingAsk?.askId}`}>
                {approvalNode ? <div className="workflow-review-request">
                  <div>
                    <StatusBadge className="workflow-run-status is-waiting" label={t('待你答复')} />
                    <strong>{item.runId === runId ? approvalNode.name : `${item.name} · ${approvalNode.name}`}</strong>
                    <p>{item.pendingAsk?.question}</p>
                  </div>
                  <button type="button" className="btn" aria-haspopup="dialog" onClick={() => openApproval(item, approvalNode.id)}>
                    {t('查看评审材料')}
                  </button>
                </div> : <>
                  <h3>{t('待你答复')}{item.runId === runId ? '' : ` · ${item.name}`}</h3>
                  <WorkflowAskForm workspaceId={workspaceId} run={item} onChanged={reload} />
                </>}
              </div>;
            })}
          </section>}
          {runs.length > 1 && <nav aria-label={t('关联运行')} className="workflow-run-selector">
            {runs.map(run => (
              <button type="button" className="bg-btn" key={run.runId} aria-pressed={selected.runId === run.runId}
                onClick={() => setSelection({ workspaceId, runId, selected: run.runId })}>
                <span title={run.graph?.definition.name ?? run.name}>{run.graph?.definition.name ?? run.name}</span><RunStatus run={run} />
              </button>
            ))}
          </nav>}
          {unavailable.length > 0 && <ul className="workflow-unavailable-runs" aria-live="polite">
            {unavailable.map(item => <li key={item.runId}>{item.reason === 'corrupt'
              ? t('子运行 {{runId}} 的记录已损坏。', { runId: item.runId })
              : t('子运行 {{runId}} 的记录不存在。', { runId: item.runId })}</li>)}
          </ul>}
          <section className="workflow-run-record" data-run-kind="graph" aria-label={selected.name}>
            {selected.pendingAsk?.to === 'scheduler' && <p>{t('等调度判断')} · {selected.pendingAsk.question}</p>}
            {selected.error && <p className="workflow-run-error" role="alert">{workflowGraphErrorMessage(selected.error)}</p>}
            {selected.graph && <WorkflowGraphRun key={`${workspaceId}/${selected.runId}`} workspaceId={workspaceId} graph={selected.graph}
              sessions={knownSessions} run={selected} report={selected.report} onOpenSession={openSession} onChanged={reload} visible={visible}
              onOpenApproval={nodeId => openApproval(selected, nodeId)} />}

          </section>
        </>}
      </div>
      <WorkflowApprovalDialog key={reviewScope} review={activeReview()} suspended={!!currentSession} workspaceId={workspaceId} sessions={knownSessions} onChanged={reload}
        onClose={() => setReview(current => current === review ? null : current)}
        onAnswered={(askId, answeredRunId) => {
          setAnswered(previous => new Set(previous).add(answerKey(answeredRunId, askId)));
          setReview(current => current === review ? null : current);
          reload();
        }}
        onOpenSession={openSession} />
      <WorkflowSessionDialog session={currentSession} trigger={sessionView?.trigger ?? null} renderSession={renderSession}
        onClose={() => setSessionView(null)} />
    </section>
  );
}
