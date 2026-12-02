import React, { useId, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import type { WorkflowRunView } from '../../../shared/workflow';
import { workflowGraphRetryBlocker, type WorkflowGraphNode, type WorkflowGraphNodeInstance, type WorkflowGraphSnapshot } from '../../../shared/workflowGraph';
import { workflowApprovalEvidence, type WorkflowApprovalEvidence } from '../../../shared/workflowApprovalReview';
import { legacyWorkflowGraphErrorCode, workflowActionErrorMessage, workflowGraphErrorMessage } from '../../../shared/workflowRunErrors';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { IconChevronRight, IconClose } from '../components/icons';
import { MarkdownBody } from '../components/MarkdownBody';
import { usePresenceValue } from '../components/motion';
import { StatusBadge } from '../components/StatusBadge';
import { useNativeDialog } from '../hooks/useNativeDialog';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import './WorkflowApprovalDialog.css';

type PendingAsk = NonNullable<WorkflowRunView['pendingAsk']>;

export type WorkflowApprovalReview = {
  graph: WorkflowGraphSnapshot;
  node: WorkflowGraphNode;
  instance: WorkflowGraphNodeInstance;
  ask?: PendingAsk;
  resolution?: 'settled' | 'expired';
  question?: string;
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
    {evidence.error && <p className="workflow-run-error">{workflowGraphErrorMessage(evidence.error)}</p>}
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
  const code = instance.errorCode ?? legacyWorkflowGraphErrorCode(instance.error);
  if (code === 'approval_rejected') return { label: t('已拒绝'), tone: 'failed' };
  if (code === 'approval_expired') return { label: t('审批已过期'), tone: 'failed' };
  return { label: t('失败'), tone: 'failed', error: workflowGraphErrorMessage(instance.error, code) };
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
  const { graph, node, instance, ask, resolution } = review;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const evidence = workflowApprovalEvidence(graph, node.id);
  const direct = evidence.filter(item => item.direct);
  const upstream = evidence.filter(item => !item.direct);
  const shownInline = direct.length ? direct : upstream.slice(0, 1);
  const expandable = direct.length ? upstream : upstream.slice(1);
  const previous = resolution === 'expired' ? { label: t('审批已过期'), tone: 'failed', error: undefined }
    : ask ? undefined : outcome(instance);
  const showRetry = !resolution && !ask && instance.status === 'failed';
  const retryBlocker = showRetry ? workflowGraphRetryBlocker(graph, node.id) : undefined;
  const retryReasonId = useId();
  const hasInput = graph.input != null && (typeof graph.input !== 'object' || Object.keys(graph.input).length > 0);
  const question = ask?.question ?? review.question ?? node.config?.question;
  const runAction = async (action: () => Promise<void>) => {
    if (!live || working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(workflowActionErrorMessage(cause)); }
    finally { working.current = false; setBusy(false); }
  };
  const submit = (decision: boolean) => void runAction(async () => {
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
      {question && <p className="workflow-review-question">{question}</p>}
      {resolution && <p role="status" className="workflow-review-muted">{resolution === 'expired'
        ? t('此审批请求已失效，请在运行页查看当前状态。')
        : instance.status === 'cancelled' ? t('本次审批已取消。') : t('本次审批已在别处处理。')}</p>}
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
    {retryBlocker && <p id={retryReasonId} className="workflow-review-muted">{workflowGraphErrorMessage(undefined, retryBlocker)}</p>}
    <footer className="modal-actions" aria-busy={busy}>
      {ask ? <>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('稍后处理')}</button>
        <div className="workflow-review-decisions">
          <button type="button" className="btn" disabled={busy} onClick={() => submit(false)}>{t('拒绝')}</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => submit(true)}>{t('批准')}</button>
        </div>
      </> : <>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('关闭')}</button>
        {showRetry && <button type="button" className="btn" disabled={busy || !!retryBlocker}
          aria-describedby={retryBlocker ? retryReasonId : undefined} onClick={retry}>{t('重试节点')}</button>}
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
  const pressedOutside = useRef(false);
  const { presence, value } = usePresenceValue(review);
  const dismiss = () => { if (!working.current) props.onClose(); };
  useOverlayDismiss(review !== null && presence.mounted && presence.stage !== 'out', dismiss);
  useNativeDialog(dialog, presence.mounted, review !== null);

  if (!value || !presence.mounted) return null;
  const fallbackLightDismiss = !('closedBy' in HTMLDialogElement.prototype);
  const outside = (event: React.MouseEvent<HTMLDialogElement>): boolean => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom);
  };
  return createPortal(<dialog ref={dialog} className="workflow-review-dialog mp-panel" aria-labelledby={headingId} data-overlay-root
    {...presence.spread} closedby="any" onCancel={event => { event.preventDefault(); dismiss(); }}
    onClose={event => { if (!event.currentTarget.open && review) props.onClose(); }}
    onPointerDown={fallbackLightDismiss ? event => { pressedOutside.current = event.button === 0 && outside(event); } : undefined}
    onClick={fallbackLightDismiss ? event => { if (pressedOutside.current && outside(event)) dismiss(); pressedOutside.current = false; } : undefined}>
    <ApprovalContent key={`${props.workspaceId}/${value.graph.runId}/${value.node.id}/${value.instance.attempts.at(-1)?.id ?? ''}`}
      review={value} live={review !== null} headingId={headingId} working={working} {...props} />
  </dialog>, document.body);
}
