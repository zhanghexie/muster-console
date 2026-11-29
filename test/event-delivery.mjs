import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

await using fixture = createTemporaryFixture('event-delivery-');
const tmp = fixture.path;
{
  const compile = createSharedCompiler(process.cwd(), path.join(tmp, 'compiled'));
  const load = p => import(pathToFileURL(compile(p)).href);
  const { EventLog } = await load('main/awareness/eventLog.ts');
  const { EventRouter } = await load('main/awareness/eventRouter.ts');
  const { deliverSubscriptionEvent } = await load('main/awareness/eventDelivery.ts');
  const { attachMailboxWakes } = await load('main/messages/wake.ts');
  const { getSubscriptionPolicyStore } = await load('main/orchestrator/subscriptionPolicyStore.ts');
  const store = await load('main/metaAgent/messageStore.ts');
  store.setAgentMessagesUserDataDir(path.join(tmp, 'user'));
  fixture.defer(store.resetMessageStoreChainsForTest);
  const worker = { id: 'worker', workspaceId: 'w', name: 'Worker' };
  const ctx = { workspaces: { list: () => [{ id: 'w', path: tmp }] },
    sessions: { get: id => id === worker.id ? worker : undefined, broadcastMessagesChanged() {}, onLifecycle: () => () => {} },
    resolveBubbleWorkspaceId: () => 'w' };
  const log = new EventLog(path.join(tmp, 'db'));
  fixture.defer(() => log.close());
  const router = new EventRouter(log, (sub, event) => deliverSubscriptionEvent(ctx, sub, event));
  fixture.defer(() => router.shutdown());
  ctx.eventRouter = router;
  const stopWakes = attachMailboxWakes(ctx);
  fixture.defer(async () => { stopWakes(); await stopWakes.drain(); });
  const base = { workspaceId: 'w', source: 'gitlab', types: ['issue'], scope: '6528', createdAt: Date.now(), expiresAt: null };
  log.subscribe({ ...base, subject: 'orchestrator:w', mode: 'digest' });
  log.subscribe({ ...base, subject: 'worker', mode: 'instant' });
  const input = id => ({ source: 'gitlab', deliveryId: id, type: 'issue', scope: '6528', receivedAt: Date.now(), summary: 'issue', payload: '{}' });
  router.publish(input('one')); await router.replay();
  let rows = store.readAgentMessageLedger(tmp, 'w').messages;
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.to === 'orchestrator:w').meta.digest, true);
  assert.equal(rows.find(row => row.to === 'worker').meta.digest, undefined);
  getSubscriptionPolicyStore().write(tmp, { version: 1, rules: [{ id: 'mute-gitlab', match: { kind: 'event.subscription', factKind: 'gitlab' }, action: 'mute' }], timing: {}, guards: {} },
    { by: 'test', reason: 'test', now: Date.now() });
  router.publish(input('two')); await router.replay();
  rows = store.readAgentMessageLedger(tmp, 'w').messages;
  assert.equal(rows.filter(row => row.to === 'orchestrator:w').length, 1, 'scheduler source policy can mute');
  assert.equal(rows.filter(row => row.to === 'worker').length, 2, 'scheduler policy does not affect workers');
}
console.log('event-delivery: ok');
