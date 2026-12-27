import type { SessionMeta } from '../../shared/types';
import { parseDeliveryGoal, versionedDelivery, type VersionedDelivery } from '../../shared/workerDelivery';
import { boardNeedsReason, canReviewSession, rejectInjectText } from '../../shared/boardReview';
import { AGENT_MESSAGE_TEXT_MAX } from '../../shared/agentMessage';
import { runOutsideAgentScope } from '../agent/agentScope';
import { readAgentMessageBody, readAgentMessageEntry, stageDeliveryMail, stagedDeliveryMail, discardDeliveryMail } from '../metaAgent/messageStore';
import { agentMailIdForKey, deliverAgentMessage } from '../messages/deliver';
import { holdMailboxWake } from '../messages/wake';
import { invalidateDeliveryAuthority } from './deliveryAuthority';
import { deliveryDigest, DeliverySourceUnavailable, saveRequirements, readRequirements, type RequirementInput, requirementBrief } from './deliveryRequirements';
import { expectDelivery, revise, sourceCandidates, type DeliveryRounds } from './deliveryRounds';
import { acceptance, authorizeDelivery, closed, boundedNote, deliveryBusy, hasArtifact, legacyDeliveryBase, sourceAuthorized, type DeliveryActor } from './deliveryPolicy';
import { assertNewDelegation, requirementsPaused } from './deliveryAdmission';

export interface ReturnInput {
  deliveryGoal?: import('../../shared/workerDelivery').DeliveryGoal;
  deliveryRef?: string;
  text: string;
  newDelivery?: boolean;
  requirements?: RequirementInput;
  amendment?: { requirementsRef: string; requirements: RequirementInput; recheckEvidenceId?: string };
}

interface Draft {
  goal?: import('../../shared/workerDelivery').DeliveryGoal;
  actor: DeliveryActor;
  sender: string;
  decision: 'rejected' | 'amended' | 'superseded';
  round: number;
  requirementsRef?: string;
  recheckEvidenceId?: string;
  text: string;
  note: string;
}

function returnKey(id: string) { return 'delivery-return:' + id; }

function activate(d: VersionedDelivery, draft: Draft) {
  const op = d.operation;
  if (!op?.messageId || op.stage !== 'reserved') throw new Error('outcome_unknown: missing delivery reservation.');
  return revise(d, {
    goal: draft.goal ?? (draft.decision === 'superseded' ? undefined : d.goal),
    rework: draft.decision === 'rejected' || undefined, noticeStoredAt: undefined, noticeIssue: undefined,
    round: draft.round, review: 'working', startedAt: Date.now(), operation: { ...op, stage: 'release' },
    origin: { ...d.origin, inputId: op.messageId, wakeId: undefined }, requirementsRef: draft.requirementsRef,
    execution: undefined, turn: undefined, mail: undefined, request: undefined, linked: undefined, noticeId: undefined,
    declaration: undefined, checks: undefined, judgments: undefined, candidate: undefined, evidenceRequirementsRef: undefined,
    rechecked: undefined
  });
}

/** Caller holds the delivery lane. Drafts are not visible to mail readers or wake scans. */
export class DeliveryReturn {
  constructor(private readonly rounds: DeliveryRounds) {}
  private get ctx() { return this.rounds.ctx; }

  private eligible(row: SessionMeta, d: VersionedDelivery, amendment: boolean) {
    if (!this.ctx.workspaces.list().some(ws => ws.id === row.workspaceId) || row.eventWriteFault ||
        row.archived || row.hidden || closed(d) || !sourceAuthorized(this.ctx, d) || row.launchKind === 'shell') throw new Error('stale_delivery');
    const projected = this.ctx.sessions.get(row.id) ?? row;
    const reason = boardNeedsReason(projected);
    if (!amendment && (deliveryBusy(this.ctx, row) || this.ctx.sessions.deliveryGatePending(row.id) ||
        reason && reason !== 'review' ||
        d.review === 'working' && !canReviewSession(projected))) throw new Error('evidence_missing: wait for the current delivery.');
  }

  private checkArtifact(row: SessionMeta, d: VersionedDelivery, id: string): void {
    this.eligible(row, d, false);
    const settled = d.rechecked || (this.ctx.sessions.isChatRuntime(row.runtime)
      ? d.turn?.status === 'completed' : d.mail || d.request);
    if (!settled || d.review === 'working' || d.evidenceRequirementsRef !== d.requirementsRef ||
        typeof id !== 'string' || !hasArtifact(d, id))
      throw new Error('evidence_missing: select a settled file fingerprint or source commit.');
  }

  async start(row: SessionMeta, input: ReturnInput, actor: DeliveryActor, signal?: AbortSignal) {
    const ws = row.workspaceId!;
    const existing = versionedDelivery(row);
    const legacy = !existing && input.newDelivery === true && actor === 'scheduler' ? legacyDeliveryBase(this.ctx, row) : undefined;
    if (existing) authorizeDelivery(row, actor, this.ctx);
    else if (!legacy || legacy.deliveryRef !== input.deliveryRef) throw new Error('stale_delivery: observe a settled Worker before starting new work.');
    if ((input.newDelivery || input.amendment) && actor !== 'scheduler' || input.newDelivery && input.amendment ||
        input.newDelivery !== undefined && typeof input.newDelivery !== 'boolean' ||
        input.amendment !== undefined && (!input.amendment || typeof input.amendment !== 'object') ||
        input.requirements !== undefined && (!input.newDelivery || !input.requirements)) throw new Error('Invalid delivery request.');
    const note = boundedNote(input.text);
    if (!note) throw new Error('A concrete task or correction is required.');
    const decision = input.amendment ? 'amended' : input.newDelivery ? 'superseded' : 'rejected';
    const goal = parseDeliveryGoal(input.deliveryGoal, !!row.worktreePath);
    if (goal && decision === 'rejected') throw new Error('Changing deliveryGoal requires a new task or amendment.');
    const fingerprint = deliveryDigest([ws, row.id, actor, decision, input.deliveryRef, note, input.requirements, input.amendment,
      ...(goal ? [goal] : [])]);
    const id = deliveryDigest(['return-v1', fingerprint]);
    let d = existing ?? legacy!;
    const result = () => {
      const receipt = versionedDelivery(row)?.lastOperation;
      if (!receipt || receipt.id !== id || !receipt.messageId || !receipt.deliveryRef)
        throw new Error('outcome_unknown: inspect this delivery.');
      return { ok: true as const, decision, sessionId: row.id, target: row.id, mailboxWorkspaceId: ws,
        messageStored: true, stored: true, receipt: 'stored' as const, messageId: receipt.messageId,
        newDelivery: decision !== 'amended', round: receipt.round, deliveryRef: receipt.deliveryRef,
        requirementsRef: receipt.requirementsRef };
    };
    if (d.lastOperation?.id === id && d.lastOperation.fingerprint === fingerprint) return result();
    if (d.operation?.id === id && d.operation.fingerprint === fingerprint) {
      await this.recover(row);
      d = versionedDelivery(row)!;
      if (d.lastOperation?.id === id) return result();
    }
    if (!legacy) d = expectDelivery(row, input.deliveryRef);
    if (input.newDelivery) assertNewDelegation();
    if (input.newDelivery && input.requirements && requirementsPaused()) throw new Error('delivery_paused: new structured requirements are paused.');
    this.eligible(row, d, !!input.amendment);
    if (input.amendment && (!d.requirementsRef || input.amendment.requirementsRef !== d.requirementsRef ||
        Object.keys(input.amendment).some(k => !['requirements', 'requirementsRef', 'recheckEvidenceId'].includes(k)) ||
        !input.amendment.requirements)) throw new Error('stale_delivery: explicit prior requirements and replacement required.');
    const recheckEvidenceId = input.amendment?.recheckEvidenceId;
    if (recheckEvidenceId !== undefined) this.checkArtifact(row, d, recheckEvidenceId);
    const replacement = input.amendment?.requirements ?? input.requirements;
    const q = replacement ? saveRequirements(this.ctx, ws, d.origin.requestId, replacement, d) : readRequirements(this.ctx, ws, d);
    const sender = actor === 'human' ? 'human' : `orchestrator:${ws}`;
    const messageId = agentMailIdForKey(sender, row.id, returnKey(id));
    const text = [decision === 'rejected' ? rejectInjectText(note) : note,
      input.amendment ? 'The previous requirements are superseded. Use only the following version.' : '',
      !this.ctx.sessions.isChatRuntime(row.runtime) || input.amendment ? requirementBrief(q) : ''].filter(Boolean).join('\n\n');
    if (text.length > AGENT_MESSAGE_TEXT_MAX) throw new Error('Delivery correction exceeds mailbox capacity.');
    const draft: Draft = { sender, actor, decision, goal, round: d.round + (input.amendment ? 0 : 1), requirementsRef: q?.ref,
      recheckEvidenceId, text, note };
    const json = JSON.stringify(draft);
    const reserved: VersionedDelivery = { ...d, operation: { id, fingerprint, expected: d.deliveryRef,
      kind: input.amendment ? 'amend' : 'return', stage: 'reserved', messageId, draftDigest: deliveryDigest(json) } };
    const validate = () => {
      signal?.throwIfAborted();
      if (legacy) {
        if (legacyDeliveryBase(this.ctx, row)?.deliveryRef !== legacy.deliveryRef) throw new Error('stale_delivery');
      } else authorizeDelivery(row, actor, this.ctx);
      this.eligible(row, d, !!input.amendment);
    };
    if (legacy) {
      // No visible transition until both a private draft and its first version are durable.
      // An interrupted pre-commit draft carries no authority and is discarded on startup.
      validate();
      const next = activate(reserved, draft);
      await stageDeliveryMail(ws, row.id, id, json);
      try {
        await this.ctx.sessions.commitDelivery(row, undefined, next, { reset: true,
          record: acceptance(legacy, actor, 'superseded', note, { round: undefined, operationId: id }),
          validate: () => { validate(); readRequirements(this.ctx, ws, next); }
        });
      } catch (error) {
        if (versionedDelivery(row)?.operation?.id !== id) await discardDeliveryMail(ws, row.id, id);
        throw error;
      }
      invalidateDeliveryAuthority(this.ctx, row);
      await this.recover(row);
      return result();
    }
    await this.ctx.sessions.commitDelivery(row, d, reserved, { validate });
    if (input.amendment || d.requirementsRef !== q?.ref) invalidateDeliveryAuthority(this.ctx, row);
    try {
      await stageDeliveryMail(ws, row.id, id, json);
    } catch (error) {
      if (stagedDeliveryMail(ws, row.id, id) === undefined) await this.ctx.sessions.commitDelivery(row, reserved, d);
      throw error;
    }
    await this.recover(row, validate);
    return result();
  }

  async recover(row: SessionMeta, validate?: () => void): Promise<void> {
    let d = versionedDelivery(row)!;
    const op = d.operation;
    const ws = row.workspaceId!;
    if (!op || op.kind === 'integrate' || closed(d)) return;
    const json = stagedDeliveryMail(ws, row.id, op.id);
    if (json === undefined && op.stage === 'reserved') {
      await this.ctx.sessions.commitDelivery(row, d, { ...d, operation: undefined });
      return;
    }
    if (!json || op.draftDigest !== deliveryDigest(json)) throw new Error('outcome_unknown: draft missing or changed');
    const draft: Draft = JSON.parse(json);
    const key = returnKey(op.id);
    if (!op.messageId || op.messageId !== agentMailIdForKey(draft.sender, row.id, key) ||
        draft.sender !== (draft.actor === 'human' ? 'human' : `orchestrator:${ws}`)) throw new Error('outcome_unknown: invalid delivery draft.');
    const unhold = holdMailboxWake(this.ctx, row.id, ws);
    try {
      if (op.stage === 'reserved') {
        const artifact = draft.recheckEvidenceId;
        const snapshots: Array<() => void> = [];
        let next = activate(d, draft);
        const check = () => {
          validate?.();
          this.eligible(row, d, op.kind === 'amend');
          if (artifact) this.checkArtifact(row, d, artifact);
          if (d.deliveryRef !== op.expected || draft.round !== d.round + (op.kind === 'amend' ? 0 : 1)) throw new Error('stale_delivery');
          readRequirements(this.ctx, ws, next);
          for (const validateSnapshot of snapshots) validateSnapshot();
        };
        try {
          check();
          if (artifact) {
            // Preserve the old identity in the record. Never create a successful turn or receipt under the new Q.
            next = await this.rounds.collect(row, { ...next, review: 'pending', evidenceRequirementsRef: draft.requirementsRef,
              rechecked: { evidenceId: artifact, requirementsRef: d.requirementsRef!, deliveryRef: d.deliveryRef } }, { snapshots });
            if (!hasArtifact(next, artifact) || JSON.stringify(sourceCandidates(d.candidate)) !== JSON.stringify(sourceCandidates(next.candidate)))
              throw new Error('stale_delivery: the selected artifact changed or is outside the amended requirements.');
          }
        }
        catch (error) {
          // Nothing has been released. A stopped or ineligible target cannot be revived by recovery.
          if (!(error instanceof DeliverySourceUnavailable) && sourceAuthorized(this.ctx, d) &&
              !row.archived && versionedDelivery(row) === d) {
            await this.ctx.sessions.commitDelivery(row, d, { ...d, operation: undefined });
            await discardDeliveryMail(ws, row.id, op.id);
          }
          throw error;
        }
        await this.ctx.sessions.commitDelivery(row, d, next, { reset: !artifact, deferred: false, validate: check,
          record: acceptance(d, draft.actor, draft.decision, draft.note, { operationId: op.id }) });
        d = next;
      }
      const assertCurrent = () => {
        if (versionedDelivery(row) !== d || d.operation?.stage !== 'release' || d.origin.inputId !== op.messageId || !sourceAuthorized(this.ctx, d) ||
            this.rounds.row(row.id) !== row || row.workspaceId !== ws || closed(d) || !this.ctx.workspaces.list().some(w => w.id === ws))
          throw new Error('stale_delivery');
        readRequirements(this.ctx, ws, d);
      };
      assertCurrent();
      if (!readAgentMessageEntry(ws, op.messageId)) {
        await runOutsideAgentScope(() => deliverAgentMessage(this.ctx, {
          from: draft.sender, to: row.id, workspaceId: ws, text: draft.text, idempotencyKey: key, validate: assertCurrent,
          meta: { deliveryRound: d.round, deliveryRequirementsRef: d.requirementsRef, ...(d.rechecked ? { digest: true } : {}) }
        }));
      }
      const saved = readAgentMessageEntry(ws, op.messageId);
      if (!saved || saved.receipt !== 'stored' || saved.from !== draft.sender || saved.to !== row.id ||
          saved.meta?.deliveryRound !== d.round || saved.meta.deliveryRequirementsRef !== d.requirementsRef ||
          readAgentMessageBody('', ws, saved) !== draft.text.trim()) throw new Error('outcome_unknown: delivery receipt mismatch');
      await this.ctx.sessions.commitDelivery(row, d, { ...d, operation: undefined,
        lastOperation: { id: op.id, kind: op.kind, fingerprint: op.fingerprint, expected: op.expected, messageId: op.messageId,
          deliveryRef: d.deliveryRef, round: d.round, requirementsRef: d.requirementsRef } }, { validate: assertCurrent });
      await discardDeliveryMail(ws, row.id, op.id).catch(error => console.error('[delivery] draft cleanup failed', op.id, error));
    } finally { unhold(); }
  }
}
