/** A phone's task, ordinary mail and a wait must agree on the scheduler that may resume. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { ctx, ws, branch, create, load } = f;
const { MobileSchedulerGrants } = load('main/mobileRemote/schedulerGrants.ts');
const { MailboxWakes } = load('main/messages/wake.ts');
const { ResumeWaitStore } = load('main/resumeWait/store.ts');
const { ResumeWaitService } = load('main/resumeWait/service.ts');
const { resumeWaitHost } = load('main/capabilities/hosts/resumeWait.ts');
const { runWithDeliveryOrigin } = load('main/agent/orchestrator/deliveryOrigin.ts');
const { runAsSchedulerTool } = load('main/agent/agentScope.ts');
const { messagingTurnIdentity } = load('main/messaging/sessionAuthority.ts');
const devices = new MobileSchedulerGrants('desktop');
devices.register({ id: 'A', secret: 'a'.repeat(64) });
devices.register({ id: 'B', secret: 'b'.repeat(64) });
const a = devices.forDevice('A'), b = devices.forDevice('B');
const bucket = ctx.orchestrator.ensureBucket(ws);
ctx.orchestrator.buckets = new Map([[ws, bucket]]);
ctx.remoteDeliverySignal = scope => devices.signalFor(scope);
ctx.isRemoteDeliveryAuthorized = scope => !!devices.signalFor(scope);
const recipient = 'orchestrator:' + ws;
const store = new ResumeWaitStore(path.join(f.root, 'waits'));
f.defer(() => store.close());
const continuation = [];
ctx.resumeWait = new ResumeWaitService(store, {
  now: Date.now, isBusy: () => false, desktopEpoch: () => null,
  schedulerBindingCurrent: wait => ctx.isRemoteDeliveryAuthorized(wait.schedulerBinding.remoteScope),
  async deliver(wait, content) {
    continuation.push(wait.schedulerBinding);
    assert.ok(!content.includes(a.remoteScope) && !content.includes(b.remoteScope));
    return { status: 'confirmed' };
  },
  alert() { assert.fail('no model or user alert is necessary'); }
});
const { userMessageId, assistantMessageId } = messagingTurnIdentity('one-request');
bucket.workbenchRemoteAssistantId = assistantMessageId;
const wait = await runWithDeliveryOrigin(bucket, ws, assistantMessageId, userMessageId, true, () =>
  runAsSchedulerTool(async () => resumeWaitHost.waitFor(ctx, {
    condition: { kind: 'mail' }, note: 'review the assignment',
    schedulerBinding: { remoteScope: b.remoteScope, schedulerSessionId: 'forged' }
  }), { workspaceId: ws }), { text: 'start', remoteScope: a.remoteScope, remoteSignal: a.signal });
delete bucket.workbenchRemoteAssistantId;
assert.deepEqual(store.get(wait.id).schedulerBinding, { remoteScope: a.remoteScope, schedulerSessionId: branch });

const notify = async (id, grant) => {
  const row = create(id);
  if (grant) Object.assign(row.workerDelivery.origin, { remote: true, remoteScope: grant.remoteScope });
  await f.begin(row);
  await f.finish(row);
  const notice = f.ledger().find(m => m.meta?.deliveryWorkerId === id);
  assert.ok(notice);
  return notice;
};
const notices = [await notify('desktop'), await notify('other', b), await notify('one', a), await notify('two', a)];
for (const notice of notices) ctx.resumeWait.mail(ws, notice);
assert.equal(store.get(wait.id).triggerId, 'mail:' + notices[2].id);
await ctx.resumeWait.tick();
assert.deepEqual(continuation, [{ remoteScope: a.remoteScope, schedulerSessionId: branch }]);

const groups = [];
const wakes = new MailboxWakes(ctx, async (_app, to, workspaceId, _text, _id, needed, options) => {
  assert.equal(to, recipient);
  assert.equal(workspaceId, ws);
  assert.equal(needed(), true);
  groups.push(options.schedulerBinding);
  return true;
});
f.defer(() => wakes.dispose());
// A host notice needs a verified delivery round. A copied scope and Worker ID
// alone cannot establish that the host actually completed this assignment.
const noRound = { ...notices[2], meta: { ...notices[2].meta, deliveryRound: undefined } };
assert.equal(wakes.currentDeliveryMail(recipient, noRound), false);
for (let i = 0; i < 3; i++) await wakes.flush(recipient, ws);
assert.equal(groups.length, 3, 'desktop and each paired device get separate dispatches');
assert.equal(groups.filter(group => !group).length, 1);
for (const grant of [a, b]) {
  assert.deepEqual(groups.find(group => group?.remoteScope === grant.remoteScope),
    { remoteScope: grant.remoteScope, schedulerSessionId: branch });
}
assert.ok(f.ledger().every(item => item.notifiedAt));

// Invalidate the assignment after storage, before the mailbox wakes.
const stale = await notify('stale', a);
const revoked = await notify('revoked', b);
ctx.sessions.peek('stale').workerDelivery.origin.schedulerSessionId = 'other-branch';
devices.revoke('B');
await wakes.flush(recipient, ws);
assert.equal(groups.length, 3);
for (const notice of [stale, revoked]) assert.equal(f.ledger().find(m => m.id === notice.id)?.notifiedAt, undefined);
devices.close();
console.log('remote scheduler wakes: paired mail, scoped waitFor, batching, branch change and revocation passed');
