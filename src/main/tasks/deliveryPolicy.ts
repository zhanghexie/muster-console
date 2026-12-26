import type { SessionMeta } from '../../shared/types';
import type { AcceptanceRecord } from '../../shared/boardReview';
import { boardNeedsReason, canCompleteAndArchiveSession } from '../../shared/boardReview';
import { hasRedGate } from '../../shared/dimensionGates';
import { currentWorkerDelivery, workerDeliveryAssignmentId, versionedDelivery, type VersionedDelivery, type DeliveryJudgment } from '../../shared/workerDelivery';
import type { AppContext } from '../context';
import { currentAgentSessionId, currentAgentWorkspaceId, isSchedulerInvocation } from '../agent/agentScope';
import { currentDeliveryTurn, deliveryDigest } from '../agent/orchestrator/deliveryOrigin';
import { taskWorktreeOwnership } from '../git/worktreeTaskOperation';
import { currentToolInvocation } from '../runtimeKernel/toolInvocation';
import { redactCredentialShapes } from '../memory/redact';

export type DeliveryActor = 'scheduler' | 'human';
export function closed(d: VersionedDelivery): boolean { return d.review === 'passed' || d.review === 'stopped'; }

/** A legacy letter cannot prove a branch or an IM grant. Only a fresh local scheduler
 * request may start R1. This comparison value is never published as a prior round. */
export function legacyDeliveryBase(ctx: AppContext, row: SessionMeta): VersionedDelivery | undefined {
  const ws = row.workspaceId;
  if (!ws || currentAgentSessionId() || !isSchedulerInvocation() || currentAgentWorkspaceId() !== ws ||
      row.hidden || row.archived || row.parentSessionId || row.expertFriend || row.retainedWorktreeOnly ||
      row.launchKind === 'shell' || row.meta?.workflowRunId || row.meta?.workflowGraphRunId ||
      row.meta?.deliveryRemote || row.meta?.deliveryRemoteScope || row.eventWriteFault ||
      workerDeliveryAssignmentId(row) !== `worker:${row.id}`) return;
  const turn = currentDeliveryTurn(ws);
  const prior = currentWorkerDelivery(row);
  if (!turn?.schedulerSessionId || turn.remote || currentToolInvocation()?.remote ||
      row.meta?.deliveryBranch && row.meta.deliveryBranch !== turn.schedulerSessionId ||
      row.workerDelivery && (!prior || Object.keys(prior).some(key => !['assignmentId', 'turn', 'mail'].includes(key))) ||
      !canCompleteAndArchiveSession(ctx.sessions.get(row.id) ?? row) ||
      deliveryBusy(ctx, row) || ctx.sessions.deliveryGatePending(row.id)) return;
  const ref = deliveryDigest(['legacy-start-v1', ws, row.id, row.createdAt, row.meta?.creationKey,
    row.meta?.workerCompletionNotice, turn.schedulerSessionId, row.phase, prior, row.acceptanceLog, taskWorktreeOwnership(row)]);
  return { ...prior, assignmentId: `worker:${row.id}`, round: 0, revision: 0, review: 'pending', deliveryRef: ref,
    origin: { schedulerSessionId: turn.schedulerSessionId, requestId: 'legacy:' + ref, inputId: '' } };
}

export function sourceAuthorized(ctx: AppContext, d: VersionedDelivery): boolean {
  return !d.origin.remote || !!d.origin.remoteScope && ctx.isRemoteDeliveryAuthorized?.(d.origin.remoteScope) === true;
}

export function ownsDelivery(row: SessionMeta, ctx: AppContext): boolean {
  if (!row.workspaceId || currentAgentSessionId() || !isSchedulerInvocation() || currentAgentWorkspaceId() !== row.workspaceId) return false;
  const d = versionedDelivery(row);
  if (!d || !sourceAuthorized(ctx, d)) return false;
  const origin = d.origin;
  const turn = currentDeliveryTurn(row.workspaceId) ?? currentToolInvocation();
  return !!origin && (!origin.schedulerSessionId || turn?.schedulerSessionId === origin.schedulerSessionId) &&
    !!origin.remote === !!turn?.remote && (!origin.remote || !!origin.remoteScope && origin.remoteScope === turn?.remoteScope);
}

export function authorizeDelivery(row: SessionMeta, actor: DeliveryActor, ctx: AppContext): void {
  if (actor === 'scheduler' ? !ownsDelivery(row, ctx) : !!currentAgentSessionId() || isSchedulerInvocation())
    throw new Error('Delivery requires the originating scheduler or a human review.');
}

export function boundedNote(note?: string): string | undefined {
  if (note === undefined) return;
  if (typeof note !== 'string' || note.length > 2000 || note.includes('\0') || redactCredentialShapes(note).hits.length)
    throw new Error('A short review note without secrets is required.');
  return note.trim() || undefined;
}

export function evidenceIds(d: VersionedDelivery): string[] {
  return [d.turn?.messageId, d.mail?.messageId, d.request?.messageId, ...d.candidate?.map(c => c.sourceCommit) ?? [],
    ...d.checks?.flatMap(c => c.fingerprint && c.status === 'pass' ? [c.fingerprint] : []) ?? []]
    .filter((v): v is string => !!v);
}

export function hasArtifact(d: VersionedDelivery, id: string): boolean {
  return !!d.candidate?.some(c => c.sourceCommit === id) ||
    !!d.checks?.some(c => (c.basis === 'commit' || c.basis === 'snapshot') && c.fingerprint === id);
}

export function acceptance(d: VersionedDelivery, actor: DeliveryActor, decision: AcceptanceRecord['decision'],
  note?: string, extra?: Partial<AcceptanceRecord>): AcceptanceRecord {
  return { at: Date.now(), decision, actor, round: d.round, deliveryRef: d.deliveryRef,
    requirementsRef: d.requirementsRef, evidence: evidenceIds(d),
    note: note && redactCredentialShapes(note).text.slice(0, 2600), ...extra,
    ...(extra?.warnings && { warnings: extra.warnings.map(w => redactCredentialShapes(w.split(/\r?\n/, 1)[0]).text.slice(0, 400)) }) };
}

/** An idle CLI is necessary for a verdict, but never sufficient evidence. */
export function deliveryBusy(ctx: AppContext, row: SessionMeta): boolean {
  return !!ctx.agentSessions?.isBusy(row.id) || row.lifecycle === 'working' ||
    !ctx.sessions.isChatRuntime(row.runtime) && row.lifecycle !== 'idle' && row.lifecycle !== 'exited' ||
    !!ctx.sessions.archiveExecutionIds?.(row.id).length;
}

export function evidenceBlock(ctx: AppContext, row: SessionMeta, d: VersionedDelivery, skipGate = false): string | undefined {
  if (row.hidden || row.archived || closed(d) || d.operation) return 'closed-or-reserved';
  if (row.eventWriteFault || ctx.sessions.deliveryGatePending(row.id)) return 'host-pending';
  if (deliveryBusy(ctx, row)) return 'still-running';
  const reason = boardNeedsReason(ctx.sessions.get(row.id) ?? row);
  if (reason && reason !== 'review') return reason;
  if (!skipGate && hasRedGate(row.dimensionGates)) return 'dimension-gate';
  if (d.review === 'working' || d.evidenceRequirementsRef !== d.requirementsRef) return 'delivery-required';
  if (d.rechecked) {
    if (!hasArtifact(d, d.rechecked.evidenceId)) return 'artifact-changed';
  } else if (ctx.sessions.isChatRuntime(row.runtime)) {
    if (d.turn?.status !== 'completed' || !d.turn.messageId ||
        (!d.linked && (d.turn.messageId !== d.execution?.replyId || d.execution.round !== d.round ||
          d.execution.requirementsRef !== d.requirementsRef))) return 'completed-turn-required';
  } else if (!d.mail && !d.request) return 'bound-handoff-required';
  if (row.worktreePath && !d.candidate?.length) return 'candidate-unavailable';
  return d.checks?.find(c => c.required && !c.manual && c.status !== 'pass')?.reason;
}

export function requireJudgments(d: VersionedDelivery, input?: DeliveryJudgment[]): DeliveryJudgment[] {
  const rows = input ?? (d.review === 'verified' ? d.judgments : undefined) ?? [];
  if (!Array.isArray(rows) || rows.length > 12) throw new Error('Invalid delivery judgments.');
  const ids = new Set<string>();
  const evidence = evidenceIds(d);
  const judgments = rows.map(item => {
    if (!item || typeof item !== 'object' || Object.keys(item).some(k => !['id','reason','evidence'].includes(k)) ||
        !d.checks?.some(c => c.id === item.id && c.manual) || ids.has(item.id) || !evidence.includes(item.evidence) ||
        !boundedNote(item.reason) || item.reason.length > 400) throw new Error('evidence_missing: invalid judgment or evidence reference.');
    ids.add(item.id);
    return { id: item.id, reason: item.reason.trim(), evidence: item.evidence };
  });
  const missing = d.checks?.find(c => c.required && (c.manual ? !ids.has(c.id) : c.status !== 'pass'));
  if (missing) throw new Error('evidence_missing: ' + missing.id + ' ' + missing.reason);
  return judgments;
}
