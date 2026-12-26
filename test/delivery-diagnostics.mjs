import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const probe = channel('muster:scheduler-delivery');
const samples = [];
const receive = event => samples.push(event);
const { measuringDelivery, measureQueue } = f.load('main/tasks/deliveryDiagnostics.ts');
assert.equal(measuringDelivery(), false);
probe.subscribe(receive);
try {
  const row = f.create('secret-worker', 'pi', 'silent');
  const modelCalls = [];
  f.ctx.orchestrator.send = (...args) => modelCalls.push(args);
  f.ctx.agentSessions.send = (...args) => modelCalls.push(args);
  await f.handoff(row, { text: 'unbound secret' });
  await f.begin(row);
  const old = row.workerDelivery.deliveryRef;
  await f.handoff(row, { text: 'current secret', idempotencyKey: 'first' });
  const waiting = row.workerDelivery.pendingSince;
  await f.handoff(row, { text: 'current secret', idempotencyKey: 'first' });
  await f.handoff(row, { text: 'more secret evidence' });
  await f.finish(row);
  assert.ok(Number.isFinite(waiting));
  assert.equal(row.workerDelivery.pendingSince, waiting);
  await assert.rejects(f.review(row, 'verified', { deliveryRef: old }), /stale_delivery/);
  await f.service.recoverRounds('mail');
  await f.service.recoverRounds('evidence');
  assert.deepEqual(modelCalls, [], 'strict writes and recovery must not spend model turns');
  assert.deepEqual(samples.filter(s => s.kind === 'evidence').map(s => [s.binding, s.folded]),
    [['unbound', false], ['current', false], ['current', true]]);
  const backlog = samples.find(s => s.kind === 'backlog' && !s.remote);
  assert.equal(backlog.pending, 1);
  assert.ok(backlog.oldestMs >= 0);
  assert.ok(samples.some(s => s.kind === 'commit' && s.pending && s.ms >= 0));
  assert.ok(samples.some(s => s.kind === 'blocked' && s.reason === 'stale_delivery'));
  assert.deepEqual(samples.filter(s => s.kind === 'recovery' && !s.failures && s.ms >= 0).map(s => [s.stage, s.inspected]),
    [['mail', 0], ['evidence', 1]]);
  measureQueue({ owner: 'secret-owner', state: 'secret-state', issue: 'secret-issue' });
  const json = JSON.stringify(samples);
  assert.doesNotMatch(json, /secret|worker:|orchestrator:|team|execution|workspaceId|sessionId|requestId/);
  assert.ok(!json.includes(old) && !json.includes(row.workerDelivery.deliveryRef));
} finally { probe.unsubscribe(receive); }
assert.equal(measuringDelivery(), false);
console.log('delivery-diagnostics: local opt-in counts, timing, redaction, and host-only recovery passed');
