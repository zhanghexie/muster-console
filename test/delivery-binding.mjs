import assert from 'node:assert/strict';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { runAsHuman } = f.load('main/agent/agentScope.ts');
const { sessions, service, ctx, begin, finish, create, review, flush, handoff, ledger, load } = f;
const { deliverAgentMessage } = load('main/messages/deliver.ts');
const { readMailbox } = load('main/messages/read.ts');
const { MailboxWakes } = load('main/messages/wake.ts');
const { captureDeliveryAuthority } = load('main/tasks/deliveryAuthority.ts');
const { runAsAgentSession } = load('main/agent/agentScope.ts');
const notices = row => ledger().filter(m => m.from === 'host' && m.text.includes('Worker ' + row.id + ' '));

// A new attempt in R1 makes earlier evidence ineligible even when the failed reply came first.
const reroute = create('reroute');
await begin(reroute);
const failedAttempt = reroute.workerDelivery.execution;
await handoff(reroute, { idempotencyKey: 'first-attempt' });
await finish(reroute, 'done', 'error');
await begin(reroute);
assert.equal(reroute.workerDelivery.round, 1);
assert.notEqual(reroute.workerDelivery.execution.turnId, failedAttempt.turnId);
await handoff(reroute, { idempotencyKey: 'first-attempt' });
await service.recoverRounds();
assert.equal(reroute.workerDelivery.mail, undefined);
await finish(reroute);
assert.equal(notices(reroute).length, 1);
const ref = reroute.workerDelivery.deliveryRef;
const repeated = () => review(reroute, 'verified', { deliveryRef: ref, note: 'Reviewed the retry.' });
await repeated();
assert.equal((await repeated()).replayed, true);
assert.equal(reroute.acceptanceLog.length, 1);
await assert.rejects(review(reroute, 'verified', { deliveryRef: ref, note: 'Other decision.' }), /stale_delivery/);
const rework = () => review(reroute, 'rejected', { deliveryRef: afterVerified, note: 'One more section.' });
const afterVerified = reroute.workerDelivery.deliveryRef;
const reservation = await rework();
await service.rounds.bindWake(reroute.id, 'mixed', [reservation.messageId, 'ordinary-mail']);
assert.equal(reroute.workerDelivery.origin.wakeId, undefined);
await service.rounds.bindWake(reroute.id, 'single', [reservation.messageId]);
await begin(reroute);
assert.equal((await rework()).deliveryRef, reservation.deliveryRef, 'retry must not sign off newer evidence');
assert.notEqual(reroute.workerDelivery.deliveryRef, reservation.deliveryRef);
await handoff(reroute, { idempotencyKey: 'r2-first' });
const first = reroute.workerDelivery.deliveryRef;
await handoff(reroute, { idempotencyKey: 'r2-duplicate-body' });
assert.equal(reroute.workerDelivery.deliveryRef, first);
await handoff(reroute, { idempotencyKey: 'r2-second', text: 'A revised handoff' });
const second = reroute.workerDelivery.deliveryRef;
assert.notEqual(first, second);
await handoff(reroute, { idempotencyKey: 'r2-first' });
await service.recoverRounds();
assert.equal(reroute.workerDelivery.deliveryRef, second, 'old retry cannot overwrite the newest handoff');
await finish(reroute, 'needs_you');
const pass = reroute.workerDelivery.deliveryRef;
await review(reroute, 'passed');
assert.equal((await review(reroute, 'passed', { deliveryRef: pass })).replayed, true);
assert.equal(reroute.acceptanceLog.filter(r => r.decision === 'passed').length, 1);

const request = create('request');
await begin(request);
const saved = await deliverAgentMessage(ctx, { from: request.id, to: 'scheduler', kind: 'ask',
  meta: { askId: 'ask-1', tag: 'notice', intent: 'integrate' }, text: 'Please review the proposed merge.' });
assert.equal(request.workerDelivery.request.messageId, saved.messageId);
assert.equal(request.workerDelivery.turn, undefined);
await assert.rejects(review(request, 'verified'), /evidence_missing/);
await finish(request, 'done', 'error');
await assert.rejects(review(request, 'verified'), /completed-turn-required/);
assert.equal(notices(request).length, 0);

const stopped = create('stop');
await begin(stopped);
await service.rounds.cancelExecution(stopped.id);
await finish(stopped);
await service.recoverRounds();
assert.equal(stopped.workerDelivery.review, 'stopped');
assert.equal(notices(stopped).length, 0);
await assert.rejects(review(stopped, 'verified'), /stale_delivery/);
const human = create('manual-phase');
await begin(human);
sessions.setPhase(human.id, { value: 'done', source: 'user' });
service.rounds.declare(human, 'done');
await finish(human, null);
await flush(human);
assert.equal(human.workerDelivery.review, 'working');
assert.equal(notices(human).length, 0);

const commit = sessions.commitDelivery.bind(sessions);
for (const retry of [true, false]) {
  const r = create('repair-' + retry);
  await begin(r);
  sessions.commitDelivery = async (row, current, next, opts) => {
    if (next.mail && !current.mail) throw new Error('Test registry unavailable');
    return commit(row, current, next, opts);
  };
  const send = () => handoff(r, { idempotencyKey: 'receipt' });
  const receipt = await send();
  assert.equal(receipt.receipt, 'stored');
  assert.match(receipt.semanticError, /Test registry/);
  assert.equal(r.workerDelivery.mail, undefined);
  sessions.commitDelivery = commit;
  if (retry) assert.equal((await send()).messageId, receipt.messageId);
  await finish(r);
  assert.equal(r.workerDelivery.mail.messageId, receipt.messageId);
  assert.equal(notices(r).length, 0, 'a registry write fault must not cause a duplicate completion notice');
  assert.equal(ledger().filter(m => m.from === r.id).length, 1);
}
const remote = create('remote-assignment');
const scope = 'e'.repeat(64);
Object.assign(remote.workerDelivery.origin, { remote: true, remoteScope: scope });
ctx.isRemoteDeliveryAuthorized = value => value === scope;
const authority = captureDeliveryAuthority(ctx, remote);
const letter = await deliverAgentMessage(ctx, { from: 'orchestrator:team', to: remote.id, text: 'Private correction' });
const open = grant => runAsAgentSession(remote.id, () => readMailbox(ctx, { messageId: letter.messageId },
  { id: remote.id, workspaceId: f.ws, hostView: false }), grant);
await assert.rejects(open(), /远程收信授权/);
await assert.rejects(runAsAgentSession(remote.id, () => handoff(remote)), /original Worker assignment/);
assert.equal((await open(authority)).text, 'Private correction');
ctx.isRemoteDeliveryAuthorized = () => false;
await assert.rejects(open(authority), /远程收信授权/);
// Native admission can wait past a source revocation or a replacement instruction.
for (const change of ['revoke', 'replace']) {
  const target = create('wake-' + change, 'pi', 'silent');
  let authorized = true;
  if (change === 'revoke') Object.assign(target.workerDelivery.origin, { remote: true, remoteScope: scope });
  ctx.isRemoteDeliveryAuthorized = value => value === scope && authorized;
  await begin(target);
  await finish(target, 'needs_you');
  const returned = await runAsHuman(() => service.decisions.review(target.id, { deliveryRef: target.workerDelivery.deliveryRef,
    decision: 'rejected', note: 'Revise the report' }, { initiatedBy: 'human' }));
  const checks = [];
  const owner = new MailboxWakes(ctx, async (_ctx, _to, _ws, _text, _id, needed) => {
    checks.push(needed());
    if (change === 'revoke') authorized = false;
    else target.workerDelivery.origin.inputId = 'replacement';
    checks.push(needed());
    return false;
  });
  try {
    await owner.flush(target.id, f.ws);
    assert.deepEqual(checks, [true, false], change);
    assert.equal(ledger().find(m => m.id === returned.messageId).notifiedAt, undefined);
  } finally { owner.dispose(); }
}
console.log('delivery-binding: candidate retries, exact decision replay, stop, scoped mail, handoff repair and integrate request passed');
