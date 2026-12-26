import { randomUUID } from 'node:crypto';
import type { AppContext } from '../context';
import type { SessionMeta } from '../../shared/types';
import type { AgentMessageLedgerEntry, AgentMessageMeta } from '../../shared/agentMessage';
import type { DeliveryCandidate, VersionedDelivery, WorkerDeliveryTurn } from '../../shared/workerDelivery';
import { versionedDelivery } from '../../shared/workerDelivery';
import { currentToolInvocation } from '../runtimeKernel/toolInvocation';
import { serialOperation } from '../runtimeKernel/semanticOperations';
import { runOutsideAgentScope } from '../agent/agentScope';
import { readAgentMessageEntry, readAgentMessageBody, mailboxEntries } from '../metaAgent/messageStore';
import { agentMailIdForKey, deliverAgentMessage } from '../messages/deliver';
import { deliveryDigest, readRequirements, requirementBrief } from './deliveryRequirements';
import { checkDelivery } from './deliveryChecks';
import { measureBlocked, measuringDelivery } from './deliveryDiagnostics';
import { closed, deliveryBusy, sourceAuthorized } from './deliveryPolicy';
import { completionNoticePrefix } from './deliveryNotice';

class ConflictingReceipt extends Error {}

export function revise(d: VersionedDelivery, patch: Partial<VersionedDelivery>): VersionedDelivery {
  return { ...d, lastDecision: undefined, verification: undefined, ...patch, revision: d.revision + 1, deliveryRef: randomUUID() };
}

export function expectDelivery(row: SessionMeta, ref: string | undefined, operation?: string): VersionedDelivery {
  const d = versionedDelivery(row);
  if (!ref) throw new Error('delivery_ref_required: read this Worker with host.sessions.observe.');
  if (!d || d.deliveryRef !== ref || row.archived || row.hidden || closed(d)) throw new Error('stale_delivery: refresh the current Worker delivery.');
  if (d.operation && d.operation.id !== operation) throw new Error('outcome_unknown: inspect the outstanding operation before retrying.');
  return d;
}

export function sourceCandidates(candidate?: DeliveryCandidate[]) {
  return candidate?.map(c => [c.repository, c.sourceCommit]);
}

export function receiptKey(d: VersionedDelivery): string {
  // A refresh or decision rotates deliveryRef without starting new work. An
  // amendment can keep the same round while changing the required evidence.
  return 'worker-completion:v2:' + deliveryDigest([d.assignmentId, d.round, d.requirementsRef, d.execution?.turnId]);
}

function legacyReceiptKey(d: VersionedDelivery): string {
  return `worker-completion:${d.assignmentId}:${d.round}`;
}

function recipient(ws: string) { return `orchestrator:${ws}`; }

/** One lane per ordinary Worker. Legacy and workflow receipts keep their existing identity. */
export class DeliveryRounds {
  private readonly lanes = new Map<string, Promise<unknown>>();
  private stopped = false;

  constructor(readonly ctx: AppContext) {}

  run<T>(id: string, action: () => Promise<T>) {
    if (this.stopped) return Promise.reject(new Error('Worker delivery is stopping.'));
    const job = serialOperation(this.lanes, id, action);
    if (measuringDelivery()) void job.catch(measureBlocked);
    return job;
  }

  async drain(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.lanes.values()]);
  }

  /** Only the user stop action closes a bound execution. A queue interruption can still resume. */
  async cancelExecution(id: string): Promise<void> {
    const d = versionedDelivery(this.ctx.sessions.peek(id));
    const active = this.ctx.agentSessions?.entries?.get(id);
    const execution = d?.execution;
    if (!d || !execution || closed(d) || d.operation || !active?.busy ||
        active.activeExecutionTurnId !== execution.turnId || active.assistant?.id !== execution.replyId) return;
    await this.run(id, async () => {
      const row = this.ctx.sessions.peek(id);
      const current = versionedDelivery(row);
      if (!row || !current || row.archived || closed(current) || current.operation ||
          current.execution?.turnId !== execution.turnId || current.execution.replyId !== execution.replyId) return;
      await this.ctx.sessions.commitDelivery(row, current, revise(current, { review: 'stopped', judgments: undefined,
        turn: { messageId: execution.replyId, status: 'cancelled', finishedAt: Date.now() } }));
    });
  }

  row(id: string): SessionMeta {
    const row = this.ctx.sessions.peek(id);
    if (!row || row.archived || row.hidden || !row.workspaceId || !versionedDelivery(row)) throw new Error('stale_delivery');
    return row;
  }

  track(id: string, event: string, action: (row: SessionMeta, d: VersionedDelivery) => Promise<void>): void {
    if (this.stopped) return;
    void this.run(id, async () => {
      const row = this.ctx.sessions.peek(id);
      const d = versionedDelivery(row);
      if (!row || !d || row.archived || closed(d)) return;
      await action(row, d);
    }).catch(error => console.error('[worker-delivery]', event, id, error));
  }

  /** A mailbox notification is only a carrier. Bind it to its actual stored input before dispatch. */
  async bindWake(id: string, wakeId: string, messages: readonly string[]): Promise<void> {
    const d = versionedDelivery(this.ctx.sessions.peek(id));
    if (!d || messages.length !== 1 || messages[0] !== d.origin.inputId) return;
    await this.run(id, async () => {
      const row = this.row(id);
      const current = versionedDelivery(row)!;
      if (closed(current) || current.operation || current.origin.inputId !== d.origin.inputId) throw new Error('stale_delivery');
      if (current.origin.wakeId === wakeId) return;
      await this.ctx.sessions.commitDelivery(row, current, { ...current, origin: { ...current.origin, wakeId } });
    });
  }

  /** Called from the engine dispatch path, never inferred from whichever reply happens to be newest. */
  async beginGui(id: string, inputId: string | undefined, replyId: string, turnId: string, handover: boolean): Promise<string | undefined> {
    if (!inputId || !versionedDelivery(this.ctx.sessions.peek(id))) return;
    return this.run(id, async () => {
      const row = this.row(id);
      const d = versionedDelivery(row)!;
      const bound = d.origin.inputId === inputId || d.origin.wakeId === inputId;
      if (!bound && !(handover && d.execution?.round === d.round && d.execution.requirementsRef === d.requirementsRef)) return;
      if (closed(d) || d.operation) throw new Error('stale_delivery: this assignment is no longer available.');
      const currentRequirements = () => {
        if (!sourceAuthorized(this.ctx, d))
          throw new Error('The original messaging authorization is unavailable.');
        return readRequirements(this.ctx, row.workspaceId!, d);
      };
      if (d.execution?.turnId === turnId && d.execution.replyId === replyId) return requirementBrief(currentRequirements());
      const execution = { turnId, replyId, inputId, round: d.round, requirementsRef: d.requirementsRef };
      let brief: string | undefined;
      await this.ctx.sessions.commitDelivery(row, d, revise(d, { execution, turn: undefined, linked: undefined, rechecked: undefined,
        noticeId: undefined, noticeStoredAt: undefined, noticeIssue: undefined,
        mail: undefined, request: undefined, evidenceRequirementsRef: undefined, judgments: undefined,
        declaration: undefined, checks: undefined, candidate: undefined, review: 'working' }), {
        validate: () => { brief = requirementBrief(currentRequirements()); }
      });
      return brief;
    });
  }

  declare(row: SessionMeta, value: 'done' | 'needs_you'): void {
    const current = versionedDelivery(row);
    if (!current || row.phase?.source === 'user') return;
    const gui = this.ctx.sessions.isChatRuntime(row.runtime);
    const active = this.ctx.agentSessions?.entries?.get(row.id);
    if (gui && (!current.execution || active?.busy && (active.activeExecutionTurnId !== current.execution.turnId ||
        active.assistant?.id !== current.execution.replyId))) return;
    if (gui && !active?.busy && (active?.assistant?.id ?? this.ctx.agentSessions?.observe(row.id)?.lastReply?.messageId) !== current.execution?.replyId) return;
    this.track(row.id, 'declaration', async (stored, d) => {
      if (d.round !== current.round || d.operation || d.execution?.turnId !== current.execution?.turnId ||
          d.requirementsRef !== current.requirementsRef || d.declaration?.value === value ||
          stored.phase?.value !== value || stored.phase.source === 'user') return;
      await this.updateEvidence(stored, d, { declaration: { value, executionId: d.execution?.turnId } });
    });
  }

  settle(id: string, turn: WorkerDeliveryTurn): void {
    this.track(id, 'turn', async (row, d) => {
      if (!d.execution || d.execution.replyId !== turn.messageId || d.operation || row.eventWriteFault ||
          d.execution.requirementsRef !== d.requirementsRef || d.execution.round !== d.round) return;
      if (d.turn?.messageId === turn.messageId && d.turn?.status === turn.status) return;
      await this.updateEvidence(row, d, { turn, evidenceRequirementsRef: d.execution.requirementsRef });
    });
  }

  /** Explicit replies win over a current execution. A late M1 reply must never be relabelled R2. */
  identify(row: SessionMeta, d: VersionedDelivery, replyTo?: string, deliveryRef?: string): AgentMessageMeta | undefined {
    if (deliveryRef !== undefined && deliveryRef !== d.deliveryRef) throw new Error('stale_delivery');
    const gui = this.ctx.sessions.isChatRuntime(row.runtime);
    const active = gui && this.ctx.agentSessions?.entries?.get(row.id);
    const invoking = currentToolInvocation();
    const sameExecution = !!d.execution && (!invoking?.turnId || invoking.turnId === d.execution.turnId) &&
      (!active || !active.busy || active.activeExecutionTurnId === d.execution.turnId && active.assistant?.id === d.execution.replyId);
    if (replyTo) {
      const original = readAgentMessageEntry(row.workspaceId!, replyTo);
      if (original?.to === row.id && original.meta?.deliveryRound &&
          [recipient(row.workspaceId!), 'human', 'host'].includes(original.from)) {
        const current = d.origin.inputId === replyTo && original.meta.deliveryRound === d.round && original.meta.deliveryRequirementsRef === d.requirementsRef;
        if (gui && current && !sameExecution) return;
        return { deliveryRound: original.meta.deliveryRound, deliveryRequirementsRef: original.meta.deliveryRequirementsRef,
          ...(gui && current ? { deliveryExecutionId: d.execution!.turnId } : {}) };
      }
      return;
    }
    if (gui) {
      if (!d.execution || !sameExecution || !active || !active.busy) return;
      return { deliveryRound: d.execution.round, deliveryRequirementsRef: d.execution.requirementsRef,
        deliveryExecutionId: d.execution.turnId };
    }
    if (deliveryRef && deliveryRef === d.deliveryRef) return { deliveryRound: d.round, deliveryRequirementsRef: d.requirementsRef };
    return;
  }

  fold(row: SessionMeta, d: VersionedDelivery, meta?: AgentMessageMeta): boolean {
    if (!meta?.deliveryRound) return false;
    if (meta.deliveryRound !== d.round || meta.deliveryRequirementsRef !== d.requirementsRef ||
        meta.deliveryExecutionId !== d.execution?.turnId || closed(d)) return true;
    return !!d.mail || !!d.request || !!this.noticeSaved(row, d) || !!this.storedEvidence(row, d).length;
  }

  private noticeSaved(row: SessionMeta, d: VersionedDelivery) {
    const ws = row.workspaceId!;
    const read = (key: string) => readAgentMessageEntry(ws, agentMailIdForKey('host', recipient(ws), key));
    const fresh = read(receiptKey(d));
    const saved = fresh ?? read(legacyReceiptKey(d));
    if (!saved) return;
    const meta = saved.meta;
    if (saved.from !== 'host' || saved.to !== recipient(ws) || saved.receipt !== 'stored' || saved.kind !== 'notice' ||
        meta?.deliveryRound !== d.round || meta.deliveryScope !== (d.origin.remoteScope ?? 'local'))
      throw new ConflictingReceipt('outcome_unknown: conflicting delivery receipt.');
    // Upgrade an old key only when the stored notice describes this exact input and reply.
    if (meta.deliveryRequirementsRef !== d.requirementsRef || (fresh
        ? meta.deliveryExecutionId !== d.execution?.turnId || meta.deliveryWorkerId !== row.id
        : !readAgentMessageBody('', ws, saved).startsWith(
          completionNoticePrefix(row.id, d)))) {
      if (fresh) throw new ConflictingReceipt('outcome_unknown: conflicting delivery version.');
      return;
    }
    return saved;
  }

  private storedEvidence(row: SessionMeta, d: VersionedDelivery) {
    const ws = row.workspaceId!;
    return mailboxEntries(ws, { sender: row.id, recipient: recipient(ws), deliveryRound: d.round,
      deliveryScope: d.origin.remoteScope ?? 'local' }).filter(m => m.receipt === 'stored' &&
      m.meta?.deliveryRequirementsRef === d.requirementsRef && m.meta?.deliveryExecutionId === d.execution?.turnId &&
      (m.kind === 'handoff' || m.kind === 'ask' && m.meta?.intent === 'integrate')).reverse();
  }

  async savedEvidence(row: SessionMeta, msg: AgentMessageLedgerEntry, retry = false): Promise<void> {
    const d = versionedDelivery(row);
    if (!d || closed(d) || row.archived || msg.from !== row.id || msg.to !== recipient(row.workspaceId!) ||
        msg.receipt !== 'stored' || msg.meta?.deliveryRound !== d.round || msg.meta.deliveryRequirementsRef !== d.requirementsRef ||
        msg.meta.deliveryExecutionId !== d.execution?.turnId || msg.meta.deliveryScope !== (d.origin.remoteScope ?? 'local')) return;
    const field = msg.kind === 'handoff' ? 'mail' : msg.kind === 'ask' && msg.meta.intent === 'integrate' ? 'request' : undefined;
    if (!field || d[field]?.messageId === msg.id) return;
    if (retry && this.storedEvidence(row, d).find(m => m.kind === msg.kind)?.id !== msg.id) return;
    const previous = d[field] && readAgentMessageEntry(row.workspaceId!, d[field].messageId);
    if (field === 'mail' && previous && previous.subject === msg.subject &&
        readAgentMessageBody('', row.workspaceId!, previous) === readAgentMessageBody('', row.workspaceId!, msg)) return;
    if (d.operation) throw new Error('outcome_unknown: cannot replace evidence during an operation');
    const evidence = { messageId: msg.id, mailboxWorkspaceId: row.workspaceId!, storedAt: msg.ts };
    await this.updateEvidence(row, d, { [field]: evidence, noticeIssue: undefined, evidenceRequirementsRef: msg.meta.deliveryRequirementsRef });
  }

  private async updateEvidence(row: SessionMeta, d: VersionedDelivery, patch: Partial<VersionedDelivery>) {
    let next = revise(d, { ...patch, judgments: undefined });
    const declared = next.declaration && next.declaration.executionId === next.execution?.turnId && next.turn?.status === 'completed';
    if (next.mail || next.request || declared) {
      next.review = 'pending';
      next = await this.collect(row, next);
    }
    await this.ctx.sessions.commitDelivery(row, d, next, { deferred: false });
    await this.notify(row, next);
  }

  async collect(row: SessionMeta, d: VersionedDelivery, options: { target?: string; snapshots?: Array<() => void> } = {}): Promise<VersionedDelivery> {
    const { target, snapshots } = options;
    if (this.ctx.sessions.isChatRuntime(row.runtime) ? d.execution && !d.turn && !d.linked : row.lifecycle === 'working') return d;
    let candidate: DeliveryCandidate[] | undefined;
    if (row.worktreePath && row.worktreeBranch) {
      try { candidate = await this.ctx.sessions.deliveryCandidates(row, target); }
      catch (error) {
        if (target || String(error).includes('stale_delivery')) throw error;
        if (!String(error).includes('evidence_missing')) console.warn('[worker-delivery] candidate unavailable', row.id, error);
      }
    }
    try {
      const requirements = readRequirements(this.ctx, row.workspaceId!, d);
      const checks = await checkDelivery(this.ctx, row, d, requirements, candidate, { snapshots });
      return { ...d, candidate, checks };
    } catch {
      return { ...d, candidate, checks: [{ id: 'source', status: 'unchecked', required: true, reason: 'source-unavailable' }] };
    }
  }

  /** Checking files may invalidate evidence but never issues a verdict or changes the Worker's phase. */
  async refresh(row: SessionMeta, d: VersionedDelivery, validate?: () => void, target?: string) {
    const snapshots: Array<() => void> = [];
    const fresh = await this.collect(row, d, { target, snapshots });
    const key = (v: VersionedDelivery) => JSON.stringify([sourceCandidates(v.candidate), v.checks ?? []]);
    if (key(d) === key(fresh)) return { current: d, candidate: fresh.candidate, snapshots };
    const current = revise(fresh, { review: 'pending', judgments: undefined });
    await this.ctx.sessions.commitDelivery(row, d, current, { validate, deferred: false });
    return { current, candidate: fresh.candidate, snapshots };
  }

  private async notify(row: SessionMeta, d: VersionedDelivery) {
    if (this.stopped || d.review !== 'pending' || d.operation || d.mail || d.request || d.rechecked ||
        !sourceAuthorized(this.ctx, d) ||
        row.archived || row.meta?.workerCompletionNotice !== 'enabled' || row.phase?.value !== 'done' ||
        row.phase.source === 'user' || d.declaration?.value !== 'done' || !d.execution ||
        d.declaration.executionId !== d.execution.turnId || d.turn?.status !== 'completed' ||
        d.turn.messageId !== d.execution.replyId) return;
    const ws = row.workspaceId!;
    if (d.noticeStoredAt && !d.noticeIssue && d.noticeId === agentMailIdForKey('host', recipient(ws), receiptKey(d))) return;
    let notice: AgentMessageLedgerEntry | undefined;
    try {
      // The mailbox may have committed before the registry. Never issue a second wake for it.
      notice = this.noticeSaved(row, d);
      if (!notice) {
        const formal = this.storedEvidence(row, d)[0];
        if (formal) return this.savedEvidence(row, formal);
        await runOutsideAgentScope(() => deliverAgentMessage(this.ctx, {
          from: 'host', to: recipient(ws), workspaceId: ws,
          subject: 'Worker 交付回执',
          text: completionNoticePrefix(row.id, d) + '请用 host.sessions.observe 查看本版证据。',
          meta: { deliveryRound: d.round, deliveryRequirementsRef: d.requirementsRef, deliveryWorkerId: row.id,
            deliveryExecutionId: d.execution!.turnId, deliveryScope: d.origin.remoteScope ?? 'local' },
          idempotencyKey: receiptKey(d)
        }));
        notice = this.noticeSaved(row, d);
        if (!notice) throw new Error('outcome_unknown: missing delivery receipt.');
      }
    } catch (error) {
      if (versionedDelivery(row) === d) {
        const issue = error instanceof ConflictingReceipt ? 'mismatch' : 'unconfirmed';
        if (d.noticeIssue !== issue) await this.ctx.sessions.commitDelivery(row, d, { ...d, noticeIssue: issue });
      }
      throw error;
    }
    if (d.noticeId !== notice.id || d.noticeStoredAt !== notice.ts || d.noticeIssue)
      await this.ctx.sessions.commitDelivery(row, d, { ...d, noticeId: notice.id, noticeStoredAt: notice.ts, noticeIssue: undefined });
  }

  async reconcile(row: SessionMeta): Promise<void> {
    const d = versionedDelivery(row);
    if (!d || closed(d) || d.operation || row.archived || !row.workspaceId || !sourceAuthorized(this.ctx, d)) return;
    const mail = this.storedEvidence(row, d);
    for (const msg of [mail.find(m => m.kind === 'handoff'), mail.find(m => m.kind === 'ask')]) {
      if (msg) await this.savedEvidence(row, msg);
    }
    const current = versionedDelivery(row)!;
    const reply = !current.turn && current.execution && this.ctx.agentSessions?.observeDeliveryReply?.(row.id, current.execution.replyId)?.reply;
    if (reply && reply.messageId === current.execution?.replyId && reply.finishedAt && reply.status !== 'unknown') {
      await this.updateEvidence(row, current, { turn: { messageId: reply.messageId, status: reply.status === 'completed' ? 'completed' :
        reply.status === 'aborted' ? 'cancelled' : 'failed',
        finishedAt: reply.finishedAt }, evidenceRequirementsRef: current.execution.requirementsRef });
      return;
    }
    // A handoff can be durable before the idle callback runs. Only backfill
    // absent results on a settled version, never rescan completed checks at boot.
    const eligible = () => !row.eventWriteFault && !deliveryBusy(this.ctx, row) && sourceAuthorized(this.ctx, current);
    if (current.review === 'pending' && !current.checks && (current.requirementsRef || row.worktreePath) &&
        current.evidenceRequirementsRef === current.requirementsRef && eligible()) {
      const { current: recovered } = await this.refresh(row, current, () => {
        if (!eligible()) throw new Error('stale_delivery: check recovery is no longer authorized.');
      });
      await this.notify(row, recovered);
    } else await this.notify(row, current);
  }
}
