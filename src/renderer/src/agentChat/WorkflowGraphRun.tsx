import React, { useId, useMemo, useRef, useState } from 'react';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import type { WorkflowRunView } from '../../../shared/workflow';
import type { WorkflowRunReport } from '../../../shared/workflowReport';
import { workflowGraphFailedPrerequisites, workflowGraphRetryBlocker, workflowGraphWorkerRouting, type WorkflowGraphAttempt, type WorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import { workflowActionErrorMessage, workflowGraphErrorMessage } from '../../../shared/workflowRunErrors';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { IconChevronRight, IconExpand, IconShrink } from '../components/icons';
import { usePresence } from '../components/motion';
import { AppConfirmDialog } from '../components/AppConfirmDialog';
import { WorkflowGraphCanvas, graphNodeStatus, graphNodeType, graphEdgeState } from './WorkflowGraphCanvas';
import { WorkflowSideCard } from './WorkflowSideCard';
import { workflowRoutingLabel } from './workflowRoutingLabel';
import { WorkflowExecutionReport } from './WorkflowExecutionReport';
import { WorkflowOutput, WorkflowValue } from './WorkflowOutput';
import { workflowRunDuration } from './workflowRunTiming';
import './WorkflowRunWorkspace.css';

// Reading position belongs to the view, never the workflow definition or private runtime storage.
type RunView = { selectedId: string; left?: number; top?: number };
const views = new Map<string, RunView>();
const printable = (value: unknown): string => value === undefined ? '—' : JSON.stringify(value, null, 2);
const attemptSessions = (attempt: WorkflowGraphAttempt): readonly string[] =>
  attempt.sessionIds?.length ? attempt.sessionIds : attempt.sessionId ? [attempt.sessionId] : [];

function detailSummary(label: string): React.JSX.Element {
  return <><IconChevronRight size={14} /><span>{label}</span></>;
}

function latestAvailableSession(attempts: readonly WorkflowGraphAttempt[], sessions: ReadonlyMap<string, SessionMeta>): string | undefined {
  for (let attempt = attempts.length - 1; attempt >= 0; attempt--) {
    const ids = attemptSessions(attempts[attempt]);
    for (let index = ids.length - 1; index >= 0; index--) {
      if (sessions.has(ids[index])) return ids[index];
    }
  }
}

export function WorkflowGraphRun({ workspaceId, graph, sessions, run, report, onOpenSession, onChanged, onOpenApproval, visible = true }: {
  workspaceId: string; graph: WorkflowGraphSnapshot; sessions: ReadonlyMap<string, SessionMeta>;
  run?: WorkflowRunView;
  report?: WorkflowRunReport;
  onOpenSession: (sessionId: string) => void; onChanged: () => void;
  onOpenApproval?: (nodeId: string) => boolean;
  visible?: boolean;
}): React.JSX.Element {
  const identity = `${workspaceId}/${graph.runId}`;
  const [view, setView] = useState<RunView>(() => views.get(identity) ?? { selectedId: graph.definition.nodes[0]?.id ?? '' });
  const scrollPosition = useRef({ left: view.left, top: view.top });
  const sessionClickScope = useRef<HTMLElement>(null);
  const outputTitle = useId();
  const detailsId = useId();
  const runDetailsId = useId();
  const [openCard, setOpenCard] = useState<'run' | 'node' | null>(null);
  const detailsOpen = openCard === 'node';
  const runDetailsOpen = openCard === 'run';
  const closeDetails = () => setOpenCard(current => current === 'node' ? null : current);
  const closeRunDetails = () => setOpenCard(current => current === 'run' ? null : current);
  const [reportExpanded, setReportExpanded] = useState(true);
  const [locateRequest, setLocateRequest] = useState<{ nodeId: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; nodeId?: string }>();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const presence = usePresence(true);
  const selected = graph.definition.nodes.find(node => node.id === view.selectedId) ?? graph.definition.nodes[0];
  const instance = selected && graph.nodes[selected.id];
  const role = graph.definition.roles?.find(item => item.id === selected?.roleId);
  const retain = (next: typeof view): typeof view => {
    views.set(identity, next);
    if (views.size > 64) views.delete(views.keys().next().value!);
    return next;
  };
  const update = (patch: Partial<typeof view>) => setView(current => retain({ ...current, ...scrollPosition.current, ...patch }));
  const rememberScroll = (left: number, top: number) => {
    if (left === scrollPosition.current.left && top === scrollPosition.current.top) return;
    scrollPosition.current = { left, top };
    retain({ ...view, left, top });
  };
  const select = (selectedId: string) => {
    if (selectedId !== selected?.id) {
      setError(previous => previous?.nodeId ? undefined : previous);
    }
    update({ selectedId });
  };
  const activate = (selectedId: string) => {
    select(selectedId);
    if (onOpenApproval?.(selectedId)) { setOpenCard(null); return; }
    setOpenCard('node');
  };
  const locate = (nodeId: string): void => {
    select(nodeId);
    setLocateRequest({ nodeId });
    setOpenCard(null);
  };
  const locateDetails = (nodeId: string): void => {
    setLocateRequest({ nodeId });
    activate(nodeId);
  };
  const control = async (action: 'pause' | 'resume' | 'retry' | 'cancel') => {
    if (busy) return;
    const nodeId = action === 'retry' ? selected?.id : undefined;
    setBusy(true);
    setError(undefined);
    try {
      await window.api.workflow.graphControl(workspaceId, graph.runId, action, nodeId ? { nodeId, revision: graph.revision } : undefined);
      onChanged();
    } catch (cause) { setError({ message: workflowActionErrorMessage(cause), nodeId }); }
    finally { setBusy(false); }
  };
  const statuses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { status } of Object.values(graph.nodes)) counts.set(status, (counts.get(status) ?? 0) + 1);
    return counts;
  }, [graph.nodes]);
  const complete = statuses.get('succeeded') ?? 0;
  const waitingNodes = graph.status === 'waiting-input' ? graph.definition.nodes.filter(node => graph.nodes[node.id]?.status === 'waiting-input') : [];
  const summaryStatus = graph.status === 'waiting-input' && waitingNodes.length > 0 && waitingNodes.every(node => node.type === 'decision')
    ? graphNodeStatus(graph.status, 'decision') : graphNodeStatus(graph.status);
  const terminal = ['succeeded', 'failed', 'cancelled'].includes(graph.status);
  const nodesById = useMemo(() => new Map(graph.definition.nodes.map(node => [node.id, node])), [graph.definition.nodes]);
  const workerSessions = useMemo(() => {
    const ids = new Map<string, string>();
    for (const node of graph.definition.nodes) {
      if (node.type !== 'agent' && node.type !== 'repeat') continue;
      const sessionId = latestAvailableSession(graph.nodes[node.id]?.attempts ?? [], sessions);
      if (sessionId) ids.set(node.id, sessionId);
    }
    return ids;
  }, [graph.definition.nodes, graph.nodes, sessions]);
  const sessionId = selected && workerSessions.get(selected.id);
  const latestSession = sessionId ? sessions.get(sessionId) : undefined;
  const configuredRouting = selected && workflowGraphWorkerRouting(graph, selected);
  const configuredRoute = configuredRouting && workflowRoutingLabel(configuredRouting);
  const route = latestSession?.workerRouting?.attempts.at(-1);
  const routedModel = route?.nativeConfirmed?.modelId ?? route?.config.model?.modelId ?? route?.config.cliLaunchOptions?.model;
  const sessionRoute = route && [route.tierName ?? route.tierId, route.config.harnessId, routedModel].filter(Boolean).join(' · ');
  const dependencies = graph.definition.edges.filter(edge => edge.to === selected?.id);
  const branches = graph.definition.edges.filter(edge => edge.from === selected?.id);
  const cardError = error?.nodeId && error.nodeId === selected?.id ? error.message : undefined;
  const instanceError = workflowGraphErrorMessage(instance?.error, instance?.errorCode);
  const blocked = graph.status === 'blocked';
  const firstBlocked = blocked ? graph.definition.nodes.find(node => graph.nodes[node.id]?.status === 'blocked') : undefined;
  const blockedPrerequisites = instance?.status === 'blocked' ? workflowGraphFailedPrerequisites(graph, instance.id) : [];
  const retryBlocker = instance?.status === 'failed' ? workflowGraphRetryBlocker(graph, instance.id) : undefined;
  const activeDiscovery = graph.definition.nodes.some(node => node.type === 'expansion' && !['succeeded', 'failed', 'skipped', 'cancelled'].includes(graph.nodes[node.id]?.status));
  const elapsed = run && workflowRunDuration(run);
  const source = run?.trigger === 'schedule' ? t('定时触发') : run?.trigger === 'event' ? t('事件触发')
    : run?.trigger === 'manual' ? t('手动触发') : undefined;
  const overview = <WorkflowSideCard id={runDetailsId} open={runDetailsOpen} visible={visible} title={t('运行详情')}
    className="workflow-run-overview mp-panel-top" onClose={closeRunDetails}
    footer={!terminal && <div className="workflow-graph-controls">
      {!blocked && <button type="button" className="bg-btn" disabled={busy}
        title={graph.status === 'paused' ? undefined : t('暂停仅停止新的调度，已开始的工作继续执行')}
        onClick={() => void control(graph.status === 'paused' ? 'resume' : 'pause')}>{graph.status === 'paused' ? t('继续运行') : t('暂停运行')}</button>}
      {firstBlocked && <button type="button" className="bg-btn" onClick={() => locateDetails(firstBlocked.id)}>{t('查看阻塞节点')}</button>}
      <button type="button" className="bg-btn danger" disabled={busy} onClick={() => setConfirmCancel(true)}>{t('取消运行')}</button>
    </div>}>
    {report?.preview && <p className="workflow-run-overview-result"><strong>{report.preview.node ?? t('本次运行')}</strong> · {report.preview.text}</p>}
    <p className="workflow-run-overview-counts">
      {source && <span>{source}</span>}
      {elapsed && <span>{t('耗时 {{duration}}', { duration: elapsed })}</span>}
      <span>{t('已完成 {{done}} / 当前已知 {{total}}', { done: complete, total: graph.definition.nodes.length })}</span>
      {(['running', 'blocked', 'failed', 'skipped', 'cancelled'] as const).map(status => {
        const count = statuses.get(status) ?? 0;
        return count > 0 ? <span key={status}>{graphNodeStatus(status)} {count}</span> : null;
      })}
      {activeDiscovery && <span>{t('仍在发现任务')}</span>}
    </p>
    <dl className="workflow-graph-node-meta">
      <dt>{t('运行 ID')}</dt><dd><code>{graph.runId}</code></dd>
      {run?.graphVersionId && <><dt>{t('定义版本')}</dt><dd><code>{run.graphVersionId}</code></dd></>}
      <dt>{t('图修订')}</dt><dd>{graph.revision}</dd>
      {run && <><dt>{t('派活次数')}</dt><dd>{run.delegates}</dd></>}
    </dl>
  </WorkflowSideCard>;
  return <section ref={sessionClickScope} className="workflow-graph-run mp-panel" {...presence.spread} aria-label={t('图工作流运行')}>
    {error && !error.nodeId && <p role="alert" className="workflow-run-error">{error.message}</p>}
    <div className="workflow-workspace-body">
      <div className={`workflow-workspace-stack${reportExpanded ? ' is-report-expanded' : ''}`}>
        <WorkflowGraphCanvas graph={graph} configurationId={detailsOpen ? detailsId : undefined} selectedId={selected?.id ?? ''} onSelect={activate}
          workerSessions={workerSessions} onOpenSession={onOpenSession} sessionClickScope={sessionClickScope}
          onNavigate={select} locateRequest={locateRequest} initialScroll={view} onScroll={rememberScroll}
          toolbarSummary={<><button type="button" className="bg-btn ghost workflow-run-summary-trigger" title={t('运行详情')}
            aria-label={t('运行详情 {{status}}', { status: elapsed ? `${summaryStatus} · ${elapsed}` : summaryStatus })}
            aria-haspopup="dialog" aria-expanded={runDetailsOpen} aria-controls={runDetailsOpen ? runDetailsId : undefined}
            onClick={() => setOpenCard(runDetailsOpen ? null : 'run')}>
            <span className="workflow-report-status" data-status={graph.status}>{summaryStatus}</span>
            {elapsed && <span className="workflow-run-elapsed">· {elapsed}</span>}
            <IconChevronRight className="workflow-run-summary-chevron" size={12} />
          </button>
          {source && <span className="workflow-run-muted workflow-run-source">{source}</span>}
          {overview}</>} />
        <section className="workflow-workspace-bottom" aria-label={t('执行记录')}>
          <div className="workflow-workspace-bottom-header">
            <h3>{t('执行记录')}</h3>
            <button type="button" className="bg-btn ghost" aria-label={t(reportExpanded ? '还原执行记录' : '展开执行记录')}
              title={t(reportExpanded ? '还原执行记录' : '展开执行记录')} onClick={() => setReportExpanded(value => !value)}>
              {reportExpanded ? <IconShrink size={14} /> : <IconExpand size={14} />}
            </button>
          </div>
          <WorkflowExecutionReport graph={graph} report={report} sessions={sessions} selectedId={selected?.id}
            onOpenSession={onOpenSession} onLocate={locate} />
        </section>
      </div>
      {selected && <WorkflowSideCard id={detailsId} open={detailsOpen} visible={visible} title={selected.name}
        role="tabpanel" label={t('节点详情')} closeLabel={t('关闭节点详情')} className="workflow-graph-details" onClose={closeDetails} contentKey={selected.id}
        subtitle={`${graphNodeType(selected.type)} · ${graphNodeStatus(instance?.status ?? 'pending', selected.type)}`}
        actions={latestSession && <button type="button" className="btn primary tiny" title={latestSession.name}
          aria-label={t('打开会话 {{name}}', { name: latestSession.name })} onClick={() => onOpenSession(latestSession.id)}>{t('打开会话')}</button>}>
        <div className="workflow-node-details">
          {(instanceError || instance?.status === 'failed' || instance?.status === 'blocked' || cardError) && <div className="workflow-node-failure">
            {instanceError && <p className="workflow-run-error">{instanceError}</p>}
            {cardError && <p className="workflow-run-error" role="alert">{cardError}</p>}
            {instance?.status === 'failed' && <>
              <button type="button" className="btn tiny" disabled={busy || !!retryBlocker} onClick={() => void control('retry')}>{t('重试节点')}</button>
              {retryBlocker && <p className="workflow-run-muted">{workflowGraphErrorMessage(undefined, retryBlocker)}</p>}
            </>}
            {instance?.status === 'blocked' && (blockedPrerequisites.length > 0 ? <>
              <p>{t('处理下列失败节点后，此节点会重新判断依赖。')}</p>
              {blockedPrerequisites.map(id => <button type="button" className="bg-btn" key={id} onClick={() => locateDetails(id)}>
                {t('查看失败节点 {{name}}', { name: nodesById.get(id)?.name ?? id })}
              </button>)}
            </> : <p className="workflow-run-muted">{t('当前没有可重试的依赖。可以检查连线和条件，调整定义后启动新运行。')}</p>)}
          </div>}
          {instance?.output !== undefined && <section className="workflow-node-output" aria-labelledby={outputTitle}>
            <h4 id={outputTitle}>{t('节点产物')}</h4>
            <WorkflowOutput value={instance.output} type={selected.type} />
          </section>}
          {(role || selected.groupId || configuredRoute || sessionRoute) && <dl className="workflow-graph-node-meta">
            {role && <><dt>{t('角色')}</dt><dd>{role.name}{role.coordinator ? ` · ${t('协调者')}` : ''}</dd></>}
            {selected.groupId && <><dt>{t('分组')}</dt><dd>{selected.groupId}</dd></>}
            {configuredRoute && <><dt>{t('配置路由')}</dt><dd>{configuredRoute}</dd></>}
            {sessionRoute && <><dt>{t('会话路由')}</dt><dd>{sessionRoute}</dd></>}
          </dl>}
          {!!dependencies.length && <section className="workflow-node-connections">
            <h4>{t('依赖')}</h4>
            <ul>{dependencies.map((edge, index) => <li key={index}>
              <button type="button" className="bg-btn ghost" onClick={() => locateDetails(edge.from)}>{nodesById.get(edge.from)?.name ?? edge.from}</button>
            </li>)}</ul>
          </section>}
          {!!branches.length && <section className="workflow-node-connections">
            <h4>{t('后续分支')}</h4>
            <ul>{branches.map((edge, index) => {
              const state = graphEdgeState(graph, edge);
              return <li key={index}>
                <div className="workflow-node-branch">
                  <button type="button" className="bg-btn ghost" onClick={() => locateDetails(edge.to)}>{nodesById.get(edge.to)?.name ?? edge.to}</button>
                  <span data-edge-state={state}>{state === 'selected' ? t('已选路径') : state === 'skipped' ? t('已跳过') : t('待判断')}</span>
                </div>
                {edge.condition && <code>{edge.condition.path} = {printable(edge.condition.equals)}</code>}
              </li>;
            })}</ul>
          </section>}
          <div className="workflow-node-disclosures">
            {!!instance?.attempts.length && <AnimatedDetails className="workflow-node-disclosure"
              summary={detailSummary(`${t('执行尝试')} · ${instance.attempts.length}`)}>
              <ol className="workflow-node-attempts">{instance.attempts.map(attempt => <li key={attempt.id}>
                <div><code>{attempt.id}</code><span>{graphNodeStatus(attempt.status)}</span></div>
                {(attempt.error || attempt.errorCode) && <p className="workflow-run-error">{workflowGraphErrorMessage(attempt.error, attempt.errorCode)}</p>}
                {attemptSessions(attempt).map(id => sessions.has(id)
                  ? <button key={id} type="button" className="bg-btn" onClick={() => onOpenSession(id)}>{sessions.get(id)!.name}</button>
                  : <span key={id} className="workflow-run-muted">{t('会话不可用')} · {id}</span>)}
              </li>)}</ol>
            </AnimatedDetails>}
            {selected.task && <AnimatedDetails className="workflow-node-disclosure" summary={detailSummary(t('任务提示词'))}>
              <p className="workflow-node-plain">{selected.task}</p>
            </AnimatedDetails>}
            {role?.responsibility && <AnimatedDetails className="workflow-node-disclosure" summary={detailSummary(t('角色职责'))}>
              <p className="workflow-node-plain">{role.responsibility}</p>
            </AnimatedDetails>}
            {selected.config && <AnimatedDetails className="workflow-node-disclosure" summary={detailSummary(t('执行规则'))}>
              <pre className="workflow-node-json">{printable(selected.config)}</pre>
            </AnimatedDetails>}
            {graph.input !== undefined && <AnimatedDetails className="workflow-node-disclosure" summary={detailSummary(t('运行输入'))}>
              <WorkflowValue value={graph.input} />
            </AnimatedDetails>}
          </div>
        </div>
      </WorkflowSideCard>}
    </div>
    <AppConfirmDialog open={confirmCancel && visible} className="workflow-graph-modal-mask" title={t('取消运行')} detail={t('取消此运行及其在途 Worker；已生成的产物保留。')} danger focusCancel busy={busy}
      onCancel={() => setConfirmCancel(false)} onConfirm={() => { setConfirmCancel(false); void control('cancel'); }} />
  </section>;
}
