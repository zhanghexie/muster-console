import type { SessionMeta } from '../../shared/types';
import { versionedDelivery } from '../../shared/workerDelivery';
import type { AppContext } from '../context';
import { desktopTurnGrants } from '../desktop/turnGrant';

/** Only approvals listen to this signal. It must never terminate a running process. */
export interface DeliveryAuthority {
  readonly inputId: string;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  assertCurrent(): void;
}

const generations = new WeakMap<SessionMeta, AbortController>();

/** Capture the trusted input, not deliveryRef (which also changes on evidence writes). */
export function captureDeliveryAuthority(ctx: AppContext, row?: SessionMeta): DeliveryAuthority | undefined {
  const d = versionedDelivery(row);
  if (!row || !d || !d.requirementsRef && !d.origin.remote) return;
  const { id, workspaceId } = row;
  const { assignmentId, round, requirementsRef } = d;
  const { inputId, schedulerSessionId, remote, remoteScope } = d.origin;
  const suspended = d.operation?.kind === 'amend';
  let controller = generations.get(row);
  if (!controller) {
    controller = new AbortController();
    generations.set(row, controller);
  }
  const { signal } = controller;
  const isCurrent = () => {
    if (suspended || signal.aborted || ctx.sessions.peek(id) !== row || row.archived || row.workspaceId !== workspaceId) return false;
    const current = versionedDelivery(row);
    return !!current && current.review !== 'passed' && current.review !== 'stopped' &&
      current.operation?.kind !== 'amend' && current.assignmentId === assignmentId &&
      current.round === round && current.requirementsRef === requirementsRef && current.origin.inputId === inputId &&
      current.origin.schedulerSessionId === schedulerSessionId && current.origin.remote === remote &&
      current.origin.remoteScope === remoteScope && (!remote || !!remoteScope && !!ctx.isRemoteDeliveryAuthorized?.(remoteScope));
  };
  return { inputId, signal, isCurrent, assertCurrent() {
    if (!isCurrent()) throw new Error('stale_delivery: the original requirements no longer authorize this operation.');
  } };
}

/** Capture before the first await. A direct chat in a Worker has its own authority. */
export function guiDeliveryAuthority(ctx: AppContext, id: string, inputId: string | undefined, handover: boolean) {
  const row = ctx.sessions.peek?.(id);
  const d = versionedDelivery(row);
  if (!d || !inputId || (d.origin.inputId !== inputId && d.origin.wakeId !== inputId &&
      !(handover && d.execution?.round === d.round && d.execution.requirementsRef === d.requirementsRef))) return;
  return captureDeliveryAuthority(ctx, row);
}

/** Shell calls from an active GUI session must inherit its turn, including unbound direct chat. */
export function workerRequestAuthority(ctx: AppContext, row?: SessionMeta): DeliveryAuthority | undefined {
  const active = row && ctx.agentSessions?.entries?.get(row.id);
  return active?.busy ? active.deliveryAuthority : captureDeliveryAuthority(ctx, row);
}

export function approvalSignal(authority?: DeliveryAuthority, signal?: AbortSignal): AbortSignal | undefined {
  if (!authority) return signal;
  return signal ? AbortSignal.any([authority.signal, signal]) : authority.signal;
}

/** Called immediately after the durable amendment reservation, before releasing the new instruction. */
export function invalidateDeliveryAuthority(ctx: AppContext, row: SessionMeta): void {
  const previous = generations.get(row);
  generations.delete(row);
  previous?.abort();
  const entry = ctx.agentSessions?.entries?.get(row.id);
  if (!entry?.busy || entry.deliveryAuthority) desktopTurnGrants.nextUserMessage(row.id);
  const plan = entry?.planDeliveryGrant;
  if (entry && plan && !plan.authority.isCurrent()) {
    entry.planAllowedPrompts = entry.planAllowedPrompts.filter(prompt => !plan.prompts.has(prompt));
    if (entry.planApprovedFeedback === plan.feedback) entry.planApprovedFeedback = null;
    entry.planDeliveryGrant = undefined;
  }
}
