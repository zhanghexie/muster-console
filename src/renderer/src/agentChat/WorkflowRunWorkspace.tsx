import React, { useCallback, useState } from 'react';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import { parseWorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import type { WorkflowRunView } from '../../../shared/workflow';
import { pendingWorkflowApprovalNodeId } from '../../../shared/workflowApprovalReview';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { StatusBadge } from '../components/StatusBadge';
import { WorkflowAskForm } from './WorkflowAskForm';
import { WorkflowApprovalDialog, type WorkflowApprovalReview } from './WorkflowApprovalDialog';
import { WorkflowGraphRun } from './WorkflowGraphRun';
import { workflowRunTiming } from './workflowRunTiming';

function RunStatus({ run }: { run: WorkflowRunView }): React.JSX.Element {
  const labels = {
    running: t('运行中'), waiting: t('等待中'), completed: t('已完成'),
    failed: t('失败'), cancelled: t('已取消'), interrupted: t('已中断')
  };
  return <StatusBadge
    className={`workflow-run-status is-${run.status}`}
    attention={run.pendingAsk?.to === 'human'}
    label={labels[run.status]}
  />;
}

export function WorkflowRunWorkspace({ workspaceId, runId, sessions, onOpenSession, visible = true, refreshKey = 0 }: {
  workspaceId: string;
  runId: string;
  sessions: readonly SessionMeta[];
  onOpenSession: (sessionId: string, runName: string) => void;
  visible?: boolean;
  refreshKey?: number;
}): React.JSX.Element {
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState({ workspaceId, runId, selected: runId });
  const [review, setReview] = useState<{ scope: string; runId: string; nodeId: string; askId?: string } | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const reviewScope = `${workspaceId}/${runId}`;
  const answerKey = (askedRunId: string, askId: string) => JSON.stringify([workspaceId, askedRunId, askId]);
  if (review && (!visible || review.scope !== reviewScope)) setReview(null);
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
  const details = received && !parseWorkflowGraphSnapshot(received.run.graph, received.run.runId) ? null : received;
  const runs = details ? [details.run, ...details.descendants].filter(run => parseWorkflowGraphSnapshot(run.graph, run.runId)) : [];
  const selectedId = selection.workspaceId === workspaceId && selection.runId === runId ? selection.selected : runId;
  const selected = runs.find(run => run.runId === selectedId) ?? details?.run;
  const runName = details?.run.graph?.definition.name ?? details?.run.name ?? t('工作流运行');
  const openSession = (sessionId: string): void => onOpenSession(sessionId, runName);
  const questions = runs.filter(item => item.pendingAsk?.to === 'human' && !answered.has(answerKey(item.runId, item.pendingAsk.askId)));
  const knownSessions = new Map(sessions.filter(session => session.workspaceId === workspaceId).map(session => [session.id, session]));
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
    setReview({ scope: reviewScope, runId: item.runId, nodeId, askId: approval.ask?.askId });
    return true;
  };
  const currentReview = visible && review?.scope === reviewScope
    ? approvalFor(runs.find(item => item.runId === review.runId), review.nodeId) : null;
  const activeReview = currentReview?.ask?.askId === review?.askId ? currentReview : null;

  return (
    <section className="workflow-run-workspace" data-testid="workflow-run-workspace" aria-label={t('工作流运行')}>
      <div className="workflow-run-content">
        {query.error != null && !query.loading && <p className="workflow-run-error" role="alert">{String(query.error instanceof Error ? query.error.message : query.error)}</p>}
        {details === undefined && query.loading && <p role="status">{t('加载中…')}</p>}
        {details === null && !query.loading && <p className="workflow-run-muted">{t('运行记录不存在')}</p>}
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
          <section className="workflow-run-record" data-run-kind="graph" aria-label={selected.name}>
            <div className="workflow-run-meta">
              <code title={selected.runId}>{selected.runId}</code>
              {selected.graphVersionId && <code>{t('定义版本')} · {selected.graphVersionId}</code>}
              <span>{workflowRunTiming(selected)}</span>
            </div>
            {selected.pendingAsk?.to === 'scheduler' && <p>{t('等调度判断')} · {selected.pendingAsk.question}</p>}
            {selected.error && <p className="workflow-run-error" role="alert">{selected.error}</p>}
            {selected.graph && <WorkflowGraphRun key={`${workspaceId}/${selected.runId}`} workspaceId={workspaceId} graph={selected.graph}
              sessions={knownSessions} onOpenSession={openSession} onChanged={reload} visible={visible}
              onOpenApproval={nodeId => openApproval(selected, nodeId)} />}

          </section>
        </>}
      </div>
      <WorkflowApprovalDialog key={reviewScope} review={activeReview} workspaceId={workspaceId} sessions={knownSessions} onChanged={reload}
        onClose={() => setReview(current => current === review ? null : current)}
        onAnswered={(askId, answeredRunId) => {
          setAnswered(previous => new Set(previous).add(answerKey(answeredRunId, askId)));
          setReview(current => current === review ? null : current);
          reload();
        }}
        onOpenSession={sessionId => { setReview(null); openSession(sessionId); }} />
    </section>
  );
}
