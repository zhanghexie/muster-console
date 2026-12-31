import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { runAsHuman } = f.load('main/agent/agentScope.ts');
const { ctx, create, sessionsHost, ws, begin, finish, service, scheduler, review, messages, ledger, mailbox, load } = f;
const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
const { liveVerificationSince } = load('main/tasks/deliveryVerification.ts');
const { nextBoardItem } = load('shared/boardNext.ts');
const { parseDeliveryGoal } = load('shared/workerDelivery.ts');
const { MailboxWakes } = load('main/messages/wake.ts');
const { receiptKey } = load('main/tasks/deliveryRounds.ts');
const { observeHost } = load('main/sessions/observe.ts');

assert.throws(() => parseDeliveryGoal('integrate', false), /deliveryGoal/);
assert.throws(() => parseDeliveryGoal('human', true), /deliveryGoal/);
assert.throws(() => parseDeliveryGoal('other', true), /deliveryGoal/);
assert.equal(parseDeliveryGoal('human-integrate', true), 'human-integrate');
const row = create('versioned-report');
const input = { sources: ['current'], artifacts: [{ id: 'report', path: 'report.md' }] };
messages.set('original', { id: 'original', role: 'user', content: 'Report on X11.' });
const q = await scheduler(() => saveRequirements(ctx, ws, row.id, input), 'original');
row.workerDelivery.requirementsRef = q.ref;
fs.writeFileSync(path.join(f.source, 'report.md'), 'X11 only');
await begin(row);
await finish(row);
const state = () => nextBoardItem({ ...row, boardVerifyingSince: liveVerificationSince(row.workerDelivery) }).state;
assert.equal(state(), 'stored');
const original = row.workerDelivery;
const sent = () => ledger().filter(m => m.from === 'host' && m.to === 'orchestrator:' + ws);
assert.equal(sent().length, 1);
await mailbox.markAgentMessagesReadInStore('', ws, [original.noticeId]);
assert.equal(sent()[0].read, true);
messages.set('updated', { id: 'updated', role: 'user', content: 'Report on X11 and Wayland.' });
const amendment = { to: row.id, text: 'Cover both Linux display systems.', deliveryRef: original.deliveryRef, deliveryGoal: 'human',
  amendment: { requirementsRef: q.ref, requirements: { ...input, criteria: [
    { id: 'wayland', kind: 'contains', artifact: 'report', literal: 'Wayland', description: 'Wayland section', source: 'current' }
  ] } } };
const corrected = await scheduler(() => sessionsHost['sessions.message'](ctx, amendment), 'updated');
assert.equal(corrected.round, 1);
assert.equal(row.workerDelivery.goal, 'human');
await service.rounds.bindWake(row.id, 'corrected', [corrected.messageId]);
await begin(row);
const binding = row.workerDelivery;
assert.equal(service.rounds.fold(row, binding, { deliveryRound: 1, deliveryExecutionId: binding.execution.turnId,
  deliveryRequirementsRef: binding.requirementsRef }), false, 'old notices must not silence a new handoff');
assert.equal(service.rounds.fold(row, binding, { deliveryRound: 1, deliveryExecutionId: original.execution.turnId,
  deliveryRequirementsRef: binding.requirementsRef }), true, 'a stale execution cannot wake the new round');
await finish(row);
assert.equal(state(), 'blocked');
assert.equal(row.workerDelivery.checks[0].status, 'fail');
assert.equal(sent().length, 2);
assert.notEqual(row.workerDelivery.noticeId, original.noticeId);
assert.equal(sent()[1].meta.deliveryRequirementsRef, corrected.requirementsRef);
assert.equal(sent()[1].read, false);
const wakes = new MailboxWakes(ctx);
assert.equal(wakes.currentDeliveryMail('orchestrator:' + ws, sent()[0]), false);
assert.equal(wakes.currentDeliveryMail('orchestrator:' + ws, sent()[1]), true);
await service.recoverRounds();
assert.equal(sent().length, 2, 'startup repair is idempotent');
const before = row.workerDelivery;
assert.equal(receiptKey({ ...before, deliveryRef: 'refreshed' }), receiptKey(before));
await assert.rejects(review(row, 'verifying', { deliveryRef: original.deliveryRef }), /stale_delivery/);
await assert.rejects(runAsHuman(() => service.decisions.review(row.id, { decision: 'verifying', deliveryRef: before.deliveryRef },
  { initiatedBy: 'human' })), /Invalid/);
await scheduler(async () => {
  await observeHost(ctx, { sessionId: row.id });
  assert.equal(liveVerificationSince(row.workerDelivery), undefined, 'reading the report never claims it');
  const start = () => sessionsHost['sessions.review'](ctx, { sessionId: row.id, decision: 'verifying', deliveryRef: before.deliveryRef });
  await start();
  const since = liveVerificationSince(row.workerDelivery);
  assert.ok(since);
  assert.equal(state(), 'verifying');
  const detail = await observeHost(ctx, { sessionId: row.id });
  assert.equal(detail.delivery.verifyingSince, since);
  assert.equal(detail.delivery.verification, undefined, 'no scheduler turn id in tool output');
  assert.equal(liveVerificationSince(structuredClone(row.workerDelivery)), undefined, 'restart does not restore the claim');
  assert.equal(row.workerDelivery.deliveryRef, before.deliveryRef);
  await start();
  assert.equal(liveVerificationSince(row.workerDelivery), since);
});
assert.equal(liveVerificationSince(row.workerDelivery), undefined);
await assert.rejects(review(row, 'verified'), /literal-missing/);
assert.equal(state(), 'blocked');
const returned = await scheduler(async () => {
  const detail = await observeHost(ctx, { sessionId: row.id });
  assert.equal(detail.delivery.verifyingSince, undefined, 'a past turn is not reviewing now');
  const request = { sessionId: row.id, deliveryRef: row.workerDelivery.deliveryRef };
  await sessionsHost['sessions.review'](ctx, { ...request, decision: 'verifying' });
  assert.equal(state(), 'verifying');
  const result = await sessionsHost['sessions.review'](ctx, { ...request, decision: 'rejected', note: 'Add Wayland.' });
  assert.equal(liveVerificationSince(row.workerDelivery), undefined, 'returning the delivery ends verification before the turn exits');
  return result;
});
assert.equal(row.workerDelivery.goal, 'human');
assert.equal(row.workerDelivery.rework, true);
assert.equal(state(), 'returned');
await service.rounds.bindWake(row.id, 'returned', [returned.messageId]);
await begin(row);
fs.writeFileSync(path.join(f.source, 'report.md'), 'X11 and Wayland');
await finish(row);
const reports = [];
ctx.sessions.notifyBus.report = input => reports.push(input);
await review(row, 'verified');
assert.equal(reports.length, 1);
assert.equal(reports[0].next, 'waiting');
assert.equal(row.phase.value, 'needs_you');
assert.equal(state(), 'review');
await scheduler(async () => {
  const directory = await observeHost(ctx, { mode: 'directory', limit: 1 });
  assert.equal(directory.sessions.find(s => s.sessionId === row.id).deliverySummary.goal, 'human');
  const detail = await observeHost(ctx, { sessionId: row.id });
  assert.equal(detail.deliveryPreview.canPass, false, 'scheduler cannot approve on behalf of the human');
});
await assert.rejects(review(row, 'passed'), /human acceptance/);
await assert.rejects(service.decisions.review(row.id, { deliveryRef: row.workerDelivery.deliveryRef, decision: 'passed' },
  { initiatedBy: 'human' }), /originating scheduler/, 'an unbound host callback cannot impersonate a human');
await runAsHuman(() => service.decisions.review(row.id, { deliveryRef: row.workerDelivery.deliveryRef, decision: 'passed' }, { initiatedBy: 'human' }));
assert.equal(row.acceptanceLog.at(-1).actor, 'human');
assert.equal(row.archived, true);
assert.equal(state(), 'accepted');
// Existing inboxes can contain V1 notices with no Worker or execution IDs.
const { deliverAgentMessage } = load('main/messages/deliver.ts');
for (const current of [true, false]) {
  const legacy = create('old-' + (current ? 'matched' : 'superseded'));
  await begin(legacy);
  const d = legacy.workerDelivery;
  const replyId = current ? d.execution.replyId : 'earlier-reply';
  const to = 'orchestrator:' + ws;
  const saved = await deliverAgentMessage(ctx, { from: 'host', to, workspaceId: ws, subject: 'Worker 交付回执',
    text: `Worker ${legacy.id} 第 1 轮已标完成，待核验，回复 ${replyId}。请用 host.sessions.observe 查看本版证据。`,
    meta: { deliveryRound: 1, deliveryScope: 'local' }, idempotencyKey: 'worker-completion:' + d.assignmentId + ':1' });
  const old = ledger().find(m => m.id === saved.messageId);
  if (!current) await mailbox.markAgentMessagesReadInStore('', ws, [old.id]);
  await finish(legacy);
  assert.equal(legacy.workerDelivery.noticeId === old.id, current, 'only an exact legacy reply can be reused');
  const latest = () => ledger().find(m => m.id === legacy.workerDelivery.noticeId);
  assert.equal(latest().read, false);
  assert.equal(wakes.currentDeliveryMail(to, old), current);
  assert.equal(wakes.currentDeliveryMail(to, latest()), true);
  const count = ledger().length;
  await service.recoverRounds();
  assert.equal(ledger().length, count);
  await review(legacy, 'verified');
  assert.equal(wakes.currentDeliveryMail(to, latest()), false, 'a handled notice does not wake a later turn');
}
console.log('delivery-board: amendment, receipt binding, review lifetime, rework and human acceptance passed');
