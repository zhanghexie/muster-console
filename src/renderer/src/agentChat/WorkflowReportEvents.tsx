import React, { useState } from 'react';
import { t } from '../../../shared/i18n';
import type { WorkflowGraphEvent, WorkflowGraphNodeType } from '../../../shared/workflowGraph';
import { workflowGraphErrorMessage } from '../../../shared/workflowRunErrors';
import { graphNodeStatus, graphNodeType } from './WorkflowGraphCanvas';

export const WORKFLOW_EVENT_PAGE_SIZE = 100;

function eventLabel(type: string, nodeType?: WorkflowGraphNodeType): string {
  if (type.startsWith('node.') || type.startsWith('run.')) {
    const status = type.slice(type.indexOf('.') + 1);
    const label = graphNodeStatus(status, nodeType);
    if (label !== status) return type.startsWith('run.') ? `${t('本次运行')} · ${label}` : label;
  }
  switch (type) {
    case 'approval.answered': return t('审批答复已保存');
    case 'node.progress': return t('当前进展');
    case 'node.ready': return t('节点就绪');
    case 'node.waiting-continuation': return t('等待续接');
    case 'node.session-associated': return t('已关联会话');
    case 'node.retry-requested': return t('重试节点');
    case 'run.cancel-requested': return t('取消运行');
    case 'run.budget-exceeded': return t('已超出运行预算');
    case 'cancel.failed': return t('取消失败');
    case 'graph.expanded': return graphNodeType('expansion');
    case 'graph.revised': return t('图修订');
    case 'repeat.iteration': return graphNodeType('repeat');
    default: return type;
  }
}

export function WorkflowReportTime({ at, clock }: { at: number; clock: Intl.DateTimeFormat }): React.JSX.Element {
  const time = new Date(at);
  return <time className="workflow-report-time" dateTime={time.toISOString()} title={time.toLocaleString(clock.resolvedOptions().locale)}>{clock.format(time)}</time>;
}

export function WorkflowReportEvent({ event, clock, nodeType }: {
  event: WorkflowGraphEvent;
  clock: Intl.DateTimeFormat;
  nodeType?: WorkflowGraphNodeType;
}): React.JSX.Element {
  const detail = workflowGraphErrorMessage(event.detail, event.errorCode);
  return <li className="workflow-report-event">
    <WorkflowReportTime at={event.at} clock={clock} />
    <div>
      <span>{eventLabel(event.type, nodeType)}</span>
      {event.nodeId && nodeType === undefined && <> · <span>{event.nodeId}</span></>}
      {detail && <> · <span>{detail}</span></>}
    </div>
  </li>;
}

export function WorkflowReportEventList({ events, nodeType, clock }: {
  events: readonly WorkflowGraphEvent[];
  nodeType?: WorkflowGraphNodeType;
  clock: Intl.DateTimeFormat;
}): React.JSX.Element {
  const pages = Math.ceil(events.length / WORKFLOW_EVENT_PAGE_SIZE);
  // Keep the page stable if new events arrive while the user is reading it.
  const [requestedPage, setPage] = useState(pages - 1);
  const page = Math.max(0, Math.min(requestedPage, pages - 1));
  const start = page * WORKFLOW_EVENT_PAGE_SIZE;
  return <>
    {pages > 1 && <div className="workflow-report-event-pages">
      <button type="button" className="bg-btn ghost" aria-label={t('上一页运行事件')} disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
      <span aria-live="polite">{page + 1} / {pages}</span>
      <button type="button" className="bg-btn ghost" aria-label={t('下一页运行事件')} disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>›</button>
    </div>}
    <ol className="workflow-report-event-list" aria-label={t('运行事件')}>
      {events.slice(start, start + WORKFLOW_EVENT_PAGE_SIZE).map(event => <WorkflowReportEvent key={event.seq} event={event} nodeType={nodeType} clock={clock} />)}
    </ol>
  </>;
}
