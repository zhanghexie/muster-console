import assert from 'node:assert/strict';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { ctx, create, messages, begin, finish, handoff, review, load, scheduler, ws } = f;
const { observeHost } = load('main/sessions/observe.ts');
const { deliveryPage } = load('main/sessions/deliveryPages.ts');
const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
const { RESULT_MAX_CHARS } = load('shared/toolResultBudget.ts');
const { serializeResult } = load('main/capabilities/executor.ts');
const { runAsAgentSession } = load('main/agent/agentScope.ts');
const { workerOptionsHost } = load('main/capabilities/hosts/workerOptions.ts');
const row = create('long-report');
messages.set('message', { id: 'message', role: 'user', content: '🪐'.repeat(1100) + ' 不得外发' });
const criteria = Array.from({ length: 12 }, (_, i) => ({
  id: 'item-' + i, kind: 'contains', description: 'Section ' + i + ' ' + '内容'.repeat(190),
  literal: '必填'.repeat(125), artifact: 'handoff'
}));
const requirements = await scheduler(() => saveRequirements(ctx, ws, row.id, { sources: ['current'], criteria }), 'message');
row.workerDelivery.requirementsRef = requirements.ref;
await begin(row);
await handoff(row, { text: criteria[0].literal });
await finish(row);
const observe = deliveryCursor => scheduler(() => observeHost(ctx, { sessionId: row.id, deliveryCursor }));
const checkBudget = result => {
  const json = serializeResult({ ok: true, result });
  assert.ok(json.length <= RESULT_MAX_CHARS);
  assert.equal(JSON.parse(json).ok, true, 'the real tool serialization must not discard an oversized delivery');
};
let page = await observe();
checkBudget(page);
const firstCursor = page.nextDeliveryCursor;
assert.ok(firstCursor, 'large reports must be readable');
const items = page.deliveryItems.slice();
while (page.nextDeliveryCursor) {
  page = await observe(page.nextDeliveryCursor);
  checkBudget(page);
  items.push(...page.deliveryItems);
}
assert.deepEqual(items.filter(x => x.field === 'requirements.criteria').map(x => x.value), criteria);
assert.equal(items.find(x => x.field === 'requirements.sources').value.text, messages.get('message').content);
assert.equal(items.filter(x => x.field === 'delivery.checks').length, 12);
assert.equal((await observe('session')).delivery, undefined);
await assert.rejects(observe('nonsense'), /deliveryCursor/);
await review(row, 'deferred');
await assert.rejects(observe(firstCursor), /stale_delivery/);

const repos = Array.from({ length: 120 }, (_, i) => ({ repository: i, sourceCommit: '1'.repeat(40),
  targetCommit: '2'.repeat(40), target: 'main', source: 'topic', name: 'root-' + i }));
const details = { delivery: { candidate: repos }, deliveryPreview: { ok: true, candidate: repos, previewRef: 'original' } };
const read = cursor => deliveryPage(row.id, row.workerDelivery, details, cursor);
page = read();
const first = page.nextDeliveryCursor;
assert.ok(first);
let count = 0;
while (true) {
  checkBudget(page);
  count += page.deliveryItems.length;
  if (!page.nextDeliveryCursor) break;
  assert.ok(!page.deliveryPreview.previewRef);
  page = read(page.nextDeliveryCursor);
}
assert.equal(count, repos.length);
assert.equal(page.deliveryPreview.previewRef, 'original');
details.deliveryPreview.previewRef = 'new-target';
assert.throws(() => read(first), /stale_delivery/);

// Routed Worker history marks an old first task but does not broaden the transcript grant.
row.workerRouting = { attempts: [{}, {}] };
ctx.agentSessions.getHistoryRange = () => ({ messages: [{ id: 'original', role: 'user', parts: [], content: 'Old command.' }] });
row.workerDelivery.origin.inputId = 'more-recent-assignment';
const readContext = () => workerOptionsHost['workers.context'](ctx, {});
await runAsAgentSession(row.id, async () => {
  const history = readContext();
  assert.equal(history.currentDelivery.supersededInitialTask, true);
  assert.equal(history.currentDelivery.requirementsRef, requirements.ref);
});
assert.throws(readContext, /handoff/);
console.log('delivery-pages: bounded full excerpts, judgments, real serialization, pinned Git pages and replacement Worker history passed');
