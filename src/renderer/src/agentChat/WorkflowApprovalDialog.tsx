import React, { useId, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import type { WorkflowRunView } from '../../../shared/workflow';
import type { WorkflowGraphNode, WorkflowGraphNodeInstance, WorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import { WORKFLOW_APPROVAL_EXPIRED_MESSAGE, workflowApprovalEvidence, type WorkflowApprovalEvidence } from '../../../shared/workflowApprovalReview';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { IconChevronRight, IconClose } from '../components/icons';
import { MarkdownBody } from '../components/MarkdownBody';
import { usePresenceValue } from '../components/motion';
import { StatusBadge } from '../components/StatusBadge';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import './WorkflowApprovalDialog.css';

type PendingAsk = NonNullable<WorkflowRunView['pendingAsk']>;

export type WorkflowApprovalReview = {
  graph: WorkflowGraphSnapshot;
  node: WorkflowGraphNode;
  instance: WorkflowGraphNodeInstance;
  ask?: PendingAsk;
};

function structuredReviewText(text: string): Record<string, unknown> | unknown[] | undefined {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^(```|~~~)(?:json)?\s*\r?\n([\s\S]*?)\r?\n\1$/i);
  const source = (fenced?.[2] ?? trimmed).trim();
  if (!source.startsWith('{') && !source.startsWith('[')) return undefined;
  try {
    const parsed: Record<string, unknown> | unknown[] = JSON.parse(source);
    if (!Array.isArray(parsed)) delete parsed.sessionId;
    return parsed;
  } catch {
    return undefined;
  }
}

function materialOutput(value: unknown): unknown {
  if (typeof value === 'string') return structuredReviewText(value) ?? value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const fields = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sessionId' && key !== 'text'));
  const text = (value as { text?: unknown }).text;
  if (typeof text !== 'string') return text === undefined ? fields : { ...fields, text };
  const structured = structuredReviewText(text);
  if (!Object.keys(fields).length) return structured ?? text;
  if (Object.values(fields).includes(text)) return fields;
  if (structured && !Array.isArray(structured) && Object.entries(structured).every(([key, item]) =>
    Object.hasOwn(fields, key) && JSON.stringify(fields[key]) === JSON.stringify(item))) return fields;
  return { ...fields, text: structured ?? text };
}

function ReviewValue({ value, depth = 0 }: { value: unknown; depth?: number }): React.JSX.Element {
  if (typeof value === 'string') return <MarkdownBody text={value} displayOnly />;
  if (value === null || typeof value !== 'object') return <span>{String(value)}</span>;
  if (depth >= 4 || !Object.keys(value).length) return <pre>{JSON.stringify(value, null, 2)}</pre>;
  if (Array.isArray(value)) {
    return <ul className="workflow-review-list">{value.map((item, index) => <li key={index}>
      <ReviewValue value={item} depth={depth + 1} />
    </li>)}</ul>;
  }
  return <dl className="workflow-review-fields">{Object.entries(value).map(([key, item]) => <div key={key}>
    <dt>{key}</dt><dd><ReviewValue value={item} depth={depth + 1} /></dd>
  </div>)}</dl>;
}

function ReviewMaterial({ evidence, sessions, onOpenSession }: {
  evidence: WorkflowApprovalEvidence;
  sessions: ReadonlyMap<string, SessionMeta>;
  onOpenSession: (sessionId: string) => void;
}): React.JSX.Element {
  const sessionId = [...evidence.sessionIds].reverse().find(id => sessions.has(id));
  const session = sessionId ? sessions.get(sessionId) : undefined;
  return <div className="workflow-review-material">
    {evidence.output !== undefined && <ReviewValue value={materialOutput(evidence.output)} />}
    {evidence.error && <p className="workflow-run-error">{evidence.error}</p>}
    {evidence.output === undefined && !evidence.error && <p className="workflow-review-muted">{t('此节点没有可查看的产物')}</p>}
    {session && <button type="button" className="btn" aria-label={t('打开会话 {{name}}', { name: session.name })}
      onClick={() => onOpenSession(session.id)}>{t('打开会话')}</button>}
  </div>;
}

function MaterialName({ evidence }: { evidence: WorkflowApprovalEvidence }): React.JSX.Element {
  return <>
    <span>{evidence.name}</span>
    {evidence.roleName && evidence.roleName !== evidence.name && <span className="workflow-review-muted">{evidence.roleName}</span>}
  </>;
}

function outcome(instance: WorkflowGraphNodeInstance): { label: string; tone: string; error?: string } {
  if (instance.status === 'succeeded') return { label: t('已批准'), tone: 'completed' };
  if (instance.status === 'cancelled') return { label: t('已取消'), tone: 'cancelled' };
  if (instance.error === 'Approval rejected') return { label: t('已拒绝'), tone: 'failed' };
  if (instance.error === WORKFLOW_APPROVAL_EXPIRED_MESSAGE || instance.error?.startsWith('Approval expired')) {
    return { label: t('审批已过期'), tone: 'failed' };
  }
  return { label: t('失败'), tone: 'failed', error: instance.error };
}

function ApprovalContent({ review, live, workspaceId, sessions, onClose, onAnswered, onChanged, onOpenSession, headingId, working }: {
  review: WorkflowApprovalReview;
  live: boolean;
  workspaceId: string;
  sessions: ReadonlyMap<string, SessionMeta>;
  onClose: () => void;
  onAnswered: (askId: string, runId: string) => void;
  onChanged: () => void;
  onOpenSession: (sessionId: string) => void;
  headingId: string;
  working: MutableRefObject<boolean>;
}): React.JSX.Element {
  const { graph, node, instance, ask } = review;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const evidence = workflowApprovalEvidence(graph, node.id);
  const direct = evidence.filter(item => item.direct);
  const upstream = evidence.filter(item => !item.direct);
  const shownInline = direct.length ? direct : upstream.slice(0, 1);
  const expandable = direct.length ? upstream : upstream.slice(1);
  const previous = ask ? undefined : outcome(instance);
  const hasInput = graph.input != null && (typeof graph.input !== 'object' || Object.keys(graph.input).length > 0);
  const actions = ask?.options?.length ? ask.options : [t('批准'), t('拒绝')];
  const runAction = async (action: () => Promise<void>) => {
    if (!live || working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { working.current = false; setBusy(false); }
  };
  const submit = (decision: string) => void runAction(async () => {
    if (!ask) return;
    await window.api.workflow.answer(workspaceId, graph.runId, ask.askId, decision);
    onAnswered(ask.askId, graph.runId);
  });
  const retry = () => void runAction(async () => {
    await window.api.workflow.graphControl(workspaceId, graph.runId, 'retry', { nodeId: node.id, revision: graph.revision });
    onChanged();
    onClose();
  });
  const openSession = (sessionId: string) => { if (!working.current) onOpenSession(sessionId); };

  return <div className="modal workflow-review-panel" ref={element => { if (element) element.inert = !live; }}>
    <header className="modal-head">
      <div className="workflow-review-heading">
        <h1 id={headingId}>{node.name}</h1>
        <StatusBadge className={`workflow-run-status is-${previous?.tone ?? 'waiting'}`} label={previous?.label ?? t('待你答复')} />
      </div>
      <button type="button" className="modal-close" aria-label={t('关闭')} disabled={busy} onClick={onClose}><IconClose size={16} /></button>
    </header>
    <div className="workflow-review-scroll" tabIndex={0} role="region" aria-label={t('评审材料')}>
      {(ask?.question || node.config?.question) && <p className="workflow-review-question">{ask?.question ?? node.config?.question}</p>}
      {previous?.error && <p className="workflow-run-error">{previous.error}</p>}
      {shownInline.map(item => <article className="workflow-review-primary" key={item.nodeId}>
        <h2><MaterialName evidence={item} /></h2>
        <ReviewMaterial evidence={item} sessions={sessions} onOpenSession={openSession} />
      </article>)}
      {!evidence.length && <p className="workflow-review-muted">{t('此审批没有可查看的上游产物')}</p>}
      {expandable.length > 0 && <section className="workflow-review-upstream" aria-label={t('上游节点产物')}>
        {expandable.map(item => <AnimatedDetails key={item.nodeId} className="workflow-review-details"
          summary={<><IconChevronRight size={14} /><MaterialName evidence={item} /></>}>
          <ReviewMaterial evidence={item} sessions={sessions} onOpenSession={openSession} />
        </AnimatedDetails>)}
      </section>}
      {hasInput && <AnimatedDetails className="workflow-review-details"
        summary={<><IconChevronRight size={14} /><span>{t('运行输入')}</span></>}>
        <div className="workflow-review-material"><ReviewValue value={graph.input} /></div>
      </AnimatedDetails>}
    </div>
    {error && <p role="alert" className="workflow-run-error">{error}</p>}
    <footer className="modal-actions" aria-busy={busy}>
      {ask ? <>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('稍后处理')}</button>
        <div className="workflow-review-decisions">
          {actions.slice(1).map(decision => <button type="button" key={decision} className="btn" disabled={busy}
            onClick={() => submit(decision)}>{decision}</button>)}
          <button type="button" className="btn primary" disabled={busy} onClick={() => submit(actions[0])}>{actions[0]}</button>
        </div>
      </> : <>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('关闭')}</button>
        {graph.status === 'failed' && instance.status === 'failed' && <button type="button" className="btn" disabled={busy} onClick={retry}>{t('重试节点')}</button>}
      </>}
    </footer>
  </div>;
}

export function WorkflowApprovalDialog({ review, ...props }: {
  review: WorkflowApprovalReview | null;
  workspaceId: string;
  sessions: ReadonlyMap<string, SessionMeta>;
  onClose: () => void;
  onAnswered: (askId: string, runId: string) => void;
  onChanged: () => void;
  onOpenSession: (sessionId: string) => void;
}): React.JSX.Element | null {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const working = useRef(false);
  const { presence, value } = usePresenceValue(review);
  const dismiss = () => { if (!working.current) props.onClose(); };
  useOverlayDismiss(review !== null && presence.mounted, dismiss);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, [presence.mounted]);

  if (!value || !presence.mounted) return null;
  return createPortal(<dialog ref={dialog} className="workflow-review-dialog mp-panel" aria-labelledby={headingId} data-overlay-root
    {...presence.spread} closedby="any" onCancel={event => { event.preventDefault(); dismiss(); }}>
    <ApprovalContent key={`${props.workspaceId}/${value.graph.runId}/${value.node.id}/${value.ask?.askId ?? ''}`}
      review={value} live={review !== null} headingId={headingId} working={working} {...props} />
  </dialog>, document.body);
}
