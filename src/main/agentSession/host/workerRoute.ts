import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiUserMessage, guiMessageText } from '../../../shared/guiWorker';
import { workerTaskMessageId } from '../../../shared/workerDelivery';
import type { WorkerProviderError, WorkerRouteFailureDetails, WorkerRouteReason, WorkerRouteState } from '../../../shared/workerRouting';
import { guiPermissionOptions, supportsGuiPermissionMode } from '../../../shared/guiPermissionOptions';
import { resolveSessionTarget } from '../../sessions/targets';
import { assertWorkerRouteCurrent, workerCrossHarnessSnapshot } from '../../tasks/workerRouting';
import { validateWorkerConfig } from '../../tasks/workerRoutingCatalog';
import { cooldownFor, recordWorkerCooldown, workerProviderError, type WorkerRuntimeFailure } from '../../tasks/workerRoutingPolicy';
import { readAgentMessageBody, readAgentMessageLedger } from '../../metaAgent/messageStore';
import { isPendingInitialAssignment } from '../../../shared/agentMessage';
import { preflightRuntime } from '../../runtime/preflight';
import { getDriver, log, push } from './base';
import type { HostCore, SessionEntry } from './internal';
import { retireConnection, retirementBarrier } from './retirement';
import { nativeConfigIdentity } from './nativeConfigState';
import { sameNativeConfigIdentity } from '../../../shared/nativeSessionConfig';
import { noteWorkerCandidate, workerCandidateFailureCode } from '../../tasks/workerCandidateDiagnostics';
import { materializeForExecution, open } from './lifecycle';
import { runOutsideAgentScope } from '../../agent/agentScope';
import { assertTaskWorktreeOperationIdle } from '../../git/worktreeTaskOperation';
import { parameterSnapshot } from './modelParameters';
import { eventWriteBlockMessage } from './eventWriteFault';

export type WorkerFailureBoundary = 'settled' | 'not-submitted' | 'unknown';

export function confirmWorkerAssignment(host: HostCore, entry: SessionEntry, userMessageId?: string): void {
  const receipt = entry.assignmentDelivery;
  if (!receipt || receipt.executionTurnId !== entry.activeExecutionTurnId || (userMessageId !== undefined && receipt.userMessageId !== userMessageId)) return;
  entry.assignmentDelivery = undefined;
  void receipt.handle.confirm().catch(error => log(host, entry, 'error', `Initial assignment receipt could not be saved: ${String(error)}`));
}

export function rejectWorkerAssignment(host: HostCore, entry: SessionEntry): Promise<void> {
  const receipt = entry.assignmentDelivery;
  entry.assignmentDelivery = undefined;
  return receipt?.handle.rejectBeforeSubmission().catch(error => log(host, entry, 'error', `Initial assignment reservation could not be released: ${String(error)}`)) ?? Promise.resolve();
}

function routeSource(host: HostCore, entry: SessionEntry) {
  const session = host.ctx.sessions.get(entry.sessionId);
  const route = session?.workerRouting;
  return route && { route, session, attempt: route.attempts.at(-1)! };
}

const retryInitialDeliveryHint = 'Correct the model settings, then call host.sessions.recover({sessionId, retryInitialDelivery:true}) to retry the original task.';

function initialTask(entry: SessionEntry) {
  const messages = entry.messages.filter(message => !message.queued);
  const [task, ...replies] = messages;
  if (task?.role !== 'user' || !task.workerTask || task.id !== workerTaskMessageId(entry.sessionId) ||
      !replies.length || replies.some((reply, index) => reply.role !== 'assistant' || reply.parts.length || reply.aborted ||
        (index < replies.length - 1 && (!reply.error || !reply.finishedAt)))) return;
  return { task, replies };
}

/** Old Core versions stored this specific HTTP rejection only in the failed reply. */
function legacyInitialRejection(message: string | undefined): WorkerProviderError | undefined {
  if (!message?.startsWith('400: ') || message.length > 2000) return;
  try {
    const body = JSON.parse(message.slice(5));
    const error = workerProviderError(400, body);
    if (body?.type === 'invalid_request_error' && error.code === 'invalid_parameter_error' &&
        error.message === "'reasoning_effort' must be one of: 'low', 'high', 'max'") return error;
  } catch { /* A prose, partial, or ambiguous error is no evidence for retry. */ }
}

function rejectedInitialDelivery(entry: SessionEntry, route: WorkerRouteState) {
  if (entry.runtimeId !== 'pi' || route.phase !== 'blocked' || entry.forkPendingError || entry.forkDeliveryState || entry.forkResumeGuard) return;
  const attempt = route.attempts.at(-1);
  if (!attempt) return;
  const legacy = !attempt.providerError && route.reason === 'delivery-unknown' && route.attempts.length === 1 &&
    attempt.config.model?.providerId === 'qwen-token-plan-cn' && attempt.config.model.modelId === 'glm-5.4';
  if (!attempt.retryInitialDelivery && !legacy) return;
  const transcript = initialTask(entry);
  const reply = transcript?.replies.at(-1);
  if (!transcript || !reply?.finishedAt || !reply.error) return;
  if (attempt.retryInitialDelivery && attempt.providerError) return { task: transcript.task, error: attempt.providerError };
  if (!legacy || transcript.replies.length !== 1) return;
  const error = legacyInitialRejection(reply.error);
  if (error) return { task: transcript.task, error };
}

export function workerDeliveryPausedMessage(entry: SessionEntry, route: WorkerRouteState): string {
  return rejectedInitialDelivery(entry, route)
    ? `Worker delivery is paused. ${retryInitialDeliveryHint}`
    : 'Worker delivery is paused. Review the previous attempt before sending a new instruction.';
}

/** Explicit retry of a rejected first Core request. Keep the logical session and the failed reply. */
export async function retryInitialWorkerDelivery(host: HostCore, sessionId: string): Promise<{ ok: true; sessionId: string; attempt: number; state: 'starting' }> {
  const session = host.ctx.sessions.get(sessionId);
  const storageBlock = eventWriteBlockMessage(host, sessionId);
  if (storageBlock) throw new Error(storageBlock);
  const route = session?.workerRouting;
  const attempt = route?.attempts.at(-1);
  if (!session || session.archived || session.hidden || session.runtime !== 'pi' || session.phase?.value === 'done' || route?.phase !== 'blocked' || !attempt) {
    throw new Error('Only a blocked Core Worker with a rejected first request can retry its initial delivery.');
  }
  assertTaskWorktreeOperationIdle(host.ctx.config, sessionId);
  open(host, session);
  const entry = materializeForExecution(host, sessionId);
  const available = (): boolean => !host.ctx.sessions.get(sessionId)?.eventWriteFault &&
    !entry.busy && !entry.pendingSends && !entry.closed && !entry.clearing && !entry.forking &&
    !entry.nativeDeliveryInFlight && !entry.activeWorkerHostTools && !entry.openWorkerNativeTools?.size;
  if (entry.workerSwitch || !available()) throw new Error('Worker is busy. Wait for the current operation to finish before retrying delivery.');
  const rejected = rejectedInitialDelivery(entry, route);
  if (!rejected) throw new Error('The first request was not confirmed rejected. Inspect the previous attempt before continuing.');
  const text = guiMessageText(rejected.task);
  const images = rejected.task.images?.map(({ data, mimeType, name }) => ({ data, mimeType, name }));
  if (!text.trim() && !images?.length) throw new Error('The original Worker task is unavailable.');

  const owner = Symbol('worker-initial-retry');
  entry.workerSwitch = owner;
  const assertCurrent = () => {
    const current = host.ctx.sessions.get(sessionId);
    if (entry.workerSwitch !== owner || !available() || !current || current.archived || current.runtime !== 'pi' ||
        current.phase?.value === 'done' || host.entries.get(sessionId) !== entry) throw new Error('Worker changed before retry.');
  };
  const nextAttempt = attempt.attempt + 1;
  try {
    const target = await resolveSessionTarget(host.ctx.config.get(), route.plan.scope);
    const parameters = await parameterSnapshot(host, sessionId);
    if (parameters.unavailable) throw new Error(parameters.warning ?? 'Worker model settings are unavailable. Refresh the model catalog and retry.');
    const next = structuredClone(route);
    next.phase = 'starting';
    delete next.reason;
    const failed = next.attempts.at(-1)!;
    failed.state = 'failed';
    failed.reason = 'invalid-choice';
    failed.providerError = rejected.error;
    delete failed.retryInitialDelivery;
    if (!attempt.providerError) noteWorkerCandidate(next, attempt, 'failed', 'request-rejected');
    const { tierId, tierName, memberId, config } = attempt;
    const model = { providerId: parameters.providerId, modelId: parameters.modelId };
    const modelParameters = Object.keys(parameters.values).length ? parameters.values : undefined;
    next.attempts.push({ tierId, tierName, memberId, config: { ...config, model, modelParameters },
      attempt: nextAttempt, startedAt: Date.now(), state: 'starting' });
    await host.ctx.sessions.commitWorkerRoute(sessionId, attempt.attempt, next, undefined, () => {
      assertCurrent();
      assertWorkerRouteCurrent(host.ctx, target, route.plan);
      assertTaskWorktreeOperationIdle(host.ctx.config, sessionId);
    });
    assertCurrent();
    entry.workerSwitch = undefined;
    host.ctx.sessions.touchUsed(sessionId);
    void runOutsideAgentScope(() => host.startWorkerTurn(entry, { text, images, userMessageId: rejected.task.id, retryInitialDelivery: true }))
      .catch(error => log(host, entry, 'error', `Initial Worker delivery retry could not start: ${String(error)}`));
    return { ok: true, sessionId, attempt: nextAttempt, state: 'starting' };
  } finally {
    if (entry.workerSwitch === owner) entry.workerSwitch = undefined;
  }
}

export function noteWorkerNativeStart(host: HostCore, entry: SessionEntry): void {
  const state = routeSource(host, entry);
  if (state?.attempt && !entry.workerSwitch && (state.route.phase === 'starting' || state.route.phase === 'idle')) host.ctx.sessions.noteWorkerRoute?.(entry.sessionId, state.attempt.attempt, 'running');
}

export function noteWorkerNativeEnd(host: HostCore, entry: SessionEntry, model?: string): void {
  const state = routeSource(host, entry);
  if (!state?.attempt || entry.workerSwitch) return;
  if (entry.assignmentDelivery) host.ctx.sessions.noteWorkerRoute?.(entry.sessionId, state.attempt.attempt, 'blocked', 'delivery-unknown');
  else host.ctx.sessions.noteWorkerRoute?.(entry.sessionId, state.attempt.attempt, 'idle', undefined, model);
}

function boundedHandoff(host: HostCore, entry: SessionEntry, reason: WorkerRouteReason): string {
  const state = routeSource(host, entry);
  const workspace = state && host.ctx.workspaces?.list().find(item => item.id === state.session?.workspaceId);
  const clip = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max)}…`;
  const lines = [
    '[Host Worker continuation]',
    `Logical task ${entry.sessionId}; the prior engine stopped (${reason}). Work remains in the same task directory ${JSON.stringify(entry.cwd)}.`,
    'The following is recorded context. Inspect existing files and results before acting. Continue unfinished work and do not replay completed operations.',
    'For all earlier user instructions, tool results, and longer text, use host.workers.context({}) and follow nextBefore. Read a full message by messageId and follow nextOffset. For older supplementary mail use host.mail.read and follow its pages.',
  ];
  if (workspace) {
    const mail = readAgentMessageLedger(workspace.path, workspace.id).messages.filter(message => message.to === entry.sessionId);
    const initial = mail.find(message => message.meta?.initialAssignment);
    if (initial) {
      if (!isPendingInitialAssignment(initial)) {
        const body = readAgentMessageBody(workspace.path, workspace.id, initial);
        lines.push(`Initial assignment ${initial.id}: ${JSON.stringify(clip(body, 1800))}`);
      }
      lines.push(`Full assignment: host.mail.read({messageId:${JSON.stringify(initial.id)},bodyOffset:0}).`);
    }
    for (const message of mail.filter(item => item !== initial).slice(-3)) {
      lines.push(`Mailbox ${message.id} (${message.read ? 'read' : 'unread'}): ${JSON.stringify(clip(message.text, 400))}`);
    }
  }
  const messages = entry.messages.filter(message => !message.queued && (message.role === 'assistant' || message.role === 'user'));
  const changedFiles = [...new Set(messages.flatMap(message => message.turnChanges?.files.filter(file => !file.reverted).map(file => file.path) ?? []))];
  if (changedFiles.length) lines.push(`Observed changed paths (${changedFiles.length} total): ${JSON.stringify(changedFiles.slice(-16))}`);
  for (const message of messages.slice(-8)) {
    const text = guiMessageText(message);
    if (text) lines.push(`${message.role === 'user' ? 'Prior input' : 'Prior reply'} ${message.id}: ${JSON.stringify(clip(text, 700))}`);
    for (const part of message.parts.filter(part => part.kind === 'tool').slice(-4)) {
      if (part.kind === 'tool' && ['ok', 'error'].includes(part.tool.status)) lines.push(`Tool ${JSON.stringify(part.tool.name)} ${part.tool.status}: ${JSON.stringify(clip(part.tool.output ?? '', 280))}`);
    }
  }
  return clip(lines.join('\n'), 9800) + '\n[End host Worker continuation]';
}

/** Owns exactly one recovery per observed turn. Unknown delivery and in-flight tools are held for the user. */
export function handleWorkerRouteFailure(host: HostCore, entry: SessionEntry, message: string,
  failure: WorkerRuntimeFailure | undefined, boundary: WorkerFailureBoundary): boolean {
  const state = routeSource(host, entry);
  if (!state?.attempt || entry.abortRequested) return false;
  if (entry.workerSwitch) return true;
  const { route, attempt } = state;
  const originalCwd = state.session?.cwd;
  const originalWorktree = state.session?.worktreePath;
  const originalGroups = JSON.stringify(state.session?.worktreeGroups ?? null);
  let expectedNativeConfig = JSON.stringify(state.session?.nativeConfig ?? null);
  const originalNativeConfigRevision = entry.nativeConfig?.revision;
  const mode = entry.mode;
  const planExecuting = entry.planExecuting;
  const uncertain = boundary === 'unknown' || !!entry.nativeDeliveryInFlight || !!entry.activeWorkerHostTools ||
    !!entry.openWorkerNativeTools?.size || !!entry.activeApproval || !!entry.activeUserQuestion ||
    (entry.execution !== undefined && entry.execution.process !== 'released');
  const reason = uncertain ? 'delivery-unknown' : failure?.reason ?? 'invalid-choice';
  const observedProgress = entry.assistant?.parts.some(part => part.kind === 'tool' || part.kind === 'text' || part.kind === 'thinking');
  const providerError = failure?.providerError;
  const originalInputId = entry.lastTurnInput?.userMessageId;
  const retryInitialDelivery = !uncertain && boundary === 'settled' && !entry.assignmentDelivery && reason === 'invalid-choice' &&
    providerError?.status === 400 && providerError.code === 'invalid_parameter_error' && entry.runtimeId === 'pi' &&
    !entry.forkDeliveryState && !entry.forkResumeGuard && !!originalInputId && initialTask(entry)?.task.id === originalInputId;
  const failureDetails: WorkerRouteFailureDetails | undefined = providerError ? { providerError, ...(retryInitialDelivery ? { retryInitialDelivery: true } : {}) } : undefined;
  const releaseAssignment = boundary === 'not-submitted' ? rejectWorkerAssignment(host, entry) : Promise.resolve();
  const block = (why: WorkerRouteReason, detail: string, failure?: WorkerRouteFailureDetails): void => {
    const latestAttempt = host.ctx.sessions.get(entry.sessionId)?.workerRouting?.attempts.at(-1)?.attempt ?? attempt.attempt;
    host.ctx.sessions.noteWorkerRoute?.(entry.sessionId, latestAttempt, 'blocked', why, undefined, failure);
    host.ctx.sessions.applyActivitySignal(entry.sessionId, 'blocked', `worker-route:${why}`);
    log(host, entry, 'warn', `Worker route paused: ${why}. ${detail}`);
    try {
      host.ctx.eventRouter?.publish({ source: 'fact', type: 'worker.route.blocked', scope: entry.sessionId, workspaceId: state.session?.workspaceId,
        deliveryId: `worker-route:${entry.sessionId}:${attempt.attempt}:${why}`, receivedAt: Date.now(), summary: `Worker route paused (${why})`,
        payload: JSON.stringify({ sessionId: entry.sessionId, attempt: attempt.attempt, reason: why, ...failure }) });
    } catch (error) { log(host, entry, 'warn', `Worker route event could not be saved: ${String(error)}`); }
    push(host, { kind: 'error', sessionId: entry.sessionId, message: detail });
  };
  if (entry.assistant) entry.assistant.error = message;
  const rejectedRequest = reason === 'invalid-choice' && providerError?.status === 400;
  if (state.session?.deviceExecution || uncertain || !failure || rejectedRequest || !('tierId' in route.plan.requested) || entry.forkDeliveryState || entry.forkResumeGuard) {
    if (!uncertain && failure) void resolveSessionTarget(host.ctx.config.get(), route.plan.scope).then(target => {
      assertWorkerRouteCurrent(host.ctx, target, route.plan);
      recordWorkerCooldown(host.ctx, target, attempt.config, failure);
    }).catch(error => log(host, entry, 'warn', `Worker cooldown source unavailable: ${String(error)}`));
    const hint = uncertain ? ' Delivery or tool settlement is uncertain. Check existing results before continuing.' :
      retryInitialDelivery ? ` ${retryInitialDeliveryHint}` : '';
    block(reason, `${message}${hint}`, failureDetails);
    host.finishWorkerTurnHoldingQueue(entry);
    return true;
  }

  const owner = Symbol('worker-attempt');
  const deliveryAuthority = entry.deliveryAuthority;
  const cancellation = new AbortController();
  entry.workerSwitch = owner;
  entry.workerSwitchAbort = cancellation;
  const current = (): boolean => {
    const session = host.ctx.sessions.get(entry.sessionId);
    return entry.workerSwitch === owner && (!deliveryAuthority || deliveryAuthority.isCurrent()) &&
      !entry.closed && !entry.clearing && !entry.abortRequested &&
      host.entries.get(entry.sessionId) === entry && !!session && !session.archived && session.phase?.value !== 'done' &&
      session.cwd === originalCwd && session.worktreePath === originalWorktree && JSON.stringify(session.worktreeGroups ?? null) === originalGroups &&
      JSON.stringify(session.nativeConfig ?? null) === expectedNativeConfig &&
      entry.nativeConfig?.revision === originalNativeConfigRevision && !entry.nativeConfigPending &&
      entry.mode === mode && entry.planExecuting === planExecuting;
  };
  const assertCurrent = (): void => { if (!current()) throw new Error('Worker route was cancelled.'); };
  // Detach before finishTurn, revoking this connection's host tool authority.
  // The next engine cannot connect until the old driver confirms retirement.
  retireConnection(host, entry);
  host.finishWorkerTurnHoldingQueue(entry);
  void (async () => {
    await releaseAssignment;
    const target = await resolveSessionTarget(host.ctx.config.get(), route.plan.scope);
    assertCurrent();
    assertWorkerRouteCurrent(host.ctx, target, route.plan);
    recordWorkerCooldown(host.ctx, target, attempt.config, failure);
    const switching = structuredClone(route);
    switching.phase = 'switching'; switching.reason = failure.reason;
    Object.assign(switching.attempts.at(-1)!, { state: 'failed', reason: failure.reason });
    if (providerError) switching.attempts.at(-1)!.providerError = providerError;
    noteWorkerCandidate(switching, attempt, 'failed', failure.reason);
    await host.ctx.sessions.commitWorkerRoute(entry.sessionId, attempt.attempt, switching, undefined, assertCurrent);
    await retirementBarrier(host, entry.sessionId);
    assertCurrent();
    const context = boundedHandoff(host, entry, failure.reason);
    const attempted = new Set(switching.attempts.map(item => JSON.stringify(item.config)));
    const retrySame = !observedProgress && ['rate-limit', 'temporary-service'].includes(failure.reason) && failure.retryAfterMs !== undefined && failure.retryAfterMs <= 5000 &&
      switching.attempts.filter(item => JSON.stringify(item.config) === JSON.stringify(attempt.config)).length === 1;
    if (retrySame) await delay(Math.max(250, failure.retryAfterMs!), undefined, { signal: cancellation.signal, ref: false });
    for (const candidate of [...(retrySame ? [attempt] : []), ...route.plan.candidates]) {
      const id = JSON.stringify(candidate.config);
      if (candidate !== attempt && attempted.has(id)) { noteWorkerCandidate(switching, candidate, 'skipped', 'duplicate'); continue; }
      if (candidate !== attempt && cooldownFor(host.ctx, target, candidate.config)) { noteWorkerCandidate(switching, candidate, 'skipped', 'cooldown'); continue; }
      assertCurrent();
      assertWorkerRouteCurrent(host.ctx, target, route.plan);
      // A PTY inherits independent native permissions. Preserve the current GUI
      // policy and keep surface changes for pre-start routing or explicit user action.
      if (candidate.config.surface !== 'gui') { noteWorkerCandidate(switching, candidate, 'skipped', 'surface-incompatible'); continue; }
      const changedHarness = candidate.config.harnessId !== attempt.config.harnessId || candidate.config.runtimeId !== attempt.config.runtimeId ||
        candidate.config.acpPresetId !== attempt.config.acpPresetId;
      const hasWorkbenchMode = guiPermissionOptions(candidate.config.runtimeId, mode).length > 0;
      if (hasWorkbenchMode && !supportsGuiPermissionMode(candidate.config.runtimeId, mode)) { noteWorkerCandidate(switching, candidate, 'skipped', 'permission'); continue; }
      const requiresConsent = changedHarness || !!attempt.crossHarness;
      if (requiresConsent && (route.crossHarnessRestricted || state.session?.parentSessionId || mode === 'plan' || planExecuting ||
          !candidate.crossHarness?.binding || !getDriver(host, candidate.config.runtimeId)?.captureWorkerPermission)) { noteWorkerCandidate(switching, candidate, 'skipped', 'handoff-permission'); continue; }
      const nextMode = hasWorkbenchMode ? mode : 'default';
      let checked: Awaited<ReturnType<typeof validateWorkerConfig>>;
      try {
        checked = await validateWorkerConfig(host.ctx, target, candidate.config, true);
        const availability = await preflightRuntime(host.ctx, candidate.config.runtimeId, { piModeId: candidate.config.acpPresetId, modelOverride: candidate.config.model });
        if (!availability.ok) { noteWorkerCandidate(switching, candidate, 'skipped', 'engine-unavailable'); continue; }
      } catch (error) {
        noteWorkerCandidate(switching, candidate, 'failed', workerCandidateFailureCode(error));
        log(host, entry, 'warn', `Worker candidate validation failed: ${String(error)}`);
        continue;
      }
      const consent = requiresConsent ? candidate.crossHarness : undefined;
      if (requiresConsent && (!consent || !workerCrossHarnessSnapshot(target, candidate, checked.fingerprint) || !sameNativeConfigIdentity(consent.nativeConfig.identity,
        nativeConfigIdentity(host, { runtime: candidate.config.runtimeId, piModeId: candidate.config.acpPresetId,
          workspaceId: target.workspaceId, sourceRoot: target.sourceRoot, cwd: target.sourceRoot.cwd })))) { noteWorkerCandidate(switching, candidate, 'skipped', 'handoff-permission'); continue; }
      attempted.add(id);
      noteWorkerCandidate(switching, candidate, 'selected', 'selected');
      const next = structuredClone(switching);
      next.phase = 'starting';
      next.attempts.push({ tierId: candidate.tierId, tierName: candidate.tierName, memberId: candidate.memberId,
        config: candidate.config, attempt: attempt.attempt + 1, startedAt: Date.now(), state: 'starting', ...(consent ? { crossHarness: consent } : {}) });
      const recheck = () => { assertCurrent(); assertWorkerRouteCurrent(host.ctx, target, route.plan); };
      await host.ctx.sessions.commitWorkerRoute(entry.sessionId, attempt.attempt, next, { runtime: candidate.config.runtimeId,
        meta: { configurePermissions: consent ? true : state.session?.configurePermissions, piModeId: candidate.config.acpPresetId, guiMode: hasWorkbenchMode ? mode : undefined, modelOverride: checked.config.model,
          modelParameters: checked.launchParameters, ...(consent ? { nativeConfig: consent.nativeConfig } : {}) } }, recheck);
      if (consent) expectedNativeConfig = JSON.stringify(consent.nativeConfig);
      entry.runtimeId = candidate.config.runtimeId;
      entry.connectionModelKey = null;
      entry.connectionAdmissionModel = undefined;
      entry.turnModelParameters = undefined;
      entry.slashCommands = [];
      entry.engineMode = null;
      recheck();
      entry.nativeConfig = undefined;
      entry.nativeConfigIdentity = undefined;
      entry.mode = nextMode;
      entry.modeController.setMode(nextMode === 'ask' || nextMode === 'plan' ? nextMode : 'default');
      entry.planAllowedPrompts = [];
      entry.planApprovedFeedback = null;
      entry.workerRouteHandoff = context;
      entry.workerSwitch = undefined;
      entry.workerSwitchAbort = undefined;
      const user = createGuiUserMessage({ id: `worker-route-${randomUUID()}`, text: 'Continue the existing Worker task.', host: true, ts: Date.now() });
      entry.messages.push(user);
      await host.startWorkerTurn(entry, { text: 'Continue the existing Worker task.', userMessageId: user.id });
      return;
    }
    if (current()) {
      await host.ctx.sessions.commitWorkerRoute(entry.sessionId, attempt.attempt, switching, undefined, assertCurrent);
      block(failure.reason, 'Worker route exhausted. Check model cooldowns and compatible Harness permissions in Settings before continuing.', failureDetails);
    }
  })().catch(error => {
    const session = host.ctx.sessions.get(entry.sessionId);
    if (entry.workerSwitch === owner && !entry.closed && !entry.clearing && session && !session.archived && session.phase?.value !== 'done') {
      block('source-changed', `Worker handoff stopped: ${String(error)}`);
    }
  }).finally(() => {
    if (entry.workerSwitch === owner) { entry.workerSwitch = undefined; entry.workerSwitchAbort = undefined; }
  });
  return true;
}

export function cancelWorkerHandoff(host: HostCore, entry: SessionEntry): void {
  const state = routeSource(host, entry);
  if (entry.workerSwitch && state?.attempt) {
    entry.workerSwitch = undefined;
    entry.workerSwitchAbort?.abort();
    entry.workerSwitchAbort = undefined;
    host.ctx.sessions.noteWorkerRoute?.(entry.sessionId, state.attempt.attempt, 'cancelled');
  }
}
