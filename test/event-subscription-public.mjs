import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateToolArguments } from '@earendil-works/pi-ai';
import { createEsbuildCompiler } from './helpers/fixture-compiler.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';
import { ownMailboxWakes } from './helpers/mailbox-fixture.mjs';

await using fixture = createTemporaryFixture('event-subscription-public-', { workspaceRoot: process.cwd() });
const out = path.join(fixture.path, 'compiled');
const compile = createEsbuildCompiler(process.cwd(), out);
const load = name => import(pathToFileURL(compile(name)));
compile('main/capabilities/executor.ts');
const source = fs.readFileSync('src/main/capabilities/executor.ts', 'utf8');
for (const [, exports, filename] of source.matchAll(/import \{ ([^}]+) \} from '\.\/hosts\/([^']+)';/g)) {
  if (filename === 'awareness') continue;
  fs.writeFileSync(path.join(out, `main/capabilities/hosts/${filename}.mjs`),
    exports.split(',').map(name => `export const ${name.trim()} = {};`).join('\n'));
}
compile('main/agentSession/tools/catalogHostTools.ts');

const { buildCatalogHostTools } = await load('main/agentSession/tools/catalogHostTools.ts');
const { buildProjectedGuiTools } = await load('main/agentSession/tools/projectedGuiTools.ts');
const { schedulerProjectedCatalog } = await load('main/capabilities/catalog/projectedCatalog.ts');
const { executeSchedulerCatalogTool } = await load('main/agent/providers/schedulerCatalogTool.ts');
const { resolveToolCallArgs } = await load('main/capabilities/catalog/toolCallArgs.ts');
const { serializeModelToolResult } = await load('main/capabilities/executor.ts');
const { EventLog } = await load('main/awareness/eventLog.ts');
const { EventRouter } = await load('main/awareness/eventRouter.ts');
const { RuntimeAwarenessStore } = await load('main/awareness/store.ts');
const { deliverSubscriptionEvent } = await load('main/awareness/eventDelivery.ts');
const { readAgentLedgerFor } = await load('main/messages/deliver.ts');
const { attachMailboxWakes } = await load('main/messages/wake.ts');
const { resetMessageStoreChainsForTest, setAgentMessagesUserDataDir } = await load('main/metaAgent/messageStore.ts');
const workspace = { id: 'w', path: path.join(fixture.path, 'workspace') };
const userData = path.join(fixture.path, 'user-data');
setAgentMessagesUserDataDir(userData);
fixture.defer(resetMessageStoreChainsForTest);
const session = { id: 'worker', name: 'Worker', workspaceId: workspace.id, cwd: workspace.path, type: 'terminal', lifecycle: 'working' };
const log = new EventLog(userData);
fixture.defer(() => log.close());
const ctx = {
  awareness: new RuntimeAwarenessStore(userData),
  sessions: { get: id => id === session.id ? session : undefined, peek: id => id === session.id ? session : undefined,
    sessionScopeToken: () => session, list: () => [session], broadcastMessagesChanged() {} },
  workspaces: { list: () => [workspace] },
  resolveBubbleWorkspaceId: () => workspace.id
};
const router = new EventRouter(log, (sub, event) => deliverSubscriptionEvent(ctx, sub, event));
ctx.eventRouter = router;
fixture.defer(() => router.shutdown());
// This fixture checks retained events and mailbox persistence without starting an agent.
const stopMailboxWakes = ownMailboxWakes(fixture, ctx, attachMailboxWakes);
await stopMailboxWakes();

const { runWithDeliveryOrigin } = await load('main/agent/orchestrator/deliveryOrigin.ts');
const projected = schedulerProjectedCatalog();
const scheduler = async (action, args) => {
  const name = `host.events.${action}`;
  const def = projected.find(entry => entry.name === name).def;
  const validated = validateToolArguments({ name, parameters: def.parameters }, { name, arguments: args });
  const input = resolveToolCallArgs(validated);
  assert.equal(input.ok, true);
  const result = await runWithDeliveryOrigin({}, workspace.id, 'turn', undefined, false, () =>
    executeSchedulerCatalogTool(ctx, projected, name, input.args, {
      workspace: { workspaceId: workspace.id }, callerId: 'workspace:w', callId: action
    }));
  return JSON.parse(serializeModelToolResult(result, name, args));
};
const workerTools = buildProjectedGuiTools(ctx, {
  sessionId: session.id, cwd: session.cwd,
  getPolicyState: () => ({ mode: 'auto', planExecuting: false }),
  hostTools: buildCatalogHostTools(ctx).filter(tool => tool.id.startsWith('events.'))
});
const worker = async (action, args) => {
  const tool = workerTools.find(tool => tool.id === `host.events.${action}`);
  return JSON.parse(await tool.execute(args, { sessionId: session.id, cwd: session.cwd }));
};

const id = 'usability-rt-probe', kind = `event.${id}`;
assert.equal((await scheduler('register', { id, description: 'Probe', why: 'Regression' })).result.event.status, 'pending');
assert.equal((await scheduler('review', { id, decision: 'approve' })).result.event.status, 'approved');
for (const [call, kinds] of [
  [scheduler, [kind]], [scheduler, JSON.stringify([kind])], [scheduler, kind], [worker, [kind]], [worker, [id]]
]) {
  const reply = await call('subscribe', { kinds });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(reply.result.subscription.query.kinds, [kind]);
  assert.equal(reply.result.selfDelivery, 'excluded');
  assert.equal((await call('unsubscribe', { id: reply.result.subscription.id })).ok, true);
}
const malformed = await scheduler('subscribe', { kinds: '["no matching kind" ]' });
assert.equal(malformed.ok, false);
assert.match(malformed.error, /事件种类无效.*event\.usability-rt-probe/);
assert.match((await scheduler('subscribe', { kinds: [kind], sessionId: 'orchestrator:w' })).error, /排除自己/);
assert.match((await worker('subscribe', { source: 'fact', types: [kind], scope: session.id })).error, /排除自己/);

const own = (await scheduler('subscribe', { source: 'fact', types: [id] })).result.subscription;
const receiver = (await worker('subscribe', { source: 'fact', types: [kind] })).result.subscription;
assert.deepEqual(own.types, [kind]);
const emitted = (await scheduler('emit', { id, data: { answer: 42 } })).result;
assert.equal(emitted.delivered, 0);
assert.equal(emitted.selfDelivery, 'excluded');
assert.notEqual(emitted.retainedEventId, emitted.fact.id);
assert.equal(log.get(emitted.retainedEventId).type, kind);
await router.replay();
assert.equal(log.subscriptions('orchestrator:w')[0].cursor, log.get(emitted.retainedEventId).sequence);
const ownPage = (await scheduler('list', { subscriptionId: own.id })).result;
assert.deepEqual(ownPage.events, []);
assert.equal(ownPage.selfDelivery, 'excluded');
assert.match((await scheduler('read', { id: emitted.fact.id })).error, /retainedEventId/);
assert.match((await scheduler('read', { id: emitted.retainedEventId })).error, /排除自己/);
const receiverPage = (await worker('list', { subscriptionId: receiver.id })).result;
assert.deepEqual(receiverPage.events.map(event => event.id), [emitted.retainedEventId]);
const payload = (await worker('read', { id: emitted.retainedEventId })).result;
assert.equal(JSON.parse(payload.text).data.answer, 42);
const deliveries = readAgentLedgerFor(ctx, workspace.id).messages;
assert.deepEqual(deliveries.map(message => message.to), [session.id]);
assert.equal(deliveries[0].meta.eventId, emitted.retainedEventId);

assert.equal((await scheduler('unsubscribe', { id: own.id })).ok, true);
assert.equal((await worker('unsubscribe', { id: receiver.id })).ok, true);
assert.equal((await worker('read', { id: emitted.retainedEventId })).ok, false);
const secondId = 'usability-kinds-retained', secondKind = `event.${secondId}`;
assert.equal((await scheduler('register', { id: secondId, description: 'Second probe', why: 'Kinds history' })).ok, true);
assert.equal((await scheduler('review', { id: secondId, decision: 'approve' })).ok, true);
const subscribed = (await worker('subscribe', { kinds: [secondKind], q: 'visible-match' })).result.subscription;
const filtered = (await worker('subscribe', { kinds: [secondKind], q: 'hidden-match' })).result.subscription;
const self = (await scheduler('subscribe', { kinds: [secondKind] })).result.subscription;
const previousDenied = (await worker('list', { subscriptionId: self.id }));
assert.equal(previousDenied.ok, false);
assert.match(previousDenied.error, /订阅.*不存在.*不可访问/);
const retained = (await scheduler('emit', { id: secondId, data: { answer: 'visible-match' } })).result.retainedEventId;
const kindsPage = await worker('list', { subscriptionId: subscribed.id });
assert.equal(kindsPage.ok, true, JSON.stringify(kindsPage));
assert.deepEqual(kindsPage.result.events.map(event => event.id), [retained]);
assert.deepEqual((await worker('list', { subscriptionId: filtered.id })).result.events, []);
assert.deepEqual((await scheduler('list', { subscriptionId: self.id })).result.events, []);
assert.equal(JSON.parse((await worker('read', { id: retained })).result.text).data.answer, 'visible-match');
assert.equal((await worker('unsubscribe', { id: subscribed.id })).ok, true);
assert.equal((await worker('read', { id: retained })).ok, false);
const late = (await worker('subscribe', { kinds: [secondKind] })).result.subscription;
assert.deepEqual((await worker('list', { subscriptionId: late.id })).result.events, []);
assert.equal((await worker('unsubscribe', { id: late.id })).ok, true);
const old = ctx.awareness.addSubscription({
  subscriberSessionId: session.id,
  query: { kinds: [secondKind], workspaceId: workspace.id },
  createdAt: log.get(retained).receivedAt - 1
});
// Same kind, but a fact retained in another workspace is outside this grant.
const outside = log.append({
  source: 'fact', type: secondKind, scope: 'other-worker', workspaceId: 'other',
  receivedAt: Date.now(), summary: 'Other workspace', payload: '{}'
}).event;
assert.deepEqual((await worker('list', { subscriptionId: old.id })).result.events.map(event => event.id), [retained]);
assert.equal((await worker('read', { id: outside.id })).ok, false);
assert.equal((await worker('unsubscribe', { id: old.id })).ok, true);
await fixture[Symbol.asyncDispose]();
console.log('event-subscription-public: scheduler, Worker, retained payload IDs and self-delivery exclusion passed');
