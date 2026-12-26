/** From real sessions.create through GUI routing, the event pump, mailbox wakes and reviewed rounds. */
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

// Redirect SessionService startup sweeps and optional skill discovery to a disposable home.
await using sandbox = createTemporaryFixture('gui-binding-home-');
const { tmpdir, homedir } = os;
os.tmpdir = os.homedir = () => sandbox.path;
sandbox.defer(() => Object.assign(os, { tmpdir, homedir }));
await using f = deliveryFixture();
const { ctx, load, root, store, service, sessionsHost, scheduler, messages, ledger, branch, ws, flush, review } = f;
const userData = path.join(root, 'userdata');
const original = Module._load;
Module._load = function(name) {
  if (name === '@earendil-works/pi-coding-agent') return {
    getAgentDir: () => root, DefaultResourceLoader: class { async reload() {} getSkills() { return { skills: [] }; } }
  };
  if (name === '../../turnChanges/runtime') return { turnChanges: () => ({ begin: (_owner, id) => {
    const summary = { id, state: 'collecting', files: [], warnings: [] };
    return { summary, ready: Promise.resolve(), toolStart() {}, toolEnd() {}, finish: async () => ({ ...summary, state: 'ready' }) };
  } }) };
  return original.apply(this, arguments);
};
f.defer(() => { Module._load = original; });
const { SessionsService } = load('main/sessions.ts');
const { AgentSessionHost } = load('main/agentSession/host.ts');
const { attachMailboxWakes, flushMailboxWake, holdMailboxWake } = load('main/messages/wake.ts');
const { workerTaskMessageId } = load('shared/workerDelivery.ts');
const providers = ['first', 'backup'];
const config = { ...ctx.config.get(), defaultRuntime: 'pi', agentRules: [],
  llm: { activeProviderId: 'first', activeModelId: 'fixture', providers: providers.map(id => ({
    id, name: id, apiKey: 'fixture-' + id, baseUrl: 'http://127.0.0.1:1/v1', models: [{ id: 'fixture', name: 'Fixture' }]
  })) },
  workerRoutingByWorkspace: { [ws]: { revision: 1, tiers: [{
    id: 'team', name: 'Team', description: 'Work', fallbackTierIds: [], members: providers.map(providerId => ({
      id: providerId, enabled: true, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui',
        model: { providerId, modelId: 'fixture' } }
    }))
  }] } }
};
Object.assign(ctx.config, { get: () => config, effectiveMcp: () => ({ servers: [] }), update: patch => Object.assign(config, patch) });
const runtime = { id: 'pi', surface: 'chat', enabled: true };
ctx.runtimes = { list: () => [runtime], get: id => id === 'pi' ? runtime : undefined };
ctx.orchestrator.isBusy = () => true;
ctx.store = store;
ctx.pty = { isRunning: () => false, getStatus: () => 'idle' };
const sessions = ctx.sessions = new SessionsService(store, ctx.pty, ctx.config, ctx.getWindow, { push() {} },
  { report() {}, clearSession() {} }, ctx.runtimes);
f.defer(() => { sessions.stopMonitoring(); sessions.cancelPersist(); });
const host = ctx.agentSessions = new AgentSessionHost(ctx, { userDataDir: userData });
sessions.bindAgentSessions(host);
sessions.setChatSessionBridge({ open: s => host.open(s), close: (id, opts) => host.close(id, opts), release: id => host.release(id) });
const sent = [], pushes = [], errors = [];
host.registerDriver({
  runtimeId: 'pi', supportsImages: false, supportsSeed: false, modelOverridePolicy: 'reconnect', thinkingPolicy: 'hot',
  probe: async () => ({ status: 'available', problems: [] }),
  async connect() {
    const events = new PassThrough({ objectMode: true });
    return {
      events, async send(text, _images, _params, authority) { sent.push({ events, text, authority }); },
      async abort() { events.end(); }, async close() { events.end(); }
    };
  }
});
const stopDelivery = service.attach();
f.defer(stopDelivery);
const off = host.onPush(p => {
  if (p.kind === 'error') errors.push(p.message);
  if (p.kind !== 'busy' || p.busy !== false) return;
  const last = host.observe(p.sessionId)?.lastReply;
  pushes.push(last);
  service.observeGuiTurn(p.sessionId, () => last);
});
f.defer(off);
const wake = attachMailboxWakes(ctx);
f.defer(async () => { wake(); await host.closeAll(); await wake.drain(); });
const wait = async (what, condition) => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(what + ' timed out. GUI errors ' + JSON.stringify(errors));
    await delay(5);
  }
};

const source = 'Work offline and do not publish.';
messages.set('request', { id: 'request', role: 'user', content: source + '\nPrivate unrelated line.' });
const result = await scheduler(() => sessionsHost['sessions.create'](ctx, {
  task: 'Check the report', name: 'Review', isolation: 'shared', select: false, target: { tierId: 'team' },
  requirements: { sources: ['current:1'], criteria: [
    { id: 'turn', kind: 'receipt', receipt: 'turn.completed', description: 'Check execution' }
  ] }
}), 'request');
const row = sessions.peek(result.sessionId);
assert.ok(row && result.requirementsRef && result.deliveryRef);
const d = () => row.workerDelivery;
const notices = () => ledger().filter(item => item.from === 'host' && item.meta?.deliveryRound);
const execution = () => {
  const entry = host.entries.get(row.id);
  assert.equal(entry.busy, true);
  assert.equal(d().execution.turnId, entry.activeExecutionTurnId);
  assert.equal(d().execution.replyId, entry.assistant.id);
  assert.equal(d().execution.requirementsRef, result.requirementsRef);
  assert.equal(d().execution.round, d().round);
  assert.equal(entry.deliveryAuthority?.isCurrent(), true);
  assert.ok(sent.at(-1).text.includes(source));
  assert.ok(!sent.at(-1).text.includes('Private unrelated line.'));
  return d().execution;
};
await wait('R1 engine', () => sent.length === 1);
const first = execution();
assert.equal(first.inputId, workerTaskMessageId(row.id));
assert.equal(d().origin.inputId, first.inputId);
assert.equal(d().origin.schedulerSessionId, branch);
assert.equal(d().round, 1);
assert.equal(d().review, 'working');
assert.equal(d().requirementsRef, result.requirementsRef);
assert.equal(JSON.stringify(store.loadSessions()).includes(source), false);

sent[0].events.write({ type: 'error', message: 'Quota exhausted', workerFailure: { reason: 'quota', boundary: 'settled' } });
await wait('R1 replacement', () => sent.length === 2);
const replacement = execution();
assert.notEqual(replacement.replyId, first.replyId);
assert.notEqual(replacement.turnId, first.turnId);
assert.match(replacement.inputId, /^worker-route-/);
assert.match(sent[1].text, /Host Worker continuation/);
assert.equal(row.workerRouting.attempts[0].reason, 'quota');
assert.equal(row.modelOverride.providerId, 'backup');
assert.equal(d().round, 1);
assert.equal(d().origin.inputId, first.inputId);
assert.equal(d().turn, undefined);
assert.equal(notices().length, 0);
sessions.setPhase(row.id, { value: 'done', source: 'model' });
await flush(row);
assert.equal(d().declaration.executionId, replacement.turnId);
assert.equal(notices().length, 0);
sent[1].events.write({ type: 'text-delta', delta: 'Local checks complete.' });
sent[1].events.write({ type: 'turn-complete' });
await wait('R1 completion', () => pushes.some(p => p?.messageId === replacement.replyId));
await flush(row);
assert.equal(d().review, 'pending');
assert.equal(d().turn.messageId, replacement.replyId);
assert.equal(d().turn.status, 'completed');
assert.equal(d().checks[0].status, 'pass');
assert.deepEqual(notices().map(mail => mail.meta.deliveryRound), [1]);

// R2 must be bound by the actual mailbox dispatcher before the GUI starts its reminder turn.
const hold = holdMailboxWake(ctx, row.id, ws);
const rejection = await review(row, 'rejected', { note: 'Also inspect the appendix.' });
assert.equal(d().round, 2);
assert.equal(d().origin.inputId, rejection.messageId);
assert.equal(d().execution, undefined);
assert.equal(d().origin.wakeId, undefined);
hold();
const woke = flushMailboxWake(ctx, row.id, ws);
await wait('R2 wake', () => sent.length === 3);
const second = execution();
assert.equal(second.inputId, d().origin.wakeId);
assert.notEqual(second.inputId, rejection.messageId);
sent[2].events.write({ type: 'turn-started', userMessageId: second.inputId });
await woke;
assert.ok(ledger().find(item => item.id === rejection.messageId).notifiedAt);
sent[2].events.write({ type: 'text-delta', delta: 'Appendix confirmed.' });
sent[2].events.write({ type: 'turn-complete' });
await wait('R2 completion', () => pushes.some(p => p?.messageId === second.replyId));
await flush(row);
assert.equal(d().turn.messageId, second.replyId);
assert.equal(notices().length, 1);
sessions.setPhase(row.id, { value: 'done', source: 'model' });
await flush(row);
assert.equal(d().declaration.executionId, second.turnId);
assert.equal(d().review, 'pending');
assert.deepEqual(notices().map(mail => mail.meta.deliveryRound), [1, 2]);
assert.equal(store.loadSessions().find(r => r.id === row.id).workerDelivery.deliveryRef, d().deliveryRef);
await review(row, 'verified');
assert.equal(d().review, 'verified');
assert.equal(row.acceptanceLog.at(-1).round, 2);

// Recover a routed request outside the original ALS turn, and reject a different request
// whose exact source changed under the same ID before the slot opened.
const { DelegateRecovery } = load('main/tasks/delegateRecovery.ts');
const queue = load('main/tasks/delegateQueue.ts');
const { resolveSchedulerSessionId } = load('main/runtimeKernel/schedulerSession.ts');
f.schedulerSession.sessionId = resolveSchedulerSessionId(userData, ws);
let recovery = new DelegateRecovery(ctx, userData);
let owner = queue.attachDelegateQueue(recovery);
f.defer(() => owner.shutdown());
const occupied = Array.from({ length: 55 }, (_, index) => ({ id: 'busy-' + index, workspaceId: ws,
  type: 'terminal', lifecycle: 'working' }));
const originalList = sessions.listByWorkspace;
const request = key => scheduler(() => sessionsHost['sessions.create'](ctx, {
  task: 'Inspect the requested section', isolation: 'shared', target: { tierId: 'team' },
  requirements: { sources: ['current:1'] }
}), key);
messages.set('stale', { id: 'stale', role: 'user', content: 'Original requested section.' });
sessions.listByWorkspace = id => id === ws ? occupied : originalList.call(sessions, id);
const stale = await request('stale');
const queued = await request('request');
sessions.listByWorkspace = originalList;
for (const item of [stale, queued]) {
  assert.ok(item.queued && item.queueId && item.requestId);
  assert.equal(item.queueRevision, 1);
  assert.equal(item.routing.state, 'queued');
}
const queuedInput = recovery.store.restore(recovery.store.get(queued.queueId), false).input;
assert.ok(queuedInput.extensionMeta.deliveryRequirements);
assert.equal(JSON.stringify(queuedInput).includes(source), false);
messages.get('stale').content = 'Completely changed.';
await owner.shutdown();
recovery = new DelegateRecovery(ctx, userData);
owner = queue.attachDelegateQueue(recovery);
owner.start();
await queue.drainDelegateQueue(ws);
const observe = item => scheduler(() => sessionsHost['sessions.observe'](ctx, { queueId: item.queueId }));
assert.equal((await observe(stale)).issue, 'binding_changed');
const launched = await observe(queued);
assert.equal(launched.status, 'handedOff');
await wait('recovered Worker', () => sent.length === 4);
const resumed = sessions.peek(launched.sessionId);
assert.equal(resumed.workerDelivery.origin.requestId, queued.requestId);
assert.equal(resumed.workerDelivery.requirementsRef, queuedInput.extensionMeta.deliveryRequirements);
assert.equal(resumed.workerDelivery.execution.inputId, workerTaskMessageId(resumed.id));
assert.ok(sent.at(-1).text.includes(source));
assert.equal(sessions.listByWorkspace(ws).length, 2, 'stale source never registers a Worker');
sent.at(-1).events.write({ type: 'turn-complete' });
await wait('recovered completion', () => !host.isBusy(resumed.id));
await flush(resumed);
console.log('delivery-gui-binding: real GUI replacement, scoped R1 and mailbox R2, both completion orders and routed recovery passed');
