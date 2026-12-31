import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { removeWorkspaceFixture } from './helpers/workspace-fixture.mjs';
import { runToolCall } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const temp = fs.mkdtempSync(path.join(root, '.tmp', 'scheduler-desktop-turns-'));
const compiled = path.join(temp, 'compiled');
const compile = createSharedCompiler(root, compiled);
const sendEntry = compile('main/agent/orchestrator/sendPipeline.ts');
const turnEntry = compile('main/agent/orchestrator/turnExecution.ts');
const queueEntry = compile('main/agent/orchestrator/queueOps.ts');
const scopeEntry = compile('main/agent/agentScope.ts');
const activityEntry = compile('main/desktop/desktopActivity.ts');
const turnsEntry = compile('main/desktop/desktopTurns.ts');
const breakerEntry = compile('shared/compactBreaker.ts');
const managerEntry = compile('main/runtimeKernel/sessionManager.ts');
const messagingEntry = compile('main/messaging/sessionAuthority.ts');
const grantEntry = compile('main/mobileRemote/schedulerGrants.ts');
const sessionEntry = compile('main/runtimeKernel/schedulerSession.ts');
const originEntry = compile('main/agent/orchestrator/deliveryOrigin.ts');
const projectionEntry = compile('shared/schedulerForeground.ts');
const typesEntry = compile('main/agent/orchestrator/types.ts');
const boundary = (rel, code) => fs.writeFileSync(path.join(compiled, rel), code);
boundary('main/agent/providers/piProvider.mjs', 'export const abortPiTurn = () => {}; export const disposePiSessionResources = async () => {}; export const runPiProvider = args => globalThis.__desktopSchedulerProvider(args);');
boundary('main/agent/providers/modeExtension.mjs', 'export const getModeController = () => undefined; export class ModeController {}');
boundary('main/agent/orchestrator/planModes.mjs', 'export const bindModeController = () => {}; export const updatePlanCard = () => {};');
boundary('main/agent/orchestrator/turnGate.mjs', 'export const releaseTurnGate = () => {}; export const releaseGateTokenOnly = () => {}; export const bindTurnGateToken = () => {};');
boundary('main/agent/orchestrator/memoryInjection.mjs', 'export const composeReadPathTurnText = async (_ctx, _bucket, _ws, text) => text;');
boundary('main/agent/schedulerWorkspaceContext.mjs', 'export const captureSchedulerWorkspaceContext = () => ({ cwd: ".", writableDirectories: [] }); export const beginSchedulerWorkspaceContext = () => () => {}; export const getSchedulerConnectionContext = () => undefined;');
boundary('main/memory/runtime.mjs', 'export const getMemoryService = () => undefined; export const resolveMemoryWorkspaceRoot = () => undefined;');
boundary('main/turnChanges/runtime.mjs', 'export const turnChanges = () => ({ begin: (_owner, id) => ({ summary: { id, state: "collecting", files: [], warnings: [] }, ready: Promise.resolve(), finish: async () => ({ id, state: "ready", files: [], warnings: [] }) }) });');
boundary('main/turnChanges/rootDirs.mjs', 'export const reviewRootDirs = () => [];');

const sendPipeline = await import(pathToFileURL(sendEntry).href);
const execution = await import(pathToFileURL(turnEntry).href);
const queueOps = await import(pathToFileURL(queueEntry).href);
const scope = await import(pathToFileURL(scopeEntry).href);
const { DesktopActivity } = await import(pathToFileURL(activityEntry).href);
const { DesktopTurns } = await import(pathToFileURL(turnsEntry).href);
const { initialCompactBreakerState } = await import(pathToFileURL(breakerEntry).href);
const { messagingTurnIdentity } = await import(pathToFileURL(messagingEntry).href);
const { MobileSchedulerGrants } = await import(pathToFileURL(grantEntry).href);
const { SchedulerSessionAdapter, loadSchedulerHistoryRange } = await import(pathToFileURL(sessionEntry).href);
const { currentDeliveryTurn } = await import(pathToFileURL(originEntry).href);
const { schedulerForegroundHistoryPage } = await import(pathToFileURL(projectionEntry).href);
const { MAX_AGENT_QUEUE } = await import(pathToFileURL(typesEntry).href);

function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}

const { FileSessionManager } = await import(pathToFileURL(managerEntry).href);
const sessionLogsForTests = [];
function fixture() {
  const sessionLogs = new FileSessionManager(path.join(temp, 'sessions-' + sessionLogsForTests.length));
  sessionLogsForTests.push(sessionLogs);
  const activity = new DesktopActivity({ show: async () => {}, close: () => {} }, async () => {}, {});
  const real = new DesktopTurns(activity);
  const notes = [], begins = [];
  const turns = {
    noteUserInstruction(owner, id) { notes.push({ owner, id }); return real.noteUserInstruction(owner, id); },
    begin(...args) { begins.push(args); return real.begin(...args); },
    end(...args) { return real.end(...args); },
    use(...args) { return real.use(...args); },
    stop() { return real.stop(); }
  };
  const bucket = { display: [], api: [], busy: false, resetPiOnNextSend: false, queue: [], mode: 'default',
    compactBreaker: initialCompactBreakerState(), piSession: null };
  const o = { ctx: { sessionLogs, desktopTurns: () => turns, config: { get: () => ({}) },
    usage: { recordSessionActivity() {}, recordDispatchTurn() {} }, ui: { setBubble() {} }, notify: { push() {} } },
    buckets: new Map([['ws', bucket]]), autoRetryTimers: new Map(), autoRetryAttempts: new Map(), pendingAsks: new Map(),
    ensureBucket: () => bucket, checkSendImages: () => ({ ok: true }), maybeIdleMicrocompact: async () => {},
    emit() {}, persistBucket() {}, abortPendingAsk() {}, invalidatePiSession() {}, getThinkingLevel: () => null,
    maybeAutoCompact() {}, onOrchestratorIdle() {}, scheduleTurnAutoRetry() {},
    startTurn: (...args) => execution.startTurn(o, ...args),
    drainQueue: (...args) => execution.drainQueue(o, ...args),
    send: (...args) => sendPipeline.send(o, ...args) };
  return { o, bucket, turns, notes, begins };
}

async function attemptDesktop(turns) {
  return scope.runAsCapturedSchedulerDesktopTurn(async () => {
    const turn = scope.currentSchedulerDesktopExecutionTurn();
    assert.ok(turn && Object.isFrozen(turn));
    return turns.use(turn.sessionId, turn.desktopTurnId, 'fixture', async () => 42);
  });
}

try {
  {
    const f = fixture();
    let report = 'needs_you';
    f.o.ctx.schedulerStatus = { remove(id) { assert.equal(id, 'ws'); report = undefined; } };
    globalThis.__desktopSchedulerProvider = async () => {};
    await sendPipeline.send(f.o, 'ordinary follow-up', 'ws');
    assert.equal(report, undefined, 'a human conversation can return to idle without a model call to setStatus');
    globalThis.__desktopSchedulerProvider = async () => { report = 'done'; };
    await sendPipeline.send(f.o, 'finish the task', 'ws');
    assert.equal(report, 'done', 'ending a turn preserves its explicit report');
    for (const phase of ['done', 'needs_you']) {
      report = phase;
      globalThis.__desktopSchedulerProvider = async () => {};
      await sendPipeline.send(f.o, 'host event', 'ws', undefined, { host: true, gateToken: 'host-slot' });
      assert.equal(report, phase, 'a background event preserves the human conversation status');
    }
  }
  {
    const f = fixture(), ready = deferred(), finish = deferred(), replied = deferred();
    const states = [], prompts = [], notices = [];
    f.o.ctx.notify.push = notice => notices.push(notice);
    f.o.emit = (channel, value) => { if (channel === 'agent:schedulerBackground') states.push(value.schedulerBackground); };
    globalThis.__desktopSchedulerProvider = async args => {
      prompts.push([args.text, args.assistant.schedulerBackground === true]);
      if (args.assistant.schedulerBackground) { ready.resolve(); await finish.promise; throw new Error('background failed'); }
      replied.resolve();
    };
    const run = sendPipeline.send(f.o, 'worker update', 'ws', undefined, { host: true, gateToken: 'slot' });
    await ready.promise;
    f.bucket.piSession = { isStreaming: true, steer: () => { throw new Error('must not steer a human into a hidden turn'); } };
    assert.equal(await queueOps.sendNow(f.o, 'my question', 'ws'), 'queued');
    assert.deepEqual(f.bucket.display.map(m => !!m.schedulerBackground), [true, true, false]);
    finish.resolve(); await run; await replied.promise;
    assert.deepEqual(states, [true, false]);
    assert.ok(notices.some(n => n.kind === 'error' && n.toast === false));
    assert.deepEqual(prompts, [['worker update', true], ['my question', false]]);
    assert.equal(f.bucket.display.find(m => m.error)?.schedulerBackground, true);
    await new Promise(resolve => setImmediate(resolve));
  }

  // A human send must render immediately even while idle maintenance is still
  // pending. Otherwise the composer looks stuck and the message only appears
  // after Stop aborts the (unrelated) compaction.
  {
    const f = fixture(), compact = deferred(), shown = [];
    f.o.maybeIdleMicrocompact = () => compact.promise;
    f.o.emit = (channel, value) => { if (channel === 'agent:message' && value.role === 'user') shown.push(value.content); };
    globalThis.__desktopSchedulerProvider = async () => {};
    const sending = sendPipeline.send(f.o, 'visible before maintenance', 'ws');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(shown, ['visible before maintenance'], 'human message must be published before idle maintenance settles');
    assert.ok(f.bucket.display.some(m => m.role === 'user' && m.content === 'visible before maintenance'),
      'human message must be visible while idle maintenance is pending');
    compact.resolve();
    await sending;
  }

  // Autonomous wakes keep the idle-maintenance gate: only interactive sends skip it.
  {
    const f = fixture(), compact = deferred();
    let calls = 0;
    f.o.maybeIdleMicrocompact = () => { calls += 1; return compact.promise; };
    globalThis.__desktopSchedulerProvider = async () => {};
    const sending = sendPipeline.send(f.o, 'host wake', 'ws', undefined, { host: true, gateToken: 'slot' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1, 'host wakes must still try idle microcompaction');
    compact.resolve();
    await sending;
  }

  // A host wake may already be compacting when the user sends. Admission must not
  // await that maintenance: the message shows up immediately as queued. Stop must
  // not discard it or resend it as a fresh post-Stop turn.
  {
    const f = fixture();
    f.bucket.busy = true;
    f.o.maybeIdleMicrocompact = () => { throw new Error('human admission must not await maintenance'); };
    const sending = sendPipeline.send(f.o, 'queued before stop', 'ws');
    assert.equal(f.notes.length, 1, 'human acceptance must be recorded synchronously');
    assert.ok(f.bucket.display.some(m => m.role === 'user' && m.content === 'queued before stop'),
      'a human message sent during maintenance must be visible as queued');
    await sending;
    const queued = f.bucket.queue[0];
    assert.equal(queued.id, f.notes[0].id);
    assert.equal(queued.desktopInstructionId, f.notes[0].id);
    await f.turns.stop(); f.bucket.busy = false;
    let rejected;
    globalThis.__desktopSchedulerProvider = async () => { try { await attemptDesktop(f.turns); } catch (e) { rejected = e.message; } };
    await execution.drainQueue(f.o, f.bucket, 'ws');
    assert.match(rejected, /predates the latest stop/);
    assert.equal(f.begins.at(-1)[4], queued.id);
    assert.equal(f.bucket.display.filter(m => m.role === 'user' && m.content === 'queued before stop').length, 1,
      'Stop must not lose a human message that was already accepted while maintenance was running');
  }

  {
    const f = fixture();
    f.bucket.busy = true;
    const question = { deadlineAt: Date.now() + 10_000, dispose() {}, resolve() {} };
    f.o.pendingAsks.set('ws', question);
    const identity = messagingTurnIdentity('mobile-queue-fixture');
    const devices = () => {
      const registry = new MobileSchedulerGrants('desktop-one');
      registry.register({ id: 'phone-A', secret: 'a'.repeat(64) });
      registry.register({ id: 'phone-B', secret: 'b'.repeat(64) });
      return registry;
    };
    const registry = devices();
    const original = registry.forDevice('phone-A');
    const workbenchRemote = { source: 'mobile', assistantId: identity.assistantMessageId, ...original, settle() {} };
    const directory = path.join(temp, 'mobile-store');
    const openSession = () => new SchedulerSessionAdapter(directory, 'ws', { display: [], api: [] });
    f.bucket.schedulerSession = openSession();
    f.o.emit = (type, event) => f.bucket.schedulerSession.recordDisplayEvent(type, event);
    const accepted = [], rejected = [];
    const options = { messageId: identity.userMessageId, workbenchRemote, beforeStart: () => false,
      onAccepted: queued => accepted.push(queued), onSkipped: error => rejected.push(error) };
    await sendPipeline.send(f.o, '/clear', 'ws', undefined, options);
    assert.deepEqual(rejected, [undefined]);
    assert.deepEqual(f.bucket.queue, []);
    await sendPipeline.send(f.o, '/clear', 'ws', undefined, { ...options, requireIdle: true, beforeStart: () => true });
    assert.deepEqual(rejected, [undefined, undefined], 'IM still owns its separate busy policy');
    const queuedTurns = Array.from({ length: MAX_AGENT_QUEUE }, (_, index) => ({ id: `queued-${index}`, text: 'queued' }));
    f.bucket.queue = [...queuedTurns];
    await sendPipeline.send(f.o, '/clear', 'ws', undefined, { ...options, beforeStart: () => true });
    assert.ok(rejected.at(-1) instanceof Error, 'the shape accepted by mobile must report the full queue');
    assert.deepEqual(f.bucket.queue, queuedTurns);
    assert.deepEqual(accepted, []);
    f.bucket.queue = [];
    const images = [{ id: 'image', mimeType: 'image/png', data: 'AQID' }];
    await sendPipeline.send(f.o, '/clear', 'ws', images, { ...options, beforeStart: () => true });
    assert.deepEqual(accepted, [true]);
    assert.equal(f.o.pendingAsks.get('ws'), question);
    assert.equal(f.notes.length, 0);
    assert.equal(f.bucket.display[0].queued, true);
    f.o.pendingAsks.delete('ws');

    const proof = f.bucket.display[0].schedulerMobileProof;
    assert.match(proof, /^[a-f0-9]{64}$/);
    assert.notEqual(proof, original.remoteScope);
    assert.equal(schedulerForegroundHistoryPage(f.bucket.display).messages[0].schedulerMobileProof, undefined);
    f.bucket.schedulerSession.close();
    registry.close();
    assert.equal(original.signal.aborted, true);
    assert.equal(loadSchedulerHistoryRange(directory, 'ws').messages[0].schedulerMobileProof, undefined);

    // Recreate the pairing service and the real SQLite session, with no connected peer.
    const restarted = devices();
    f.o.ctx.webAccess = { restoreMobileSchedulerGrant: (digest, proof) => restarted.restore(digest, proof) };
    f.o.ctx.isRemoteDeliveryAuthorized = scope => !!restarted.signalFor(scope);
    f.bucket.schedulerSession = openSession();
    f.bucket.display = f.bucket.schedulerSession.snapshot().display;
    assert.equal(f.bucket.display[0].schedulerMobileProof, proof);
    f.bucket.queue = queueOps.collectRestoredQueue(f.bucket.display);
    f.bucket.busy = false;
    const stored = structuredClone(f.bucket.display);
    const branch = f.bucket.schedulerSession.sessionId;
    const providerCalls = [];
    globalThis.__desktopSchedulerProvider = async args => {
      const turn = currentDeliveryTurn('ws');
      assert.equal(turn.remote, true);
      assert.equal(turn.remoteScope, original.remoteScope);
      assert.equal(turn.remoteSignal, restarted.forDevice('phone-A').signal);
      assert.equal(turn.userInputId, identity.userMessageId);
      assert.deepEqual(args.images, images);
      providerCalls.push({ text: args.text, literalText: args.literalText, assistantId: args.assistant.id,
        desktopTurn: scope.currentSchedulerDesktopExecutionTurn() });
    };
    await execution.drainQueue(f.o, f.bucket, 'ws');
    assert.deepEqual(providerCalls, [{ text: '/clear', literalText: true, assistantId: identity.assistantMessageId, desktopTurn: undefined }],
      'queued remote text must not become a local slash command or borrow a desktop grant');
    assert.equal(f.bucket.display[0].queued, undefined);
    assert.equal(f.begins.length, 0);
    assert.deepEqual(f.bucket.queue, []);
    assert.equal(f.bucket.schedulerSession.snapshot().display[0].schedulerMobileProof, undefined);
    f.bucket.schedulerSession.close();
    const rejectedCopy = async (change, sessionId = branch, workspaceId = 'ws') => {
      const other = fixture();
      other.bucket.display = structuredClone(stored);
      change(other.bucket.display[0]);
      other.bucket.queue = queueOps.collectRestoredQueue(other.bucket.display);
      other.bucket.schedulerSession = { sessionId, recordEdit() {} };
      other.o.ctx.webAccess = f.o.ctx.webAccess;
      other.o.ctx.isRemoteDeliveryAuthorized = f.o.ctx.isRemoteDeliveryAuthorized;
      await execution.drainQueue(other.o, other.bucket, workspaceId);
      assert.equal(other.bucket.display[0].queued, undefined);
      assert.equal(other.bucket.display[0].schedulerMobileProof, undefined);
      assert.equal(other.bucket.display[1].aborted, true);
      assert.match(other.bucket.display[1].error, /手机配对|pairing/i);
      assert.equal(other.begins.length, 0);
      assert.equal(other.notes.length, 0);
      assert.equal(other.bucket.busy, false);
      assert.deepEqual(other.bucket.queue, []);
      assert.equal(execution.retry(other.o, workspaceId).accepted, false);
    };
    await rejectedCopy(m => { delete m.schedulerMobileProof; });
    await rejectedCopy(m => { m.schedulerMobileProof = original.remoteScope; });
    await rejectedCopy(m => { m.content = 'edited'; });
    await rejectedCopy(m => { m.images[0].data = 'BAUG'; });
    await rejectedCopy(m => { delete m.images; });
    await rejectedCopy(m => { m.id = messagingTurnIdentity('another-request').userMessageId; });
    await rejectedCopy(() => {}, 'fork');
    await rejectedCopy(() => {}, branch, 'another-workspace');
    restarted.revoke('phone-A');
    assert.equal(!!restarted.signalFor(original.remoteScope), false);
    assert.equal(!!restarted.signalFor(restarted.forDevice('phone-B').remoteScope), true);
    await rejectedCopy(() => {});
    restarted.register({ id: 'phone-A', secret: 'c'.repeat(64) });
    assert.notEqual(restarted.forDevice('phone-A').remoteScope, original.remoteScope);
    await rejectedCopy(() => {});
    assert.equal(providerCalls.length, 1, 'unverifiable inputs must never reach the model');
    restarted.close();
    console.log('scheduler mobile queue: pairing, retained question, SQLite restore and revoked/mismatched inputs passed');
  }
  // A delayed scheduler wake must not use a grant that expired while waiting
  // for a global autonomy slot, nor follow the user into another branch.
  for (const change of ['revoke', 'branch', 'unavailable']) {
    const f = fixture();
    const remote = { remoteScope: 'a'.repeat(64), schedulerSessionId: 'main' };
    const pairing = new AbortController();
    f.bucket.schedulerSession = { sessionId: remote.schedulerSessionId };
    f.o.ctx.remoteDeliverySignal = scope => scope === remote.remoteScope ? pairing.signal : undefined;
    let queued, skipped = 0, accepted = 0, modelCalls = 0;
    globalThis.__desktopSchedulerProvider = async () => { modelCalls++; };
    f.o.gateQueue = { submit(item) { queued = item; return 'pending'; } };
    await sendPipeline.send(f.o, 'notification', 'ws', undefined, {
      host: true, schedulerWake: remote, requireIdle: true, messageId: 'remote-gate-' + change,
      beforeStart: () => true, onSkipped: () => skipped++, onAccepted: () => accepted++
    });
    assert.deepEqual(queued.schedulerWake, remote);
    if (change === 'revoke') pairing.abort();
    if (change === 'branch') f.bucket.schedulerSession = { sessionId: 'fork' };
    if (change === 'unavailable') delete f.o.ctx.remoteDeliverySignal;
    await sendPipeline.send(f.o, queued.text, 'ws', undefined, { ...queued, host: true, gateToken: 'slot-' + change });
    assert.deepEqual([accepted, skipped, modelCalls, f.notes.length, f.begins.length], [0, 1, 0, 0, 0], change);
    assert.deepEqual(f.bucket.display, []);
  }
  // A genuinely new user instruction can resume; host and automatic retries
  // cannot manufacture an instruction after the stop.
  {
    const f = fixture(); await f.turns.stop();
    let result;
    globalThis.__desktopSchedulerProvider = async () => { result = await attemptDesktop(f.turns); };
    await sendPipeline.send(f.o, 'new user request', 'ws');
    assert.equal(result, 42);
    assert.equal(f.notes.length, 1);
    await f.turns.stop();
    let rejected;
    globalThis.__desktopSchedulerProvider = async () => { try { await attemptDesktop(f.turns); } catch (e) { rejected = e.message; } };
    await sendPipeline.send(f.o, 'host event', 'ws', undefined, { host: true, gateToken: 'host-slot' });
    assert.match(rejected, /new user instruction/);
    assert.equal(f.notes.length, 1, 'host events must not create user instructions');
    rejected = undefined;
    await sendPipeline.send(f.o, 'notification', 'ws', undefined, { notification: { settled() {} } });
    assert.match(rejected, /new user instruction/);
    assert.equal(f.notes.length, 1, 'notifications must not create user instructions');
    f.bucket.display = [
      { id: 'human', role: 'user', content: 'old request', createdAt: 1 },
      { id: 'failed', role: 'assistant', content: '', error: 'failure', createdAt: 2 }
    ];
    const retried = deferred();
    globalThis.__desktopSchedulerProvider = async () => {
      try { await attemptDesktop(f.turns); } catch (e) { rejected = e.message; }
      retried.resolve();
    };
    assert.equal(execution.retry(f.o, 'ws').accepted, true);
    await retried.promise;
    assert.match(rejected, /new user instruction/);
    assert.equal(f.notes.length, 1, 'retry must not create a fresh user instruction');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.bucket.busy, false);
  }

  // A tool that started before steer retains its old snapshot across awaits;
  // fresh tools receive the new identity only after steer delivery succeeds.
  {
    const f = fixture(), providerEntered = deferred(), oldRelease = deferred(), newCapture = deferred(), providerFinish = deferred();
    const steering = deferred();
    f.bucket.piSession = { isStreaming: true, steer: () => steering.promise };
    let oldTurn, oldAfter, oldNested, oldRejected, freshTurn, outside, emitPi;
    globalThis.__desktopSchedulerProvider = async args => {
      emitPi = args.onPiEvent;
      emitPi({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'initial request' }] } });
      const old = scope.runAsCapturedSchedulerDesktopTurn(async () => {
        oldTurn = scope.currentSchedulerDesktopExecutionTurn();
        providerEntered.resolve();
        await oldRelease.promise;
        oldAfter = scope.currentSchedulerDesktopExecutionTurn();
        await scope.runAsCapturedSchedulerDesktopTurn(async () => { oldNested = scope.currentSchedulerDesktopExecutionTurn(); });
        try { await f.turns.use(oldAfter.sessionId, oldAfter.desktopTurnId, 'fixture', async () => 1); }
        catch (e) { oldRejected = e.message; }
      });
      await newCapture.promise;
      await scope.runAsCapturedSchedulerDesktopTurn(async () => { freshTurn = scope.currentSchedulerDesktopExecutionTurn(); });
      await scope.runOutsideAgentScope(() => scope.runAsCapturedSchedulerDesktopTurn(async () => {
        outside = scope.currentSchedulerDesktopExecutionTurn();
      }));
      await old;
      await providerFinish.promise;
    };
    const running = sendPipeline.send(f.o, 'initial request', 'ws');
    await providerEntered.promise;
    assert.equal(oldTurn.isDesktopCurrent(), true);
    const steerPromise = queueOps.sendNow(f.o, 'new instruction', 'ws');
    assert.equal(oldTurn.isDesktopCurrent(), false, 'old tool identity must end before steer awaits');
    assert.equal(f.bucket.desktopTurnId, undefined, 'no fresh identity exists while delivery is pending');
    steering.resolve(); assert.equal(await steerPromise, 'steered');
    assert.equal(f.bucket.desktopTurnId, undefined, 'queue acceptance must not authorize a tool from the old model response');
    emitPi({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'new instruction' }] } });
    newCapture.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(freshTurn);
    assert.notEqual(freshTurn.desktopTurnId, oldTurn.desktopTurnId);
    assert.equal(freshTurn.isDesktopCurrent(), true);
    oldRelease.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(oldAfter, oldTurn, 'an in-flight call cannot inherit the steered turn');
    assert.equal(oldNested, oldTurn, 'nested work must retain the original captured turn');
    assert.equal(oldAfter.isDesktopCurrent(), false);
    assert.match(oldRejected, /unavailable/);
    assert.equal(outside, undefined, 'background work cannot inherit scheduler desktop identity');
    assert.equal(scope.currentSchedulerDesktopExecutionTurn(), undefined, 'identity is not global');
    providerFinish.resolve(); await running;
    assert.equal(freshTurn.isDesktopCurrent(), false, 'turn settlement invalidates the identity');
  }

  {
    let current;
    const wake = deferred();
    await scope.runWithSchedulerDesktopTurnSource(() => current, async () => {
      const work = scope.runAsCapturedSchedulerDesktopTurn(async () => {
        assert.equal(scope.currentSchedulerDesktopExecutionTurn(), undefined);
        await wake.promise;
        return scope.runAsCapturedSchedulerDesktopTurn(async () => scope.currentSchedulerDesktopExecutionTurn());
      });
      current = { sessionId: 'orchestrator:ws', desktopTurnId: 'new', isDesktopCurrent: () => true };
      wake.resolve();
      assert.equal(await work, undefined, 'an invocation that began without a turn cannot acquire one later');
      const fresh = await scope.runAsCapturedSchedulerDesktopTurn(async () => scope.currentSchedulerDesktopExecutionTurn());
      assert.equal(fresh.desktopTurnId, 'new');
      const headless = await scope.runOutsideAgentScope(() =>
        scope.runAsCapturedSchedulerDesktopTurn(async () => scope.currentSchedulerDesktopExecutionTurn()));
      assert.equal(headless, undefined, 'headless execution cannot inherit an interactive desktop turn');
    });
  }

  // The installed Pi agent-core's real tool dispatch must preserve the
  // invocation snapshot across its own async tool execution boundary.
  {
    const entered = deferred(), wake = deferred();
    let current = { sessionId: 'orchestrator:ws', desktopTurnId: 'pi-old', isDesktopCurrent: () => true };
    let first, after;
    const tool = { name: 'fixture', label: 'fixture', description: 'fixture', parameters: Type.Object({}),
      execute: async () => scope.runAsCapturedSchedulerDesktopTurn(async () => {
        first = scope.currentSchedulerDesktopExecutionTurn(); entered.resolve(); await wake.promise;
        after = scope.currentSchedulerDesktopExecutionTurn();
        return { content: [{ type: 'text', text: 'ok' }], details: {} };
      }) };
    const call = scope.runWithSchedulerDesktopTurnSource(() => current, () => runToolCall(
      { id: 'call', name: 'fixture', arguments: {} },
      { tools: [tool], assistantMessage: { role: 'assistant', content: [] }, context: { messages: [], tools: [tool] } }
    ));
    await entered.promise;
    current = { sessionId: 'orchestrator:ws', desktopTurnId: 'pi-new', isDesktopCurrent: () => true };
    wake.resolve();
    const result = await call;
    assert.equal(result.isError, false);
    assert.equal(first.desktopTurnId, 'pi-old');
    assert.equal(after, first);
  }

  // Work originating in an already completed engine run must not acquire the
  // next run's live bucket identity merely because it wakes later.
  {
    const f = fixture(), wakeOld = deferred(), oldDone = deferred(), secondStarted = deferred(), finishSecond = deferred();
    let lateIdentity;
    globalThis.__desktopSchedulerProvider = async () => {
      void (async () => {
        await wakeOld.promise;
        await scope.runAsCapturedSchedulerDesktopTurn(async () => { lateIdentity = scope.currentSchedulerDesktopExecutionTurn(); });
        oldDone.resolve();
      })();
    };
    await sendPipeline.send(f.o, 'first turn', 'ws');
    globalThis.__desktopSchedulerProvider = async () => { secondStarted.resolve(); await finishSecond.promise; };
    const second = sendPipeline.send(f.o, 'second turn', 'ws');
    await secondStarted.promise;
    wakeOld.resolve(); await oldDone.promise;
    assert.equal(lateIdentity, undefined, 'a settled engine run cannot borrow the next turn');
    finishSecond.resolve(); await second;
  }

  // A rejected steer falling back to the queue must not re-record its old
  // instruction after a later Stop and thereby manufacture a new grant.
  {
    const f = fixture(), steering = deferred();
    f.bucket.busy = true;
    f.bucket.piSession = { isStreaming: true, steer: () => steering.promise };
    const sending = queueOps.sendNow(f.o, 'fallback message', 'ws');
    assert.equal(f.notes.length, 1);
    await f.turns.stop();
    steering.reject(new Error('steer rejected'));
    assert.equal(await sending, 'queued');
    const queued = f.bucket.queue[0];
    assert.equal(f.notes.length, 1);
    assert.equal(queued.id, f.notes[0].id);
    f.bucket.busy = false;
    let rejected;
    globalThis.__desktopSchedulerProvider = async () => { try { await attemptDesktop(f.turns); } catch (e) { rejected = e.message; } };
    await execution.drainQueue(f.o, f.bucket, 'ws');
    assert.match(rejected, /predates the latest stop/);
  }

  // Consumption may race ahead of the steer promise; a handled or rewritten
  // message must never be treated as a confirmed native user delivery.
  {
    const f = fixture(), providerEntered = deferred(), finish = deferred(), steering = deferred();
    f.bucket.piSession = { isStreaming: true, steer: () => steering.promise };
    let emitPi;
    globalThis.__desktopSchedulerProvider = async args => {
      emitPi = args.onPiEvent;
      emitPi({ type: 'message_start', message: { role: 'user', content: 'initial' } });
      providerEntered.resolve(); await finish.promise;
    };
    const running = sendPipeline.send(f.o, 'initial', 'ws');
    await providerEntered.promise;
    const pending = queueOps.sendNow(f.o, 'direct instruction', 'ws');
    emitPi({ type: 'message_start', message: { role: 'user', content: 'direct instruction' } });
    assert.equal(f.bucket.desktopTurnId, undefined, 'consumption alone cannot authorize before steer is accepted');
    steering.resolve('queued');
    assert.equal(await pending, 'steered');
    assert.ok(f.bucket.desktopTurnId, 'an accepted, consumed steer opens its own turn');
    f.bucket.piSession.steer = async () => 'handled';
    assert.equal(await queueOps.sendNow(f.o, 'handled command', 'ws'), 'steered');
    emitPi({ type: 'message_start', message: { role: 'user', content: 'handled command' } });
    assert.equal(f.bucket.desktopTurnId, undefined, 'handled input does not authorize desktop use');
    f.bucket.piSession.steer = async () => 'queued';
    assert.equal(await queueOps.sendNow(f.o, '/expanded', 'ws'), 'steered');
    emitPi({ type: 'message_start', message: { role: 'user', content: 'expanded by an input handler' } });
    assert.equal(f.bucket.desktopTurnId, undefined, 'unmatched transformed input fails closed');
    finish.resolve(); await running;
  }

  {
    const f = fixture(), providerEntered = deferred(), finish = deferred(), first = deferred(), second = deferred();
    let calls = 0, emitPi;
    f.bucket.piSession = { isStreaming: true, steer: () => (++calls === 1 ? first.promise : second.promise) };
    globalThis.__desktopSchedulerProvider = async args => {
      emitPi = args.onPiEvent;
      emitPi({ type: 'message_start', message: { role: 'user', content: 'initial' } });
      providerEntered.resolve(); await finish.promise;
    };
    const running = sendPipeline.send(f.o, 'initial', 'ws');
    await providerEntered.promise;
    const a = queueOps.sendNow(f.o, 'same text', 'ws');
    const b = queueOps.sendNow(f.o, 'same text', 'ws');
    second.resolve('queued'); await b;
    emitPi({ type: 'message_start', message: { role: 'user', content: 'same text' } });
    assert.equal(f.bucket.desktopTurnId, undefined, 'one of two identical pending inputs cannot authorize the later input');
    first.resolve('queued'); await a;
    assert.equal(f.bucket.desktopTurnId, undefined);
    emitPi({ type: 'message_start', message: { role: 'user', content: 'same text' } });
    assert.ok(f.bucket.desktopTurnId, 'both identical native messages have now been consumed');
    finish.resolve(); await running;
  }

  assert.deepEqual(queueOps.collectRestoredQueue([{ id: 'host', role: 'user', content: 'event', queued: true, host: true }]),
    [{ id: 'host', text: 'event', host: true }]);
  console.log('scheduler desktop turns: acceptance, queued stop, new instruction, host/retry and steer snapshots passed');
} finally {
  await new Promise(resolve => setImmediate(resolve));
  for (const log of sessionLogsForTests) await log.dispose();
  delete globalThis.__desktopSchedulerProvider;
  removeWorkspaceFixture(temp, 'scheduler-desktop-turns-');
}
