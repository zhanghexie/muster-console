import { randomUUID } from 'node:crypto';
import type { SessionMeta } from '../../shared/types';
import { canCompleteAndArchiveSession, canReviewSession } from '../../shared/boardReview';
import { dimensionGateDetailText, dimensionGateOverrideNote, hasRedGate } from '../../shared/dimensionGates';
import { requiresHumanReview, versionedDelivery, type DeliveryCandidate, type DeliveryJudgment, type DeliveryRepositoryResult, type VersionedDelivery } from '../../shared/workerDelivery';
import { readAgentMessageEntry } from '../metaAgent/messageStore';
import { WorktreeIntegrationError, type IntegrateWorktreeOpts } from '../git/worktreeIntegrate';
import { deliveryDigest, readRequirements } from './deliveryRequirements';
import { expectDelivery, revise, sourceCandidates, type DeliveryRounds } from './deliveryRounds';
import { acceptance, authorizeDelivery, closed, boundedNote, deliveryBusy, evidenceBlock, evidenceIds, requireJudgments, type DeliveryActor } from './deliveryPolicy';
import { DeliveryReturn, type ReturnInput } from './deliveryReturn';
import { currentDeliveryTurn } from '../agent/orchestrator/deliveryOrigin';
import { trackVerification } from './deliveryVerification';

export interface DeliveryReviewInput {
  deliveryRef?: string;
  previewRef?: string;
  decision?: string;
  note?: string;
  skipDimensionGate?: boolean;
  judgments?: DeliveryJudgment[];
  evidenceId?: string;
}

export interface DeliveryReviewOptions {
  signal?: AbortSignal;
  initiatedBy?: 'human';
  /** Only set by the desktop archive route after its existing active session confirmation. */
  confirmed?: string[];
  markProcessed?: boolean;
}

type MergeOptions = Omit<IntegrateWorktreeOpts, 'approvedIntegration' | 'initiatedBy'>;
type Preview = { key: string; ref: string; until: number };

export class DeliveryDecisions {
  private readonly previews = new Map<string, Preview>();
  private readonly returns: DeliveryReturn;
  constructor(private readonly rounds: DeliveryRounds) { this.returns = new DeliveryReturn(rounds); }
  private get ctx() { return this.rounds.ctx; }

  private previewKey(d: VersionedDelivery, candidate: DeliveryCandidate[], actor: DeliveryActor) {
    return deliveryDigest([actor, d.assignmentId, d.deliveryRef, candidate]);
  }

  private previewRef(d: VersionedDelivery, candidate: DeliveryCandidate[], actor: DeliveryActor) {
    const key = this.previewKey(d, candidate, actor);
    for (const [ref, p] of this.previews) {
      if (p.until <= Date.now()) this.previews.delete(ref);
      else if (p.key === key) return p.ref;
    }
    if (this.previews.size >= 256) this.previews.delete(this.previews.keys().next().value!);
    const ref = randomUUID();
    this.previews.set(ref, { ref, key, until: Date.now() + 10 * 60_000 });
    return ref;
  }

  async preview(id: string, ref: string | undefined, actor: DeliveryActor, includeGit = true, target?: string) {
    return this.rounds.run(id, async () => {
      const row = this.rounds.row(id);
      authorizeDelivery(row, actor, this.ctx);
      let d = expectDelivery(row, ref);
      const validate = () => {
        authorizeDelivery(row, actor, this.ctx);
        if (this.rounds.row(id) !== row || expectDelivery(row, d.deliveryRef) !== d) throw new Error('stale_delivery');
      };
      let candidate: DeliveryCandidate[] | undefined;
      if (d.review !== 'working' && (includeGit || !row.worktreePath) && !deliveryBusy(this.ctx, row) && !row.eventWriteFault) {
        const result = await this.rounds.refresh(row, d, validate, target);
        d = result.current;
        candidate = result.candidate;
      }
      validate();
      let q: ReturnType<typeof readRequirements>;
      let block = evidenceBlock(this.ctx, row, d);
      try { q = readRequirements(this.ctx, row.workspaceId!, d); }
      catch { block = 'source-unavailable'; }
      return { ok: true as const, round: d.round, deliveryRef: d.deliveryRef, requirementsRef: d.requirementsRef,
        candidate, previewRef: candidate?.length ? this.previewRef(d, candidate, actor) : undefined,
        checks: d.checks ?? [], evidence: evidenceIds(d), block,
        criteria: q?.criteria.map(c => ({ id: c.id, kind: c.kind, description: c.description, required: c.required !== false })),
        canVerify: !block,
        canPass: !block && (actor === 'human' || !requiresHumanReview(d)) && canReviewSession(this.ctx.sessions.get(id) ?? row),
        canIntegrate: !block && !requiresHumanReview(d) && !!candidate?.length, judgments: d.judgments };
    });
  }

  async send(id: string, input: ReturnInput, signal?: AbortSignal) {
    return this.rounds.run(id, () => {
      const row = this.ctx.sessions.peek(id);
      if (!row || row.hidden || row.archived || !row.workspaceId) throw new Error('stale_delivery');
      return this.returns.start(row, input, 'scheduler', signal);
    });
  }

  preflightProcessed(row: SessionMeta, ref: string | undefined, actor: DeliveryActor) {
    authorizeDelivery(row, actor, this.ctx);
    expectDelivery(row, ref);
    if (!canCompleteAndArchiveSession(this.ctx.sessions.get(row.id) ?? row) || deliveryBusy(this.ctx, row))
      throw new Error('stale_delivery: cannot complete and archive this session.');
  }

  async review(id: string, input: DeliveryReviewInput, options: DeliveryReviewOptions = {}, mergeOptions?: MergeOptions) {
    return this.rounds.run(id, async () => {
      const actor = options.initiatedBy ?? 'scheduler';
      const row = this.ctx.sessions.peek(id);
      const current = versionedDelivery(row);
      if (!row || !current || !row.workspaceId || row.hidden) throw new Error('stale_delivery');
      authorizeDelivery(row, actor, this.ctx);
      options.signal?.throwIfAborted();
      const decision = input.decision;
      const note = boundedNote(input.note);
      const fingerprint = deliveryDigest([row.workspaceId, id, actor, decision, input.deliveryRef, input.previewRef,
        input.evidenceId, note, input.skipDimensionGate, input.judgments, mergeOptions, options.markProcessed]);
      if (!current.operation && current.lastDecision?.fingerprint === fingerprint && (closed(current) || !row.archived)) {
        const receipt = current.lastDecision;
        return { ok: true as const, replayed: true as const, sessionId: id, deliveryRef: current.deliveryRef,
          decision: receipt.decision, merged: receipt.merged === true,
          ...(receipt.merged ? { results: row.acceptanceLog?.find(r => r.operationId === current.lastOperation?.id)?.results } : {}) };
      }
      if (row.archived) throw new Error('stale_delivery');
      const passing = decision === 'passed' || decision === 'verified' || decision === 'integrate';
      const isolated = !!(row.worktreePath && row.worktreeBranch);
      if (!decision || !['passed', 'verified', 'integrate', 'rejected', 'processed', 'deferred', 'linkEvidence', 'verifying'].includes(decision) ||
          decision === 'integrate' && (!isolated || !mergeOptions) ||
          decision !== 'integrate' && !!mergeOptions || actor === 'human' && ['verified', 'linkEvidence', 'integrate', 'verifying'].includes(decision) ||
          input.previewRef !== undefined && (!isolated || !passing) || input.judgments !== undefined && !passing ||
          input.evidenceId !== undefined && decision !== 'linkEvidence' ||
          input.skipDimensionGate !== undefined && (decision !== 'passed' || typeof input.skipDimensionGate !== 'boolean') ||
          input.skipDimensionGate && !note) throw new Error('Invalid or incompatible delivery decision parameters.');
      if (decision === 'rejected') return this.returns.start(row, { deliveryRef: input.deliveryRef, text: note ?? '' }, actor, options.signal);
      const d = expectDelivery(row, input.deliveryRef);
      const live = () => this.ctx.sessions.get(id) ?? row;
      const validate = () => {
        options.signal?.throwIfAborted();
        authorizeDelivery(row, actor, this.ctx);
        if (this.rounds.row(id) !== row) throw new Error('stale_delivery');
      };
      if (decision === 'verifying') {
        const turn = currentDeliveryTurn(row.workspaceId);
        if (!turn || turn.remoteSignal?.aborted || turn.schedulerSessionId !== d.origin.schedulerSessionId)
          throw new Error('A live originating scheduler turn is required.');
        if (d.review !== 'pending' || deliveryBusy(this.ctx, row) || row.eventWriteFault)
          throw new Error('evidence_missing: no settled delivery.');
        if (d.verification?.turnId === turn.turnId && d.verification.deliveryRef === d.deliveryRef)
          return { ok: true as const, decision, sessionId: id, deliveryRef: d.deliveryRef };
        const verification = { turnId: turn.turnId, deliveryRef: d.deliveryRef, startedAt: Date.now() };
        const release = trackVerification(verification, turn, () => {
          if (versionedDelivery(row)?.verification === verification) this.ctx.sessions.broadcast();
        });
        try {
          await this.ctx.sessions.commitDelivery(row, d, { ...d, verification }, { validate: () => {
            validate();
            if (!turn.active || turn.remoteSignal?.aborted || deliveryBusy(this.ctx, row)) throw new Error('stale_delivery');
          } });
        } catch (error) { release(); throw error; }
        return { ok: true as const, decision, sessionId: id, deliveryRef: d.deliveryRef };
      }
      if (requiresHumanReview(d) && actor !== 'human' && (decision === 'passed' || decision === 'integrate'))
        throw new Error('This delivery requires a human acceptance decision.');
      if (decision === 'processed') {
        const guard = () => {
          validate();
          if (options.markProcessed && actor === 'human') {
            if (this.ctx.sessions.archiveExecutionIds(id).some(active => !options.confirmed?.includes(active)))
              throw new Error('stale_delivery: archive confirmation has changed.');
          } else if (actor === 'scheduler' && !canCompleteAndArchiveSession(live()) || deliveryBusy(this.ctx, row))
            throw new Error('stale_delivery: cannot process an active or blocked session.');
        };
        await this.ctx.sessions.commitDelivery(row, d, revise(d, { review: 'stopped', lastDecision: { fingerprint, decision } }), {
          record: acceptance(d, actor, decision, note), validate: guard, archive: true });
        return { ok: true as const, decision, sessionId: id };
      }
      if (decision === 'linkEvidence') return this.link(row, d, input.evidenceId, note, validate, fingerprint);
      if (decision === 'deferred') {
        if (d.review !== 'pending' && !canReviewSession(live())) throw new Error('evidence_missing: no pending delivery.');
        const next = revise(d, { review: 'deferred', lastDecision: { fingerprint, decision } });
        await this.ctx.sessions.commitDelivery(row, d, next, { validate,
          record: acceptance(d, actor, decision, note), deferred: canReviewSession(live()) ? true : undefined });
        return { ok: true as const, decision, sessionId: id, deliveryRef: next.deliveryRef };
      }
      if (d.review === 'working' || deliveryBusy(this.ctx, row)) throw new Error('evidence_missing: no settled delivery.');
      const fresh = await this.rounds.refresh(row, d, validate);
      if (fresh.current !== d) {
        throw new Error('stale_delivery: source or checks changed. Inspect the new delivery before deciding.');
      }
      const overrides = hasRedGate(row.dimensionGates) && input.skipDimensionGate;
      const gate = row.dimensionGates;
      const check = () => {
        validate();
        if (row.dimensionGates !== gate) throw new Error('stale_delivery: dimension gates changed.');
        const block = evidenceBlock(this.ctx, row, d, !!overrides);
        if (block) throw new Error('evidence_missing: ' + block);
        if (decision === 'passed' && !canReviewSession(live())) throw new Error('Manual review is not available.');
        readRequirements(this.ctx, row.workspaceId!, d);
      };
      check();
      const judgments = requireJudgments(d, input.judgments);
      const reviewNote = [overrides ? dimensionGateOverrideNote(dimensionGateDetailText(gate)) : undefined, note].filter(Boolean).join(' · ') || undefined;
      if (decision === 'verified' || !isolated) {
        const result = decision === 'verified' ? 'verified' as const : 'passed' as const;
        const next = revise(d, { review: result, judgments, lastDecision: { fingerprint, deliveryRef: d.deliveryRef, decision: result } });
        await this.ctx.sessions.commitDelivery(row, d, next, { validate: () => {
          check();
          for (const validateSnapshot of fresh.snapshots) validateSnapshot();
        }, archive: result === 'passed',
          record: acceptance(d, actor, result, reviewNote, { judgments, candidate: d.candidate }) });
        return { ok: true as const, decision: result, sessionId: id, merged: false as const, deliveryRef: next.deliveryRef };
      }
      const merge = await this.merge(row, d, input.previewRef, actor, judgments,
        { ...mergeOptions, acceptanceNote: reviewNote, notifyUserOnFail: actor === 'human' }, check, fingerprint, options.signal);
      this.ctx.sessions.clearDimensionGates(id);
      return { ok: true as const, decision: 'passed' as const, sessionId: id, ...merge, merged: true as const };
    });
  }

  private async link(row: SessionMeta, d: VersionedDelivery, evidenceId: string | undefined, note: string | undefined,
    validate: () => void, fingerprint: string) {
    if (!evidenceId || typeof evidenceId !== 'string' || !note || deliveryBusy(this.ctx, row)) throw new Error('evidence_missing: supply a settled evidence ID and reason.');
    const ws = row.workspaceId!;
    const start = d.startedAt ?? row.createdAt;
    let patch: Partial<VersionedDelivery>;
    const msg = readAgentMessageEntry(ws, evidenceId);
    if (msg) {
      if (msg.ts < start || msg.receipt !== 'stored' || msg.from !== row.id || msg.to !== `orchestrator:${ws}` ||
          msg.kind !== 'handoff' || msg.meta?.deliveryScope !== (d.origin.remoteScope ?? 'local') ||
          msg.meta.deliveryRound || msg.meta.deliveryRequirementsRef || msg.replyTo ||
          d.mail?.messageId === msg.id) throw new Error('evidence_missing: not an unbound handoff from this round.');
      patch = { mail: { messageId: msg.id, storedAt: msg.ts, mailboxWorkspaceId: ws } };
    } else {
      const source = this.ctx.agentSessions?.observeDeliveryReply(row.id, evidenceId);
      if (!source?.fromWorkerTask || source.reply.createdAt < start || source.reply.status !== 'completed' ||
          !source.reply.finishedAt || source.inputId !== d.origin.inputId && source.inputId !== d.origin.wakeId ||
          d.execution && d.execution.replyId !== evidenceId || d.turn?.messageId === evidenceId)
        throw new Error('evidence_missing: unrelated or unfinished reply.');
      patch = { turn: { messageId: evidenceId, status: 'completed', finishedAt: source.reply.finishedAt } };
    }
    const next = await this.rounds.collect(row, revise(d, { ...patch, review: 'pending', linked: true, rechecked: undefined,
      evidenceRequirementsRef: d.requirementsRef, judgments: undefined, lastDecision: { fingerprint, decision: 'linked' } }));
    await this.ctx.sessions.commitDelivery(row, d, next, { validate, deferred: false,
      record: acceptance(d, 'scheduler', 'linked', note, { evidence: [evidenceId] }) });
    return { ok: true as const, decision: 'linked' as const, sessionId: row.id, deliveryRef: next.deliveryRef };
  }

  private async merge(row: SessionMeta, d: VersionedDelivery, ref: string | undefined, actor: DeliveryActor,
    judgments: DeliveryJudgment[], options: MergeOptions, check: () => void, decisionFingerprint: string, signal?: AbortSignal) {
    const candidate = await this.ctx.sessions.deliveryCandidates(row, options.targetBranch);
    const preview = ref && this.previews.get(ref);
    if (!preview || preview.until <= Date.now() || !candidate?.length || preview.key !== this.previewKey(d, candidate, actor) ||
        deliveryDigest(sourceCandidates(d.candidate) ?? []) !== deliveryDigest(sourceCandidates(candidate))) {
      throw new Error('stale_delivery: inspect this source and target with includeGit before merging.');
    }
    const fingerprint = deliveryDigest([d.deliveryRef, actor, options, candidate, judgments]);
    const op = { kind: 'integrate' as const, stage: 'running' as const, id: randomUUID(), candidate,
      expected: d.deliveryRef, fingerprint };
    const running = { ...d, operation: op };
    await this.ctx.sessions.commitDelivery(row, d, running, { validate: check });
    this.previews.delete(preview.ref);
    const validate = () => {
      if (versionedDelivery(row) !== running) throw new Error('stale_delivery');
      check();
    };
    let completed: DeliveryRepositoryResult[] | undefined;
    try {
      return await this.ctx.sessions.integrateWorktree(row.id, options, actor, signal, {
        validate,
        commit: async (results, warnings, note) => {
          completed = results;
          const next = revise(running, { operation: undefined, review: 'passed', candidate, judgments,
            lastDecision: { fingerprint: decisionFingerprint, deliveryRef: d.deliveryRef, decision: 'passed', merged: true },
            lastOperation: { id: op.id, kind: op.kind, expected: d.deliveryRef, fingerprint } });
          await this.ctx.sessions.commitDelivery(row, running, next, { validate,
            record: acceptance(d, actor, 'passed', note, { operationId: op.id, candidate, judgments, warnings, results }) });
        }
      });
    } catch (error) {
      const failure = error instanceof WorktreeIntegrationError ? error : undefined;
      if (versionedDelivery(row) === running) {
        await this.ctx.sessions.commitDelivery(row, running, failure && !failure.partial ?
          revise(d, {}) : { ...running, operation: { ...op, stage: 'unknown', results: failure?.results ?? completed } });
      }
      if (!failure || failure.partial) throw new Error('outcome_unknown: inspect the repository results. ' + String(error));
      throw error;
    }
  }

  async recover(row: SessionMeta) {
    const d = versionedDelivery(row);
    if (!d || closed(d) || !d.operation) return;
    if (d.operation.kind !== 'integrate') return this.returns.recover(row);
    // A reachable commit alone cannot attribute a merge. Never replay or clean up an ambiguous Git operation.
    const reconciliation = await this.ctx.sessions.reconcileDeliveryIntegration(row, d);
    if (d.operation.stage === 'running' || deliveryDigest(d.operation.reconciliation ?? []) !== deliveryDigest(reconciliation)) {
      await this.ctx.sessions.commitDelivery(row, d, { ...d, operation: { ...d.operation, stage: 'unknown', reconciliation } });
    }
  }
}
