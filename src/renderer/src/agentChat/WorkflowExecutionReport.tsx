import React, { useMemo } from 'react';
import { getResolvedLocale, t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import { isGraphNodeTerminal, type WorkflowGraphAttempt, type WorkflowGraphEvent, type WorkflowGraphNode, type WorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import { workflowCommandOutput, workflowNodeOutcome, workflowOutputExcerpt, workflowStructuredOutput, type WorkflowRunReport } from '../../../shared/workflowReport';
import { workflowGraphErrorMessage } from '../../../shared/workflowRunErrors';
import { TurnDiffView } from '../chatSurface/TurnDiffView';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { MarkdownBody } from '../components/MarkdownBody';
import { IconChevronRight } from '../components/icons';
import { graphNodeStatus, graphNodeType } from './WorkflowGraphCanvas';
import { WorkflowOutput, workflowInlineScalarOutput, workflowOutcomeOnly } from './WorkflowOutput';
import { WORKFLOW_EVENT_PAGE_SIZE, WorkflowReportEvent, WorkflowReportEventList, WorkflowReportTime } from './WorkflowReportEvents';
import { workflowElapsedDuration } from './workflowRunTiming';

const routineNodeEvents = new Set(['node.ready', 'node.running', 'node.succeeded', 'node.session-associated']);
const startedNodeStatuses = new Set(['running', 'waiting-input', 'succeeded', 'failed']);

const attemptSessions = (attempt: WorkflowGraphAttempt) =>
  attempt.sessionIds?.length ? attempt.sessionIds : attempt.sessionId ? [attempt.sessionId] : [];

type ReportEntry =
  | { at?: number; node: WorkflowGraphNode; event?: never }
  | { at: number; event: WorkflowGraphEvent; node?: never };

export function WorkflowExecutionReport({ graph, report, sessions, selectedId, onOpenSession, onLocate }: {
  graph: WorkflowGraphSnapshot;
  report?: WorkflowRunReport;
  sessions: ReadonlyMap<string, SessionMeta>;
  selectedId?: string;
  onOpenSession: (id: string) => void;
  onLocate: (nodeId: string) => void;
}): React.JSX.Element {
  const locale = getResolvedLocale();
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }), [locale]);
  const nodes = useMemo(() => new Map(graph.definition.nodes.map(node => [node.id, node])), [graph.definition.nodes]);
  const { eventsByNode, runEvents } = useMemo(() => {
    const eventsByNode = new Map<string, { firstAt: number; entries: WorkflowGraphEvent[] }>();
    const runEvents: WorkflowGraphEvent[] = [];
    for (const event of graph.events) {
      if (!event.nodeId || !nodes.has(event.nodeId)) {
        runEvents.push(event);
        continue;
      }
      let history = eventsByNode.get(event.nodeId);
      if (!history) {
        history = { firstAt: event.at, entries: [] };
        eventsByNode.set(event.nodeId, history);
      }
      if (!routineNodeEvents.has(event.type) || event.detail?.trim() || event.errorCode) {
        history.entries.push(event);
      }
    }
    return { eventsByNode, runEvents };
  }, [graph.events, nodes]);
  const olderRunEvents = runEvents.slice(0, Math.max(0, runEvents.length - WORKFLOW_EVENT_PAGE_SIZE));
  const startedAt = (nodeId: string) => graph.nodes[nodeId]?.startedAt ?? graph.nodes[nodeId]?.attempts[0]?.startedAt;
  const entries: ReportEntry[] = [];
  for (const node of nodes.values()) {
    const instance = graph.nodes[node.id];
    const start = startedAt(node.id);
    // Earlier snapshots can carry a running or finished status without a start timestamp.
    if (!instance || (start === undefined && !startedNodeStatuses.has(instance.status))) continue;
    entries.push({ node, at: start ?? eventsByNode.get(node.id)?.firstAt ?? instance.endedAt });
  }
  for (const event of runEvents.slice(-WORKFLOW_EVENT_PAGE_SIZE)) entries.push({ event, at: event.at });
  entries.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return <div className="workflow-workspace-scroll workflow-execution-report" tabIndex={0} aria-label={t('执行记录')}>
    {entries.length === 0 && <p className="workflow-report-empty">{t('尚无执行记录')}</p>}
    <ol className="workflow-report-list" aria-label={t('执行顺序')}>
      {olderRunEvents.length > 0 && <li className="workflow-report-history">
        <AnimatedDetails summary={t('更早的运行事件 · {{n}}', { n: olderRunEvents.length })}>
          <WorkflowReportEventList events={olderRunEvents} clock={clock} />
        </AnimatedDetails>
      </li>}
      {entries.map(({ event, node, at }) => {
        if (event) return <WorkflowReportEvent key={`event-${event.seq}`} event={event} clock={clock} />;
        const instance = graph.nodes[node.id];
        const status = instance?.status ?? 'pending';
        const attempts = instance?.attempts ?? [];
        const lastAttempt = attempts.at(-1);
        const nodeEvents = eventsByNode.get(node.id)?.entries;
        const start = startedAt(node.id);
        const end = isGraphNodeTerminal(status) ? instance?.endedAt ?? lastAttempt?.endedAt : undefined;
        const duration = start !== undefined && end !== undefined ? workflowElapsedDuration(end - start) : undefined;
        const lastTurn = lastAttempt && report?.turns[lastAttempt.id]?.at(-1);
        const error = workflowGraphErrorMessage(instance?.error, instance?.errorCode);
        const result = instance?.output;
        const command = node.type === 'command' ? workflowCommandOutput(result) : undefined;
        const outcome = workflowNodeOutcome(node.type, result);
        const inlineOutput = outcome ? undefined : workflowInlineScalarOutput(result);
        const showOutput = result !== undefined && inlineOutput === undefined && !workflowOutcomeOnly(node.type, result) && node.type !== 'join';
        const replyPreview = workflowOutputExcerpt(lastTurn?.reply);
        const outputPreview = showOutput ? workflowOutputExcerpt(result) : undefined;
        const excerpt = error || outcome || inlineOutput || replyPreview || outputPreview || lastTurn?.commands?.at(-1)?.command;
        const canExpand = !!error || showOutput || !!nodeEvents?.length || attempts.length > 1 || !!lastAttempt &&
          (attemptSessions(lastAttempt).some(id => sessions.has(id)) || !!report?.turns[lastAttempt.id]?.length || (!!lastAttempt.error && lastAttempt.error !== instance?.error));
        const className = `workflow-report-row${node.id === selectedId ? ' is-selected' : ''}`;
        const heading = <span className="workflow-report-row-heading">
          {at !== undefined && <WorkflowReportTime at={at} clock={clock} />}
          <span className="workflow-report-step"><strong>{node.name}</strong><span className="workflow-report-kind">{graphNodeType(node.type)}</span></span>
          {excerpt && <span className="workflow-report-excerpt" data-command-result={!!command && !error || undefined}
            data-command-problem={!!command?.problem && !error || undefined}
            data-repeats-detail={!!error || !!command || !outcome && inlineOutput === undefined && !!(replyPreview || outputPreview) || undefined}>{excerpt}</span>}
          <span className="workflow-report-result">
            <span className="workflow-report-status" data-status={status}>{graphNodeStatus(status, node.type)}</span>
            {duration && <span className="workflow-report-duration" title={t('耗时 {{duration}}', { duration })}>{duration}</span>}
          </span>
        </span>;
        if (!canExpand) return <li key={`node-${node.id}`} className={className}>
          <button className="workflow-report-locate" type="button" onClick={() => onLocate(node.id)}>{heading}</button>
        </li>;
        return <li key={`node-${node.id}`}><AnimatedDetails className={className} onToggle={() => onLocate(node.id)}
          summary={<><IconChevronRight className="workflow-report-chevron" size={12} />{heading}</>}>
          <div className="workflow-report-body">
            {error && <p className="workflow-run-error">{error}</p>}
            {!!nodeEvents?.length && <AnimatedDetails className="workflow-report-history" summary={t('步骤经过 · {{n}}', { n: nodeEvents.length })}>
              <WorkflowReportEventList events={nodeEvents} nodeType={node.type} clock={clock} />
            </AnimatedDetails>}
            {showOutput && (command ? <WorkflowOutput value={result} type={node.type} showRaw={false} />
              : <section><h4>{t('结果')}</h4><WorkflowOutput value={result} type={node.type} showRaw={false} /></section>)}
            {attempts.map((attempt, index) => <div key={attempt.id} className="workflow-report-attempt">
              {attempts.length > 1 && <h4>{t('第 {{n}} 次尝试', { n: index + 1 })} · {graphNodeStatus(attempt.status, node.type)}</h4>}
              {attempt.error && (attempt !== lastAttempt || attempt.error !== instance?.error) && <p>{workflowGraphErrorMessage(attempt.error, attempt.errorCode)}</p>}
              {attempt.output !== undefined && attempt !== lastAttempt && <WorkflowOutput value={attempt.output} type={node.type} showRaw={false} />}
              {attemptSessions(attempt).map(id => sessions.has(id) && <button type="button" className="bg-btn" key={id}
                aria-haspopup="dialog" onClick={() => onOpenSession(id)}>{t('打开会话 {{name}}', { name: sessions.get(id)!.name })}</button>)}
              {report?.turns[attempt.id]?.map(turn => <div key={`${turn.sessionId}/${turn.messageId}`} className="workflow-report-turn">
                {turn.reply && <section><h4>{t(turn.finished ? '本轮回复' : '当前进展')}</h4>
                  {workflowStructuredOutput(turn.reply) ? <WorkflowOutput value={turn.reply} type={node.type} showRaw={false} /> : <MarkdownBody text={turn.reply} displayOnly />}</section>}
                {!!turn.files?.length && <section><h4>{t('本轮文件改动')}</h4>{turn.files.map(file => file.diffOmitted
                  ? <p key={file.path}><code>{file.path}</code></p>
                  : <AnimatedDetails key={file.path} summary={<code>{file.path}</code>}>
                    <TurnDiffView target={{ kind: 'gui', id: turn.sessionId, messageId: turn.messageId }} file={file.path} />
                  </AnimatedDetails>)}</section>}
                {!!turn.commands?.length && <section><h4>{t('命令与结果')}</h4>{turn.commands.map(command =>
                  <AnimatedDetails key={command.id} summary={<><code>{command.command}</code> · {t(command.status === 'ok' ? '已完成' : command.status === 'error' ? '失败' : command.status === 'cancelled' ? '已取消' : '运行中')}</>}>
                    {command.output && <pre className="workflow-node-json">{command.output}</pre>}
                  </AnimatedDetails>)}</section>}
              </div>)}
            </div>)}
          </div>
        </AnimatedDetails></li>;
      })}
    </ol>
  </div>;
}
