/** Durable ordinary delegations. Uses a private temporary userData, real SQLite transactions and real semantic logs. */
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const tmp = createFixtureDirectory(process.cwd(), 'queue-');
const recoveries = [];
channel('muster:scheduler-delivery').subscribe(event => { if (event.kind === 'queue') recoveries.push(event); });
const compile = createSharedCompiler(process.cwd(), tmp);
const load = file => import(pathToFileURL(compile(file)).href);
const queue = await load('main/tasks/delegateQueue.ts');
const { DelegateRecovery } = await load('main/tasks/delegateRecovery.ts');
const { delegateCreationKey, delegateRequest } = await load('main/tasks/delegateIdentity.ts');
const { semanticOperationsFor } = await load('main/runtimeKernel/semanticOperations.ts');
const { userDataStorage } = await load('main/runtimeKernel/storageRootResolver.ts');
const { workerTaskMessageId } = await load('shared/workerDelivery.ts');
const { validateObserveMode } = await load('shared/sessionToolArgs.ts');
const { runWithToolInvocation } = await load('main/runtimeKernel/toolInvocation.ts');
const { runWithDeliveryOrigin } = await load('main/agent/orchestrator/deliveryOrigin.ts');
const {
  isSchedulerInvocation, runAsAgentSession, runAsAgentWorkspace, runAsSchedulerTool,
  currentAgentSessionId, currentAgentWorkspaceId
} = await load('main/agent/agentScope.ts');

const userData = path.join(tmp, 'fixture');
const root = path.join(tmp, 'ws');
fs.mkdirSync(root);
const workspace = { id: 'w', path: root };
let config = { workspaces: [workspace], defaultRuntime: 'pi', activeWorkspaceId: 'w' };
const rows = [];
const configListeners = new Set();
const ctx = {
  config: { get: () => config, onChanged(callback) { configListeners.add(callback); return () => configListeners.delete(callback); } },
  sessions: { listByWorkspace: ws => rows.filter(row => row.workspaceId === ws), get: id => rows.find(row => row.id === id),
    peek: id => rows.find(row => row.id === id), sessionScopeToken: id => rows.find(row => row.id === id),
    isChatRuntime: runtime => runtime === 'pi' }
};
let owner, handle;
const mount = legacy => {
  owner = new DelegateRecovery(ctx, userData, legacy);
  handle = queue.attachDelegateQueue(owner);
};
const reboot = async legacy => { await handle.shutdown(); assert.equal(configListeners.size, 0); mount(legacy); };
const refresh = () => { for (const notify of configListeners) notify(); };
const drain = () => queue.drainDelegateQueue('w');
const asCaller = (actor, fn) => runAsAgentWorkspace('w', () => runAsAgentSession(actor, fn));
const asScheduler = (fn, patch = {}) => runAsAgentWorkspace('w', () => runAsSchedulerTool(() =>
  runWithToolInvocation({ sessionId: 'workspace-w', schedulerSessionId: 'workspace-w', toolCallId: 'call',
    turnId: 't', actionId: '1', ...patch }, fn), { origin: { schedulerSessionId: 'workspace-w', ...patch } }));
const task = (creationKey, extra = {}) => ({ isolate: false, task: 'private ' + creationKey,
  creationKey, workspaceId: 'w', skipConcurrencyQueue: true, ...extra });
const enqueue = (id, fields) => queue.enqueueDelegate(ctx, 'w', task(id, fields));
const read = q => queue.observeQueuedDelegate(ctx, q.queueId, 'w', true);
const cancel = (q, revision = q.queueRevision) => queue.cancelDelegateRequest(ctx, q.queueId, revision, true);
const pending = q => owner.pending.get(q.queueId);
const db = () => new DatabaseSync(userDataStorage(userData).file('event-log'));
const registered = row => {
  const session = { id: row.reservedId, type: 'terminal', runtime: 'pi', lifecycle: 'idle', workspaceId: row.workspaceId,
    meta: { creationKey: row.creationKey, delegateRequestHash: row.fingerprint } };
  rows.push(session);
  return session;
};
const start = input => {
  const control = input.queueControl;
  control.creating();
  const session = registered([...owner.pending.values()].find(item => item.reservedId === control.sessionId));
  session.parentSessionId = input.parentSessionId;
  control.registered(session);
  return session;
};
const complete = input => {
  const session = start(input);
  input.queueControl.submitting('gui');
  input.queueControl.delivered();
  return { session, notified: false };
};

try {
  mount();
  assert.throws(() => validateObserveMode({ queueId: 'q', sessionId: 's' }));
  assert.throws(() => validateObserveMode({ queueId: 'q', mode: 'directory' }));
  assert.throws(() => validateObserveMode({ queueId: '', workspaceId: 'w' }));
  validateObserveMode({ queueId: 'q', workspaceId: 'w', mode: 'detail' });
  const key = asScheduler(() => delegateCreationKey('w'));
  assert.equal(key, asScheduler(() => delegateCreationKey('w')));
  for (const patch of [{ turnId: '2' }, { actionId: '2' }, { schedulerSessionId: 'fork' }]) {
    assert.notEqual(key, asScheduler(() => delegateCreationKey('w'), patch));
  }
  assert.notEqual(delegateCreationKey('w'), delegateCreationKey('w'));
  assert.notEqual(delegateRequest(task('key')).fingerprint, delegateRequest(task('key', { force: true })).fingerprint);

  const parent = { id: 'p', workspaceId: 'w', type: 'terminal', runtime: 'pi', createdAt: 1, lifecycle: 'idle' };
  rows.push(parent);
  const first = asScheduler(() => enqueue('scheduler'));
  const attachment = { id: 'a', name: 'one.bin', data: 'YWJj', mimeType: 'application/octet-stream' };
  const desktop = enqueue('desktop', { attachments: [attachment], desktopUserInstruction: true });
  assert.equal(enqueue('desktop', { attachments: [attachment], desktopUserInstruction: true }).queueId, desktop.queueId);
  attachment.data = 'ZA==';
  assert.throws(() => enqueue('desktop', { attachments: [attachment], desktopUserInstruction: true }), /different input/);
  const child = asCaller('p', () => enqueue('child', { parentSessionId: 'p', characterId: 'quantum' }));
  const workflow = enqueue('workflow', { queueOwner: 'workflow', isCancelled: () => false });
  const cli = enqueue('cli', { queueOwner: 'cli-run' });
  assert.equal(owner.store.get(workflow.queueId), undefined);
  assert.equal(owner.store.get(cli.queueId), undefined);
  const ordinary = enqueue('cli:still-an-ordinary-request');
  assert.equal(read(ordinary).status, 'queued');
  assert.equal(cancel(ordinary).cancelled, true);
  let protectedHandovers;
  ctx.sessions.sweepUnclaimedHandovers = reserved => { protectedHandovers = reserved; };
  const reservedId = '7ccea81f-fc46-47c7-8c80-57f164661ac1';
  const handover = path.join(userDataStorage(userData).resolve('app', 'session-handovers'), reservedId);
  fs.mkdirSync(handover, { recursive: true });
  fs.writeFileSync(path.join(handover, 'history.md'), 'fixture handover');
  const canvas = enqueue('canvas:' + reservedId, { reservedSessionId: reservedId, desktopUserInstruction: true });
  assert.throws(() => enqueue('credential', { extensionMeta: { apiKey: 'never save me' } }), /credential/);
  assert.throws(() => enqueue('image-file', { attachments: [{ ...attachment, sourcePath: root }] }), /Reattach/);
  assert.equal(owner.store.find('w', 'credential'), undefined);
  assert.throws(() => queue.observeQueuedDelegate(ctx, first.queueId), /authority/);
  assert.throws(() => asCaller('p', () => queue.observeQueuedDelegate(ctx, first.queueId)), /authority/);
  assert.throws(() => asScheduler(() => queue.observeQueuedDelegate(ctx, first.queueId), { schedulerSessionId: 'fork' }), /authority/);
  assert.throws(() => asScheduler(() => queue.observeQueuedDelegate(ctx, first.queueId), { remote: true }), /authority/);
  assert.equal(asCaller('p', () => queue.observeQueuedDelegate(ctx, child.queueId)).status, 'queued');
  parent.expertFriend = { state: 'disabled' };
  assert.throws(() => asCaller('p', () => queue.observeQueuedDelegate(ctx, child.queueId)), /authority/);
  delete parent.expertFriend;
  assert.equal(asScheduler(() => queue.listDelegationReceipts(ctx, 'w')).length, 4);
  assert.equal(asCaller('p', () => queue.listDelegationReceipts(ctx, 'w')).length, 1);
  assert(!JSON.stringify(read(desktop)).includes('private'));
  const ordered = [first.queueId, desktop.queueId, child.queueId];
  process.env.MUSTER_DELIVERY_DRAIN = '1';
  await reboot();
  assert.throws(() => enqueue('new-while-draining'), /delivery_paused/);
  assert.equal(asScheduler(() => enqueue('scheduler')).queueId, first.queueId);
  await assert.rejects(asScheduler(() => queue.admitDelegate(ctx, task('direct-while-draining',
    { extensionMeta: { workerCompletionNotice: 'silent' } }), () => assert.fail('must not launch'))), /delivery_paused/);
  assert.equal(read(ordinary).status, 'cancelled');
  assert(protectedHandovers.has(reservedId), 'orphan cleanup sees queued handovers before it starts');
  assert.equal(cancel(canvas).cancelled, true);
  assert.deepEqual(queue.listDelegateQueue('w').map(row => row.queueId), ordered);
  assert.deepEqual(queue.listDelegateSourceUses('w').map(row => row.queueId), ordered);
  const calls = [];
  queue.bindDelegateRunner(async (_ctx, input) => {
    calls.push({ id: input.creationKey, actor: currentAgentSessionId(), ws: currentAgentWorkspaceId(),
      scheduler: isSchedulerInvocation(), select: input.select, data: input.attachments?.[0].data, character: input.characterId });
    return complete(input);
  });
  await drain();
  assert.equal(calls.length, 0, 'mount waits for the runtime admission barrier');
  handle.start();
  await Promise.all([drain(), drain()]);
  delete process.env.MUSTER_DELIVERY_DRAIN;
  assert.deepEqual(calls.map(row => [row.id, row.actor, row.ws, row.scheduler, row.select]), [
    ['scheduler', undefined, 'w', true, false], ['desktop', undefined, 'w', false, false], ['child', 'p', 'w', false, false]
  ]);
  assert.equal(calls[1].data, 'YWJj');
  assert.equal(calls[2].character, 'quantum');
  assert.equal(read(desktop).status, 'handedOff');
  assert.equal(cancel(read(desktop)).cancelled, false);
  const firstDb = db();
  assert.equal(firstDb.prepare('SELECT count(*) AS n FROM delegate_queue_files').get().n, 0);
  assert.equal(firstDb.prepare('SELECT count(*) AS n FROM delegate_queue WHERE payload IS NOT NULL').get().n, 0);
  firstDb.close();
  await reboot();
  assert.equal(queue.listDelegateQueue('w').length, 0);
  assert.equal(read(first).status, 'handedOff');
  assert.equal(asScheduler(() => queue.observeQueuedDelegate(ctx, first.queueId)).sessionId, read(first).sessionId);

  // Both cancellation races use the same revision gate. No fallback to terminal interruption.
  const claimed = enqueue('claimed');
  queue.bindDelegateRunner(async (_ctx, input) => {
    assert.equal(queue.activeWorkerCount(ctx, 'w'), 1);
    assert.equal(cancel(claimed).conflict, true);
    assert.equal(queue.listDelegateSourceUses('w').length, 1);
    const session = start(input);
    session.lifecycle = 'working';
    assert.equal(queue.activeWorkerCount(ctx, 'w'), 1, 'a registered Worker replaces its reservation');
    const current = read(claimed);
    assert.equal(current.step, 'registered');
    assert.equal(cancel(current).cancelled, true);
    assert.throws(() => input.queueControl.submitting('gui'));
    session.lifecycle = 'idle';
    throw new Error('stopped');
  });
  handle.start();
  await drain();
  assert.equal(read(claimed).status, 'cancelled');
  const submitted = enqueue('submitted');
  queue.bindDelegateRunner(async (_ctx, input) => {
    start(input);
    input.queueControl.submitting('pty');
    assert.equal(cancel(read(submitted)).cancelled, false);
    throw new Error('lost launch receipt');
  });
  await drain();
  assert.equal(read(submitted).issue, 'delivery_unknown');
  assert.equal(queue.listDelegateProblems('w').length, 1);
  assert.equal(queue.listDelegateProblems('w')[0].sessionId, read(submitted).sessionId);
  assert(!JSON.stringify(queue.listDelegateProblems('w')).includes('private'));
  assert.equal(cancel(read(submitted)).dismissed, true);
  assert.equal(queue.listDelegateProblems('w').length, 0);

  // Restart at every ambiguous boundary. The journal, never process absence, decides whether handoff is proven.
  const prepare = (id, step, hasSession, options = {}) => {
    const q = enqueue(id, options), row = pending(q);
    const session = hasSession ? registered(row) : undefined;
    owner.update(row, { state: 'launching', step, sessionId: session?.id });
    return q;
  };
  const resumable = prepare('retry-first', 'registered', true);
  Object.assign(ctx.sessions.get(read(resumable).sessionId), { firstSignalAt: Date.now(), activity: { kind: 'idle', event: 'gui-open' } });
  const userTookOver = prepare('manual-turn', 'registered', true);
  const unclaimed = prepare('not-started', 'claimed', false);
  const unknownTree = prepare('worktree', 'creating', false, { isolate: true });
  const pty = prepare('uncertain-pty', 'pty', true);
  const projected = prepare('projected-pty', 'registered', true);
  const earlierLaunch = read(projected).sessionId;
  ctx.sessions.peek = id => id === earlierLaunch ? { ...ctx.sessions.get(id), runtime: 'cli', runtimeStartedAt: 1 } : undefined;
  const gui = prepare('uncertain-gui', 'gui', true);
  const committed = prepare('accepted', 'gui', true);
  const legacy = prepare('mail', 'registered', true);
  const legacyId = read(legacy).sessionId;
  const guiId = read(committed).sessionId;
  const messageId = workerTaskMessageId(guiId);
  await semanticOperationsFor({}, guiId, userData).run('gui.task', messageId, [messageId], async () => ({ messageId }), () => true);
  const ambiguous = prepare('dispatching', 'registered', true);
  const ambiguousId = read(ambiguous).sessionId;
  const unknownMessage = workerTaskMessageId(ambiguousId);
  await assert.rejects(semanticOperationsFor({}, ambiguousId, userData).run('gui.task', unknownMessage, [unknownMessage],
    async () => { throw Object.assign(new Error('lost response'), { deliveryUncertain: true }); }, () => true));
  await reboot(row => row.id === legacyId);
  assert.equal(read(unknownTree).issue, 'resource_unknown');
  assert.equal(read(projected).issue, 'resource_unknown', 'dormant projection cannot erase raw PTY launch evidence');
  for (const q of [pty, gui, ambiguous]) assert.equal(read(q).issue, 'delivery_unknown');
  for (const q of [legacy, committed]) assert.equal(read(q).status, 'handedOff');
  assert.ok(recoveries.some(e => e.outcome === 'blocked' && e.reason === 'delivery_unknown'));
  assert.ok(recoveries.some(e => e.outcome === 'handedOff'));
  assert.ok(recoveries.some(e => e.outcome === 'queued'));
  assert.doesNotMatch(JSON.stringify(recoveries), /queueId|sessionId|workspaceId|private /);
  assert.deepEqual(queue.listDelegateQueue('w').map(q => q.queueId), [resumable.queueId, userTookOver.queueId, unclaimed.queueId]);
  ctx.sessions.get(read(userTookOver).sessionId).phase = { value: 'done', source: 'user' };
  const reusedId = read(resumable).sessionId;
  queue.bindDelegateRunner(async (_, input) => {
    if (input.creationKey !== 'retry-first') return complete(input);
    assert.equal(input.queueControl.sessionId, reusedId);
    input.queueControl.submitting('gui');
    input.queueControl.delivered();
    return { session: ctx.sessions.get(reusedId), notified: false };
  });
  handle.start();
  await drain();
  assert.equal(read(resumable).status, 'handedOff');
  assert.equal(read(resumable).sessionId, reusedId);
  assert.equal(read(userTookOver).issue, 'binding_changed', 'manual activity before claim must block replay');
  assert.equal(read(unclaimed).status, 'handedOff');

  // A failed write never creates a public slot. A corrupted snapshot is isolated from unrelated queued work.
  const lock = db();
  lock.exec('BEGIN IMMEDIATE');
  assert.throws(() => enqueue('locked'), /locked|busy/i);
  lock.exec('ROLLBACK');
  assert.equal(queue.listDelegateQueue('w').length, 0);
  assert.equal(owner.store.find('w', 'locked'), undefined);
  lock.exec("CREATE TRIGGER full_disk BEFORE INSERT ON delegate_queue_files BEGIN SELECT RAISE(ABORT,'database or disk is full'); END");
  assert.throws(() => enqueue('full', { attachments: [attachment] }), /disk is full/);
  lock.exec('DROP TRIGGER full_disk');
  assert.equal(owner.store.find('w', 'full'), undefined);
  const busyClaim = enqueue('busy-on-claim');
  let deliveries = 0;
  queue.bindDelegateRunner(async (_, input) => { deliveries++; return complete(input); });
  lock.exec('BEGIN IMMEDIATE');
  await drain();
  assert.equal(deliveries, 0);
  assert.equal(queue.listDelegateQueue('w')[0].queueId, busyClaim.queueId);
  lock.exec('ROLLBACK');
  await drain();
  assert.equal(read(busyClaim).status, 'handedOff');
  const busyCommit = enqueue('busy-on-ack');
  queue.bindDelegateRunner(async (_, input) => {
    deliveries++;
    start(input);
    input.queueControl.submitting('pty');
    lock.exec('BEGIN IMMEDIATE');
    input.queueControl.delivered();
  });
  await drain();
  assert.equal(read(busyCommit).step, 'pty');
  lock.exec('ROLLBACK');
  await drain();
  assert.equal(read(busyCommit).status, 'handedOff');
  assert.equal(deliveries, 2, 'retry only the receipt when submission already occurred');
  queue.bindDelegateRunner(async (_, input) => complete(input));
  const corrupt = enqueue('corrupt', { attachments: [attachment] });
  const version = enqueue('version');
  const valid = enqueue('healthy');
  lock.prepare('DELETE FROM delegate_queue_files WHERE queue_id=?').run(corrupt.queueId);
  lock.prepare("UPDATE delegate_queue SET payload='{}' WHERE queue_id=?").run(version.queueId);
  lock.close();
  await reboot();
  handle.start();
  await drain();
  assert.equal(read(version).issue, 'snapshot_unavailable');
  assert.equal(read(corrupt).issue, 'snapshot_unavailable');
  assert.equal(read(valid).status, 'handedOff');

  // Revalidate identity, membership and physical paths even when IDs and names do not change.
  const changed = asCaller('p', () => enqueue('retired-parent', { parentSessionId: 'p' }));
  parent.archived = true;
  await drain();
  assert.equal(read(changed).issue, 'binding_changed');
  parent.archived = false;
  const updated = enqueue('defaults');
  config.defaultRuntime = 'other';
  config.runtimeOverrides = { pi: { enabled: false } };
  await drain();
  assert.equal(read(updated).issue, 'binding_changed');
  config.defaultRuntime = 'pi';
  config.runtimeOverrides = {};
  const moved = enqueue('replaced');
  fs.renameSync(root, root + '-old');
  fs.mkdirSync(root);
  await drain();
  assert.equal(read(moved).issue, 'binding_changed');

  const retry = enqueue('retry');
  let attempts = 0;
  queue.bindDelegateRunner(async () => { attempts++; throw new Error('safe preflight failure'); });
  await drain();
  assert.equal(read(retry).attempts, 1);
  await reboot();
  handle.start();
  await drain();
  await drain();
  await drain();
  assert.equal(attempts, 4);
  assert.equal(read(retry).status, 'failed');
  assert.equal(read(retry).attempts, 4);
  // A new request may explicitly link to a stopped preflight, never to an ambiguous old submission.
  const replacement = task('new-request', { previousQueueId: retry.queueId, desktopUserInstruction: true });
  const replace = input => queue.admitDelegate(ctx, input, async captured => {
    const queued = queue.enqueueDelegate(ctx, 'w', captured);
    return { ...queued, notified: false, queued: true };
  });
  await assert.rejects(replace({ ...replacement, previousQueueId: submitted.queueId }), /unverified effects/);
  await assert.rejects(asCaller('p', () => replace({ ...replacement, desktopUserInstruction: false })), /inaccessible/);
  const newRequest = await replace(replacement);
  assert.equal(read(newRequest).previousQueueId, retry.queueId);
  assert.equal(read(retry).replacementRequestId, 'new-request');
  await assert.rejects(replace({ ...replacement, creationKey: 'second-new-key' }), /already replaced/);
  cancel(newRequest);
  const remoteScope = 'a'.repeat(64);
  ctx.isRemoteDeliveryAuthorized = scope => scope === remoteScope;
  const remote = execute => asScheduler(execute, { remote: true, remoteScope });
  assert.throws(() => asScheduler(() => enqueue('missing-remote-scope'), { remote: true }), /authority/);
  const remoteItem = remote(() => enqueue('scope-check'));
  assert.throws(() => asScheduler(() => queue.observeQueuedDelegate(ctx, remoteItem.queueId)), /authority/);
  assert.throws(() => asScheduler(() => queue.observeQueuedDelegate(ctx, remoteItem.queueId),
    { remote: true, remoteScope: 'b'.repeat(64) }), /authority/);
  assert.equal(remote(() => queue.observeQueuedDelegate(ctx, remoteItem.queueId)).status, 'queued');
  await runWithDeliveryOrigin({ schedulerSession: { sessionId: 'workspace-w' } }, 'w', 't-native', undefined, true,
    async () => {
      assert.equal(asScheduler(() => queue.observeQueuedDelegate(ctx, remoteItem.queueId)).status, 'queued');
      assert.throws(() => asScheduler(() => queue.observeQueuedDelegate(ctx, first.queueId)), /authority/);
      const native = asScheduler(() => enqueue('native-turn'));
      assert.equal(pending(native).remoteScope, remoteScope);
      cancel(native);
    }, { remoteScope });
  await reboot();
  queue.bindDelegateRunner(async (_, input) => complete(input));
  handle.start();
  await drain();
  assert.equal(read(remoteItem).status, 'handedOff');
  for (const channel of ['gui', 'pty']) {
    const lateRevocation = remote(() => enqueue('revoke-' + channel));
    queue.bindDelegateRunner(async (_, input) => {
      start(input);
      ctx.isRemoteDeliveryAuthorized = () => false;
      input.queueControl.submitting(channel);
      assert.fail('A revoked grant must not reach first delivery.');
    });
    await drain();
    assert.equal(read(lateRevocation).issue, 'binding_changed');
    assert.equal(read(lateRevocation).step, 'registered');
    assert.ok(read(lateRevocation).sessionId);
    ctx.isRemoteDeliveryAuthorized = scope => scope === remoteScope;
  }
  const revoked = remote(() => enqueue('revoked'));
  ctx.isRemoteDeliveryAuthorized = () => { throw new Error('binding unavailable'); };
  await reboot();
  handle.start();
  await drain();
  assert.equal(read(revoked).issue, 'binding_changed');
  assert.throws(() => remote(() => queue.observeQueuedDelegate(ctx, revoked.queueId)), /authority/);
  assert.equal(cancel(read(revoked)).dismissed, true);
  // A queued subagent is bound to the approved instruction, even after a restart.
  ctx.sessions.peek = ctx.sessions.get; // retire the earlier single-PTY probe
  parent.meta = { workerCompletionNotice: 'enabled' };
  parent.workerDelivery = { assignmentId: 'worker:p', round: 1, revision: 1, deliveryRef: 'v1',
    requirementsRef: 'q1', review: 'working', origin: { inputId: 'm1', requestId: 'work' } };
  const revised = asCaller('p', () => enqueue('changed-instruction', { parentSessionId: 'p' }));
  parent.workerDelivery = { ...parent.workerDelivery, revision: 2, deliveryRef: 'v2', requirementsRef: 'q2' };
  let launched = 0;
  queue.bindDelegateRunner(async (_, input) => { launched++; return complete(input); });
  await reboot();
  handle.start();
  await drain();
  assert.equal(launched, 0, 'the new requirements cannot authorize an old queued creation');
  assert.equal(read(revised).issue, 'binding_changed');
  const unchanged = asCaller('p', () => enqueue('new-evidence', { parentSessionId: 'p' }));
  parent.workerDelivery = { ...parent.workerDelivery, revision: 3, deliveryRef: 'v3' };
  await drain();
  assert.equal(read(unchanged).status, 'handedOff', 'evidence alone does not change the task grant');
  const closed = enqueue('closed');
  config = { ...config, workspaces: [], closedWorkspaces: [workspace] };
  refresh();
  await reboot();
  handle.start();
  await drain();
  assert.equal(pending(closed).state, 'queued');
  queue.bindDelegateRunner(async (_, input) => complete(input));
  config = { ...config, workspaces: [workspace], closedWorkspaces: [] };
  refresh();
  await drain();
  assert.equal(read(closed).status, 'handedOff');
  // A receiver may be occupied by its own jobs. No lifecycle event will arrive
  // on the coordinator when that capacity frees up.
  const localBusy = { id: 'busy-local', workspaceId: 'w', type: 'terminal', lifecycle: 'working' };
  rows.push(localBusy);
  let probes = 0;
  ctx.deviceDispatch = {
    hasConnectedShare: () => true, effectiveLimit: () => 1, startingJobs: () => [],
    reserve: async (input, job, onBusy) => {
      assert.equal(input.task, 'private device-wait');
      assert.equal(job, pending(waiting).reservedId);
      if (++probes === 1) { onBusy(); return; }
      return { finish() {} };
    }
  };
  // An unreadable head must be quarantined even when the only free slot is remote.
  const damaged = asScheduler(() => enqueue('device-damaged'));
  const damagedDb = db();
  try { damagedDb.prepare("UPDATE delegate_queue SET payload='{}' WHERE queue_id=?").run(damaged.queueId); }
  finally { damagedDb.close(); }
  const waiting = asScheduler(() => enqueue('device-wait'));
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await drain();
    assert.equal(read(damaged).issue, 'snapshot_unavailable');
    assert.equal(probes, 1);
    assert.equal(read(waiting).status, 'queued');
    mock.timers.tick(10_000);
    assert.equal(probes, 2, 'retry the queue head even while the coordinator is still occupied');
    await drain();
    assert.equal(read(waiting).status, 'handedOff');
    assert.equal(probes, 2);
  } finally {
    mock.timers.reset();
    delete ctx.deviceDispatch;
    rows.splice(rows.indexOf(localBusy), 1);
  }
  const removed = enqueue('removed');
  config.workspaces = [];
  refresh();
  assert.equal(owner.store.get(removed.queueId).state, 'cancelled');
  assert.equal(queue.listDelegateQueue('w').length, 0);
  await handle.shutdown();
  await handle.shutdown();
  assert.throws(() => enqueue('late'), /workspace|工作区|closing/i);
  console.log('delegate-recovery: durable FIFO, identity, strict receipts, cancellation, retries, loss and reauthorization passed');
} finally {
  await handle?.shutdown();
  queue.resetDelegateQueueForTests();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
