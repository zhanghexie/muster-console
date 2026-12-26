import type { AppContext } from '../context';
import type { DelegateTaskInput } from './delegate';
import { workerTaskMessageId } from '../../shared/workerDelivery';
import type { SessionMeta } from '../../shared/types';
import { currentAgentSessionId, currentAgentWorkspaceId, isSchedulerInvocation } from '../agent/agentScope';
import { currentToolInvocation } from '../runtimeKernel/toolInvocation';
import { currentDeliveryTurn } from '../agent/orchestrator/deliveryOrigin';
import { semanticOperationsFor } from '../runtimeKernel/semanticOperations';
import { DelegateStore, canReplaceDelegation, type DelegateRecord } from './delegateStore';
import type { DelegateIssue, DelegationReceipt } from '../../shared/delegation';
import { authorizedDelegateOrigin, delegateBinding, delegateRegistration, DelegateBindingError, type DelegateLaunchControl, revalidateDelegateExtension } from './delegateProtection';
import type { DelegateRequest } from './delegateIdentity';
import { readRequirements } from './deliveryRequirements';

/** The primary queue still owns FIFO and the slot gate. This owner only journals accepted ordinary delegations. */
export class DelegateRecovery {
  readonly store: DelegateStore;
  readonly pending = new Map<string, DelegateRecord>();
  // A live PTY submit can be proven in this process while its SQL acknowledgment waits on another writer.
  private readonly delivered = new Set<string>();
  started = false;
  closing = false;

  constructor(readonly ctx: AppContext, readonly userData: string,
              private readonly legacyReceipt?: (session: SessionMeta) => boolean) {
    this.store = new DelegateStore(userData);
    try {
      for (const row of this.store.pending()) this.pending.set(row.queueId, row);
    } catch (error) { this.store.close(); throw error; }
  }

  private boardUpdatePending = false;
  queueChanged(): void {
    if (!this.started || this.closing || this.boardUpdatePending) return;
    this.boardUpdatePending = true;
    queueMicrotask(() => {
      this.boardUpdatePending = false;
      if (!this.closing) this.ctx.sessions.broadcast?.();
    });
  }

  accept(workspaceId: string, input: DelegateTaskInput, request: DelegateRequest): DelegateRecord {
    if (this.closing) throw new Error('The delegation queue is closing.');
    const binding = delegateBinding(this.ctx, this.userData, input, request.principal);
    const row = this.store.admit(workspaceId, input, request, binding);
    for (const item of this.pending.values()) {
      if (item.state === 'failed' && item.at < Date.now() - 7 * 24 * 60 * 60 * 1000) this.pending.delete(item.queueId);
    }
    if (row.previousQueueId) this.pending.delete(row.previousQueueId);
    this.pending.set(row.queueId, row);
    this.queueChanged();
    return row;
  }

  assertReplacement(queueId: string, workspaceId: string, desktop: boolean): void {
    const prior = this.store.get(queueId);
    if (!prior || !this.canAccess(prior, workspaceId, desktop) || !canReplaceDelegation(prior) ||
        this.ctx.sessions.listByWorkspace(workspaceId).some(session => session.id === prior.reservedId ||
          session.meta?.creationKey === prior.creationKey || session.meta?.delegatePreviousQueueId === queueId)) {
      throw new Error('The original request is inaccessible, active, already replaced or has unverified effects. Inspect it with sessions.observe first.');
    }
  }

  assertOrigin(request: DelegateRequest): void {
    if (!authorizedDelegateOrigin(this.ctx, request.principal)) {
      throw new Error('Remote delegation authority cannot be verified. Reconnect and reauthorize the original remote account.');
    }
  }

  update(row: DelegateRecord, update: Parameters<DelegateStore['update']>[1]): DelegateRecord {
    const next = this.store.update(row, update);
    if (next.state === 'handedOff' || next.state === 'cancelled') {
      this.pending.delete(next.queueId);
      this.delivered.delete(next.queueId);
    }
    else this.pending.set(next.queueId, next);
    if (row.state !== next.state || row.sessionId !== next.sessionId) this.queueChanged();
    return next;
  }

  matchingSession(row: DelegateRecord): SessionMeta | undefined {
    // get() projects dormant sessions with their historical launch facts hidden.
    const session = this.ctx.sessions.peek?.(row.reservedId) ?? this.ctx.sessions.get(row.reservedId);
    if (session?.workspaceId !== row.workspaceId || session.meta?.creationKey !== row.creationKey ||
        session.meta?.delegateRequestHash !== row.fingerprint) return;
    return session;
  }

  deliveryConfirmed(session: SessionMeta): boolean {
    if (this.legacyReceipt?.(session)) return true;
    if (!this.ctx.sessions.isChatRuntime(session.runtime)) return false;
    const messageId = workerTaskMessageId(session.id);
    const journal = semanticOperationsFor(this.ctx, session.id, this.userData, this.ctx.sessionLogs);
    if (journal.uncertainCauses('gui.task').has(messageId)) throw new Error('Worker delivery is unconfirmed.');
    const accepted = journal.acceptedCauses('gui.task').get(messageId);
    return !!accepted && (accepted.result as { messageId?: string } | undefined)?.messageId === messageId;
  }

  private block(row: DelegateRecord, issue: DelegateIssue, sessionId?: string) {
    const blocked = this.update(row, { state: 'blocked', issue, step: row.step, sessionId });
    console.warn('[delegate-queue] recovery requires attention', row.queueId, issue);
    return { row: blocked };
  }

  private canResumeFirstDelivery(session: SessionMeta): boolean {
    if (session.phase || session.eventWriteFault || session.workerDelivery?.execution) return false;
    // Opening the GUI creates an idle activity signal before the first message is even built.
    if (this.ctx.sessions.isChatRuntime(session.runtime)) {
      return !session.firstSignalAt || (session.activity?.event === 'gui-open' && session.activity.kind === 'idle');
    }
    return !session.firstSignalAt && !session.externalSessionId && !session.runtimeStartedAt;
  }

  /** A registered row alone never proves that a PTY or GUI delivery happened. */
  restore(row: DelegateRecord): { row: DelegateRecord; input?: DelegateTaskInput } {
    if (row.state === 'blocked') {
      const reconciled = this.reconcile(row);
      if (reconciled.state === 'handedOff') return { row: reconciled };
    }
    const config = this.ctx.config.get();
    if (!config.workspaces.some(w => w.id === row.workspaceId) && !config.closedWorkspaces?.some(w => w.id === row.workspaceId)) {
      return { row: this.update(row, { state: 'cancelled', step: row.step, issue: 'workspace_removed' }) };
    }
    if (row.state === 'failed' || row.state === 'blocked') return { row };
    let input: DelegateTaskInput;
    try { input = this.store.restore(row, false).input; }
    catch { return this.block(row, 'snapshot_unavailable', row.sessionId); }
    const existing = this.matchingSession(row);
    if (existing) {
      if (existing.parentSessionId !== input.parentSessionId) return this.block(row, 'binding_changed');
      try {
        if (this.deliveryConfirmed(existing)) {
          return { row: this.update(row, { state: 'handedOff', step: row.step, sessionId: existing.id }) };
        }
      } catch { return this.block(row, 'delivery_unknown', existing.id); }
    }
    if (row.step === 'gui' || row.step === 'pty') return this.block(row, 'delivery_unknown', existing?.id);
    if (existing) {
      if (existing.archived || existing.retainedWorktreeOnly || existing.meta?.worktreeGroupsError || !this.canResumeFirstDelivery(existing) ||
          (input.isolate && !existing.worktreePath && !existing.worktreeGroups?.groups.length)) {
        return this.block(row, 'resource_unknown', existing.id);
      }
      if (row.step !== 'creating' && row.step !== 'registered') return this.block(row, 'resource_unknown', existing.id);
    } else if (row.sessionId || row.step === 'registered' || (row.step === 'creating' && input.isolate) ||
        this.ctx.sessions.get(row.reservedId) ||
        this.ctx.sessions.listByWorkspace(row.workspaceId).some(s => s.meta?.creationKey === row.creationKey)) {
      return this.block(row, 'resource_unknown');
    }
    // Preserve the original FIFO slot across restart. Recovered items never take focus.
    const queued = row.state === 'queued' ? row : this.update(row, {
      state: 'queued', step: existing ? 'registered' : 'waiting', sessionId: existing?.id, keepPosition: true
    });
    return { row: queued, input };
  }

  claim(queueId: string): { input: DelegateTaskInput; control: DelegateLaunchControl; callerSessionId?: string } | undefined {
    const before = this.pending.get(queueId);
    if (!before || before.state !== 'queued' || this.closing || !this.started) return;
    const { input, binding } = (() => {
      try { return this.store.restore(before, true); }
      catch { this.block(before, 'snapshot_unavailable', before.sessionId); throw new DelegateBindingError(); }
    })();
    let current = this.update(before, { state: 'launching', step: before.sessionId ? 'registered' : 'claimed' });
    if (before.sessionId) {
      const registered = this.matchingSession(current);
      if (!registered || !this.canResumeFirstDelivery(registered)) throw new DelegateBindingError();
    }
    const assertCurrent = (): void => {
      if (this.pending.get(queueId) !== current || current.state !== 'launching') throw new DelegateBindingError();
      const { owner, callerSessionId, schedulerSessionId, remote, remoteScope } = current;
      if (delegateBinding(this.ctx, this.userData, input, { owner, callerSessionId, schedulerSessionId, remote, remoteScope }) !== binding) throw new DelegateBindingError();
      const requirementsRef = input.extensionMeta?.deliveryRequirements;
      // Attachment preparation and native option resolution can outlive a source edit after strict registration.
      if (requirementsRef && current.step !== 'creating') {
        if (owner !== 'scheduler' || !schedulerSessionId || input.extensionMeta?.deliveryBranch !== schedulerSessionId ||
            !input.extensionMeta?.workerCompletionNotice || remote) throw new DelegateBindingError();
        try {
          readRequirements(this.ctx, current.workspaceId, { requirementsRef,
            origin: { requestId: current.creationKey, schedulerSessionId, inputId: workerTaskMessageId(current.reservedId) } });
        } catch { throw new DelegateBindingError(); }
      }
      const session = current.sessionId && this.matchingSession(current);
      if (current.sessionId && (!session || session.archived || session.parentSessionId !== input.parentSessionId)) throw new DelegateBindingError();
      // The PTY owner rechecks at resumePendingDelegate and then sets runtimeStartedAt itself before resolving argv.
      if (session && current.step === 'registered' && this.ctx.sessions.isChatRuntime(session.runtime) &&
          !this.canResumeFirstDelivery(session)) throw new DelegateBindingError();
      if (session && current.registrationHash && delegateRegistration(session) !== current.registrationHash) throw new DelegateBindingError();
    };
    const control: DelegateLaunchControl = {
      sessionId: before.reservedId,
      assertCurrent,
      creating: () => {
        assertCurrent();
        if (current.step === 'creating') return;
        if (current.step !== 'claimed') throw new DelegateBindingError();
        current = this.update(current, { state: 'launching', step: 'creating' });
      },
      registered: session => {
        assertCurrent();
        if (current.step !== 'creating' || session.id !== current.reservedId || !this.matchingSession(current)) throw new DelegateBindingError();
        current = this.update(current, { state: 'launching', step: 'registered', sessionId: session.id,
          registrationHash: delegateRegistration(session) });
      },
      submitting: step => {
        assertCurrent();
        if (current.step !== 'registered') throw new DelegateBindingError();
        current = this.update(current, { state: 'launching', step });
      },
      delivered: () => {
        if (current.state === 'handedOff') return;
        if (current.step !== 'gui' && current.step !== 'pty') {
          const session = this.matchingSession(current);
          if (current.step !== 'registered' || !session || !this.deliveryConfirmed(session)) throw new DelegateBindingError();
        }
        this.delivered.add(queueId);
        current = this.update(current, { state: 'handedOff', step: current.step });
      }
    };
    const { owner, callerSessionId, schedulerSessionId, remote, remoteScope, fingerprint } = current;
    return { input: { ...input, queueRequest: { principal: { owner, callerSessionId, schedulerSessionId, remote, remoteScope }, fingerprint } },
      control, callerSessionId };
  }

  async validate(input: DelegateTaskInput, control: DelegateLaunchControl): Promise<void> {
    control.assertCurrent();
    try { await revalidateDelegateExtension(this.ctx, input); }
    catch { throw new DelegateBindingError(); }
    control.assertCurrent();
  }

  /** Only retriable failures before any resource was created may go back to the tail. */
  fail(queueId: string, error: unknown, limit: number, routed: boolean): { retry: boolean; sessionId?: string } {
    const row = this.pending.get(queueId);
    if (!row || row.state !== 'launching') return { retry: false, sessionId: row?.sessionId };
    if (this.delivered.has(queueId)) {
      this.update(row, { state: 'handedOff', step: row.step });
      return { retry: false, sessionId: row.sessionId };
    }
    const session = this.matchingSession(row);
    const failure = error as { deliveryUncertain?: boolean; sessionId?: string; name?: string; queueSafeToRetry?: boolean };
    const sessionId = session?.id ?? row.sessionId;
    const unknown = row.step === 'gui' || row.step === 'pty' || failure?.deliveryUncertain;
    const bindingChanged = error instanceof DelegateBindingError || failure?.name === 'DelegateBindingError' || failure?.name === 'WorkerOptionError';
    const attempts = row.attempts + 1;
    const clean = row.step === 'claimed' || (row.step === 'creating' && failure?.queueSafeToRetry === true);
    const retry = !sessionId && !failure?.sessionId && !unknown && !bindingChanged && clean && !routed && attempts <= limit;
    if (retry) this.update(row, { state: 'queued', step: 'waiting', attempts });
    else {
      const issue: DelegateIssue = unknown ? 'delivery_unknown' : bindingChanged ? 'binding_changed'
        : !clean || sessionId || failure?.sessionId ? 'resource_unknown' : 'launch_failed';
      this.update(row, { state: issue === 'launch_failed' ? 'failed' : 'blocked', step: row.step, sessionId, attempts, issue });
    }
    return { retry, sessionId };
  }

  canAccess(row: DelegateRecord, workspaceId?: string, desktop = false): boolean {
    if (workspaceId && workspaceId !== row.workspaceId) return false;
    if (!this.ctx.config.get().workspaces.some(w => w.id === row.workspaceId)) return false;
    if (desktop) return true;
    const actor = currentAgentSessionId();
    const call = (!actor && isSchedulerInvocation() ? currentDeliveryTurn(row.workspaceId) : undefined) ?? currentToolInvocation();
    if (!!call?.remote !== !!row.remote || (row.remote && (row.remoteScope !== call?.remoteScope ||
        !authorizedDelegateOrigin(this.ctx, row)))) return false;
    if (actor) {
      const session = this.ctx.sessions.get(actor);
      return actor === row.callerSessionId && !!session && !session.archived && session.workspaceId === row.workspaceId &&
        (!session.expertFriend || session.expertFriend.state === 'active');
    }
    if (!isSchedulerInvocation() || currentAgentWorkspaceId() !== row.workspaceId) return false;
    return !row.schedulerSessionId || row.schedulerSessionId === call?.schedulerSessionId;
  }

  observe(row: DelegateRecord, position?: number): DelegationReceipt {
    const { state, step, sessionId, issue } = row;
    const effectsStarted = step === 'gui' || step === 'pty';
    const canCancel = state === 'queued' || (state === 'launching' && !effectsStarted);
    const action = canCancel ? 'cancel' : state === 'blocked' || state === 'failed' ? 'dismiss' : undefined;
    return { queueId: row.queueId, queueRevision: row.queueRevision, requestId: row.creationKey, workspaceId: row.workspaceId,
      ...(row.previousQueueId ? { previousQueueId: row.previousQueueId } : {}),
      ...(row.replacementRequestId ? { replacementRequestId: row.replacementRequestId } : {}),
      status: state, step, sessionId, queuePosition: position, attempts: row.attempts, acceptedAt: row.enqueuedAt,
      updatedAt: row.at, issue, allowedQueueAction: action, ...(issue ? {
        next: issue === 'delivery_unknown' || issue === 'resource_unknown'
          ? 'Inspect the original session, assignment receipts and task worktree before acting. No automatic replay. Dismissing does not interrupt the Worker.'
          : 'Recheck source folders, launch profile, caller permissions and attachments before submitting a new request.'
      } : state === 'handedOff' ? { next: 'Already handed off. Use the original session ID for any authorized interruption.' }
        : state === 'launching' && effectsStarted ? { next: 'First delivery has already started. Wait for the result and inspect the original session.' }
        : state === 'launching' ? { next: 'Claimed. Cancellation prevents first delivery and does not remove any registered session.' } : {}) };
  }

  reconcile(row: DelegateRecord): DelegateRecord {
    if (row.state === 'blocked' && row.issue === 'delivery_unknown') {
      const session = this.matchingSession(row);
      if (session) {
        let confirmed = false;
        try { confirmed = this.deliveryConfirmed(session); } catch { return row; }
        if (confirmed) return this.update(row, { state: 'handedOff', step: row.step, sessionId: session.id });
      }
    }
    return row;
  }
}
