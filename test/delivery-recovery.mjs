import assert from 'node:assert/strict';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { runAsHuman } = f.load('main/agent/agentScope.ts');
const { service, sessions, ws, mailbox, store, create, begin, finish, review, ledger, load } = f;
const { WorkerDeliveryService } = load('main/tasks/workerDelivery.ts');
const { receiptKey } = load('main/tasks/deliveryRounds.ts');
const { agentMailIdForKey } = load('main/messages/deliver.ts');
const commit = sessions.commitDelivery.bind(sessions);
const original = store.saveSessionsStrict.bind(store);
const restart = async () => {
  // Reconstruct from disk. Keep the on-disk registry and mailbox, drop all in-memory lanes and process state.
  sessions.sessions = store.loadSessions();
  const restored = new WorkerDeliveryService(f.ctx);
  await restored.recoverRounds();
  await restored.rounds.drain();
};
const finished = async (name, silent = true) => {
  const row = create(name, 'pi', silent ? 'silent' : 'enabled');
  await begin(row);
  await finish(row, 'needs_you');
  return row;
};
{
  const mounted = new WorkerDeliveryService(f.ctx);
  const detach = mounted.attach();
  const row = create('removed');
  await mailbox.stageDeliveryMail(ws, row.id, 'op', 'never deliver a removed task');
  sessions.sessions = [];
  sessions.endedRefs = [{ id: row.id, workspaceId: ws }];
  sessions.notifySessionRemoved(row);
  await detach();
  assert.equal(mailbox.stagedDeliveryMail(ws, row.id, 'op'), undefined, 'delete discards staged mail');
  // Exit before that cleanup and restore a workspace with no remaining Worker.
  await mailbox.stageDeliveryMail(ws, row.id, 'orphan', 'removed before cleanup');
  await mailbox.stageDeliveryMail(ws, 'other', 'unknown', 'owner not loaded yet');
  sessions.endedRefs.push({ id: 'other', workspaceId: 'another-workspace' });
  await original(() => sessions.sessions);
  await restart();
  assert.equal(mailbox.stagedDeliveryMail(ws, row.id, 'orphan'), undefined);
  assert.ok(mailbox.stagedDeliveryMail(ws, 'other', 'unknown'), 'no same-workspace deletion receipt, no removal');
  assert.equal(ledger().length, 0);
  await mailbox.discardDeliveryMail(ws, 'other', 'unknown');
}
// Legacy adoption intentionally has no durable reservation on the old row.
// A crash before activation leaves only a private draft. A crash after activation
// must release exactly the new task, even when the reply to the caller is lost.
{
  const { observeHost } = load('main/sessions/observe.ts');
  const old = create('legacy-crash');
  delete old.workerDelivery;
  sessions.setPhase(old.id, { value: 'done', source: 'model' });
  await original(() => sessions.sessions);
  await mailbox.stageDeliveryMail(ws, old.id, 'uncommitted', 'never deliver this draft');
  assert.ok(mailbox.stagedDeliveryMail(ws, old.id, 'uncommitted'));
  await restart();
  assert.equal(mailbox.stagedDeliveryMail(ws, old.id, 'uncommitted'), undefined);
  assert.equal(sessions.peek(old.id).workerDelivery, undefined);
  assert.equal(ledger().some(m => m.to === old.id), false);
  const { newDeliveryRef } = (await f.scheduler(() => observeHost(f.ctx, { sessionId: old.id }))).legacyDelivery;
  const adopt = () => f.scheduler(() => f.sessionsHost['sessions.message'](f.ctx, {
    to: old.id, text: 'The committed replacement task.', newDelivery: true, deliveryRef: newDeliveryRef
  }));
  sessions.commitDelivery = async (row, prior, next, options) => {
    await commit(row, prior, next, options);
    if (row.id === old.id && !prior && next.operation?.stage === 'release') throw new Error('lost adoption response');
  };
  await assert.rejects(adopt(), /lost adoption response/);
  sessions.commitDelivery = commit;
  assert.equal(ledger().some(m => m.to === old.id), false);
  assert.equal(sessions.peek(old.id).workerDelivery.round, 1);
  await restart();
  await restart();
  const response = await adopt();
  assert.equal(response.round, 1);
  assert.deepEqual(ledger().filter(m => m.to === old.id).map(m => m.id), [response.messageId]);
  assert.equal(sessions.peek(old.id).acceptanceLog.length, 1);
}
for (const stop of ['before-reservation', 'reservation-only', 'draft-stored', 'activation-committed', 'mail-stored', 'reply-lost']) {
  const row = await finished(stop);
  const ref = row.workerDelivery.deliveryRef;
  const note = 'Fix the exact problem before handing it off again.';
  let failed = false;
  sessions.commitDelivery = async (s, current, next, options) => {
    const staged = next.operation?.stage === 'reserved';
    const release = next.operation?.stage === 'release';
    const final = current.operation?.stage === 'release' && !next.operation;
    if (release) {
      assert.equal(mailbox.mailboxEntries(ws, { recipient: s.id }).length, 0, 'staged mail is private');
      assert.ok(mailbox.stagedDeliveryMail(ws, s.id, current.operation.id));
    }
    if (!failed && (staged && stop === 'before-reservation' || release && stop === 'draft-stored' || final && stop === 'mail-stored')) {
      failed = true;
      throw new Error('simulated process interruption before commit');
    }
    await commit(s, current, next, options);
    if (!failed && (staged && stop === 'reservation-only' || release && stop === 'activation-committed' || final && stop === 'reply-lost')) {
      failed = true;
      throw new Error('simulated process interruption after commit');
    }
  };
  await assert.rejects(review(row, 'rejected', { note }), /simulated process/);
  assert.equal(failed, true);
  sessions.commitDelivery = commit;
  const stored = ['reply-lost', 'mail-stored'].includes(stop);
  const activated = stored || stop === 'activation-committed';
  assert.equal(ledger().filter(m => m.to === row.id).length, Number(stored));
  assert.equal(row.workerDelivery.round, activated ? 2 : 1);
  assert.equal(row.acceptanceLog?.length ?? 0, Number(activated));
  await restart();
  await restart();
  const current = sessions.peek(row.id);
  const recoverable = !['before-reservation', 'reservation-only'].includes(stop);
  assert.equal(current.workerDelivery.round, recoverable ? 2 : 1);
  assert.equal(current.workerDelivery.operation, undefined);
  const result = await review(current, 'rejected', { deliveryRef: ref, note });
  assert.equal(result.round, 2);
  const mail = ledger().filter(m => m.to === row.id);
  assert.equal(mail.length, 1, 'recovery and a retried decision cannot produce a second return letter');
  assert.equal(mail[0].id, result.messageId);
  assert.equal(mail[0].from, 'orchestrator:team');
  assert.equal(mail[0].meta.deliveryRound, 2);
  assert.equal(current.acceptanceLog.length, 1);
  assert.equal(current.acceptanceLog[0].decision, 'rejected');
  assert.equal(current.acceptanceLog[0].deliveryRef, ref);
  assert.equal(mailbox.stagedDeliveryMail(ws, row.id, current.workerDelivery.lastOperation.id), undefined);
}
const stale = await finished('stopped');
sessions.commitDelivery = async (row, d, next, opts) => {
  if (next.operation?.stage === 'release') {
    row.archived = true;
    row.workerDelivery = { ...d, review: 'stopped' };
    await original(() => sessions.sessions);
  }
  await commit(row, d, next, opts);
};
await assert.rejects(review(stale, 'rejected', { note: 'Never wake this stopped worker.' }), /stale_delivery/);
sessions.commitDelivery = commit;
const stoppedOperation = stale.workerDelivery.operation.id;
await restart();
assert.equal(ledger().some(m => m.to === stale.id), false);
assert.equal(sessions.peek(stale.id).workerDelivery.review, 'stopped');
assert.equal(mailbox.stagedDeliveryMail(ws, stale.id, stoppedOperation), undefined);
for (const block of ['source', 'scope']) {
  const row = create('held-' + block, 'pi', 'silent');
  const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
  const scope = 'b'.repeat(64);
  let authorized = true;
  f.ctx.isRemoteDeliveryAuthorized = grant => authorized && grant === scope;
  if (block === 'source') {
    f.messages.set('check', { id: 'check', role: 'user', content: 'Keep the report private.' });
    row.workerDelivery.requirementsRef = (await f.scheduler(() =>
      saveRequirements(f.ctx, ws, row.id, { sources: ['current'] }), 'check')).ref;
  } else Object.assign(row.workerDelivery.origin, { remote: true, remoteScope: scope });
  await begin(row);
  await finish(row, 'needs_you');
  sessions.commitDelivery = async (s, current, next, opts) => {
    if (next.operation?.stage === 'release') throw new Error('interrupted before activation');
    await commit(s, current, next, opts);
  };
  await assert.rejects(runAsHuman(() => service.decisions.review(row.id, { decision: 'rejected',
    deliveryRef: row.workerDelivery.deliveryRef, note: 'Complete the missing section.' },
    { initiatedBy: 'human' })), /interrupted before activation/);
  sessions.commitDelivery = commit;
  const op = row.workerDelivery.operation.id;
  if (block === 'source') f.schedulerSession.sessionId = 'unrelated-branch';
  else authorized = false;
  await restart();
  assert.equal(sessions.peek(row.id).workerDelivery.operation.id, op);
  assert.ok(mailbox.stagedDeliveryMail(ws, row.id, op), 'inaccessible draft must stay private for reconciliation');
  assert.equal(ledger().some(m => m.to === row.id), false);
  f.schedulerSession.sessionId = f.branch;
  authorized = true;
  await restart();
  await restart();
  assert.equal(sessions.peek(row.id).workerDelivery.round, 2);
  assert.equal(ledger().filter(m => m.to === row.id).length, 1);
  assert.equal(mailbox.stagedDeliveryMail(ws, row.id, op), undefined);
}
// A CLI handoff can reach durable mail while its PTY is still busy. An exit
// before the idle callback leaves no check result for the delivered version.
{
  const row = create('cli-between-mail-and-idle', 'shell-cli', 'silent');
  const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
  row.workerDelivery.requirementsRef = (await f.scheduler(() => saveRequirements(f.ctx, ws, row.id, {
    criteria: [{ id: 'report', kind: 'contains', artifact: 'handoff', literal: 'ready', description: 'Report is ready' }]
  }))).ref;
  row.lifecycle = 'working';
  await f.handoff(row, { text: 'Report ready.', deliveryRef: row.workerDelivery.deliveryRef });
  assert.equal(row.workerDelivery.review, 'pending');
  assert.equal(row.workerDelivery.checks, undefined);
  row.lifecycle = 'exited';
  await original(() => sessions.sessions);
  const count = ledger().length;
  await restart();
  const current = sessions.peek(row.id).workerDelivery;
  assert.equal(current.checks?.[0]?.status, 'pass', 'restore missing read-only checks once execution is settled');
  assert.equal(current.review, 'pending', 'no automatic verdict');
  await restart();
  assert.equal(sessions.peek(row.id).workerDelivery.deliveryRef, current.deliveryRef, 'second boot is read-only');
  assert.equal(ledger().length, count, 'missing checks do not cause a new notice or worker call');
}
const disk = await finished('disk');
const last = disk.workerDelivery;
store.saveSessionsStrict = async () => { throw new Error('registry full'); };
await assert.rejects(review(disk, 'verified'), /registry full/);
store.saveSessionsStrict = original;
assert.equal(disk.workerDelivery, last);
assert.equal(disk.acceptanceLog, undefined);
const recover = create('unsettled');
await begin(recover);
sessions.setPhase(recover.id, { value: 'done', source: 'model' });
service.rounds.declare(recover, 'done');
await f.flush(recover);
const replyId = recover.workerDelivery.execution.replyId;
f.ctx.agentSessions.observe = () => ({ lastReply: { messageId: 'other-turn', status: 'completed', finishedAt: Date.now() } });
f.ctx.agentSessions.observeDeliveryReply = (id, reply) => id === recover.id && reply === replyId
  ? { reply: { messageId: reply, status: 'completed', finishedAt: Date.now() } } : undefined;
await restart();
await restart();
const recovered = sessions.peek(recover.id).workerDelivery;
assert.equal(recovered.turn.messageId, replyId);
const expected = agentMailIdForKey('host', 'orchestrator:' + ws, receiptKey(recovered));
assert.equal(ledger().filter(m => m.id === expected).length, 1);
console.log('delivery-recovery: six strict commit boundaries, two restarts each, stop, registry fault, exact reply recovery passed');
