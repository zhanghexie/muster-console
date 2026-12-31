/** Real scheduler SQLite lifecycle and ALS, using a temporary workspace only. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

await using fixture = createTemporaryFixture('delivery-sources-');
const root = fixture.path;
const compile = createSharedCompiler(process.cwd(), path.join(root, 'compiled'));
const load = entry => import(pathToFileURL(compile('main/' + entry + '.ts')));
const { SchedulerSessionAdapter } = await load('runtimeKernel/schedulerSession');
const { runAsAgentSession, runAsAgentWorkspace, runAsSchedulerTool, runOutsideAgentScope } =
  await load('agent/agentScope');
const { currentDeliveryTurn, runWithDeliveryOrigin, captureDeliveryTurn } = await load('agent/orchestrator/deliveryOrigin');
const { observeSchedulerDesktopSteer, activateSchedulerDesktopSteer } = await load('agent/orchestrator/internal');
const { availableDeliverySources, readRequirements, saveRequirements, requirementBrief, isBoundDeliveryReader } =
  await load('tasks/deliveryRequirements');
const { RemoteBindingService } = await load('messaging/remoteBindingService');
const { messagingDeliveryScope, messagingTurnIdentity } = await load('messaging/sessionAuthority');
const { currentToolInvocation, runOutsideToolInvocation, runWithToolInvocation } = await load('runtimeKernel/toolInvocation');
const ws = 'sources-ws';
const empty = { display: [], api: [] };
const bucket = { schedulerSession: new SchedulerSessionAdapter(root, ws, empty) };
const ctx = { orchestrator: { ensureBucket: () => bucket } };
const env = { ctx };
const adapters = new Set([bucket.schedulerSession]);
fixture.defer(() => { for (const session of adapters) session.close(); });
const parentId = bucket.schedulerSession.sessionId;
let seq = 0;
const turn = (id, fn, remote = false, options) => runOutsideAgentScope(() =>
  runWithDeliveryOrigin(bucket, ws, 'assistant-' + ++seq, id, remote, () => runAsSchedulerTool(fn, { workspaceId: ws }), options));
const write = (id, content, extra = {}) => {
  const message = { role: 'user', content, id, createdAt: Date.now(), ...extra };
  bucket.schedulerSession.recordMessage(message);
  return message;
};
const request = 'request-1';
const definition = sources => ({ sources, criteria: [{ id: 'verify', kind: 'review',
  description: '确认交付满足选定约束', required: true, source: sources[0] }] });
const save = (sources, previous, requestId = request) => saveRequirements(ctx, ws, requestId, definition(sources), previous);
const pointer = (requirementsRef, requestId = request) => ({
  origin: { schedulerSessionId: parentId, requestId, inputId: 'worker-input' }, requirementsRef
});
const read = d => readRequirements(ctx, ws, d);
const available = offset => availableDeliverySources(ctx, ws, offset);
const unavailable = /source_unavailable/;
const invalid = /invalid_requirements/;
const exact = '不要对外发送！仅生成内部报告 📘';
const u1 = write('u1', ['无关的其他项目', exact, '第三行'].join('\r\n'));
const u2 = write('u2', '仅在工作区内检查，改为两页。');
const duplicate = write('duplicate', u1.content);
const active = bucket.schedulerSession;
assert.deepEqual(available(), { sources: [] });
assert.throws(() => save(['current']), unavailable);
assert.equal(read({ origin: {} }), undefined, 'legacy jobs do not invent a source');
const before = active.revision;
let first, prior, second;
await turn(u1.id, async () => {
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(currentDeliveryTurn(ws).userInputId, u1.id);
  assert.equal(currentDeliveryTurn('foreign'), undefined);
  assert.equal(runOutsideAgentScope(() => currentDeliveryTurn(ws)), undefined);
  await runAsAgentSession('other-worker', async () => {
    assert.deepEqual(available(), { sources: [] });
    assert.throws(() => save(['current']), unavailable);
  });
  assert.deepEqual(available().sources[1], { id: 'current:2', chars: Array.from(exact).length, preview: exact });
  assert.throws(() => available(-1), invalid);
  first = save(['current:2']);
  assert.deepEqual(first.excerpts, [exact]);
  assert.equal(first.sources[0].messageId, 'u1');
  assert.equal(first.sources[0].index, 1);
  assert.equal(first.criteria[0].source, '1');
  assert.equal(save(['current:2']).ref, first.ref);
  const another = save(['current:2'], undefined, 'request-2');
  assert.notEqual(another.ref, first.ref, 'identical text delegated twice gets two identities');
  assert.throws(() => read(pointer(another.ref)), unavailable);
  assert.throws(() => save(['prior:1']), unavailable);
  assert.throws(() => save(['current:4']), unavailable);
  for (const forged of ['u1', '../another', 'current:0', 'source:2', 'current:02', 'prior:5']) {
    assert.throws(() => save([forged]), invalid);
  }
  assert.throws(() => saveRequirements(ctx, ws, request, { ...definition(['current:2']), messageId: 'u2' }), invalid);
  assert.throws(() => saveRequirements(ctx, ws, request, { ...definition(['current:2']), text: '模型编造的原话' }), invalid);
  assert.throws(() => saveRequirements(ctx, 'another', request, definition(['current:2'])), unavailable);
  prior = pointer(first.ref);
});
assert.equal(currentDeliveryTurn(ws), undefined);
assert.equal(before, active.revision, 'saving requirements must not change the visible transcript or invalidate a fork');
const stored = active.requirement(first.ref);
assert.ok(stored && !stored.includes(exact) && !stored.includes('无关的其他项目'));
assert.ok(!JSON.stringify(active.snapshot()).includes(first.ref));
assert.throws(() => active.putRequirement(first.ref, '{}'), /Conflicting/);
assert.deepEqual(read(prior).excerpts, [exact]);
assert.ok(!requirementBrief(first).includes('无关的其他项目'));
assert.match(requirementBrief(first), /不要对外发送！仅生成内部报告 📘/);
await turn(duplicate.id, async () => assert.notEqual(save(['current:2']).ref, first.ref));
await turn(u2.id, async () => {
  assert.throws(() => save(['prior:1'], prior), invalid);
  assert.throws(() => save(['prior:2', 'current:1'], prior), unavailable);
  assert.throws(() => save(['prior:1', 'current:1'], prior, 'different-request'), unavailable);
  second = save(['prior:1', 'current:1'], prior);
  assert.equal(second.previous, first.ref);
  assert.deepEqual(second.excerpts, [exact, u2.content]);
  assert.deepEqual(second.sources.map(s => s.messageId), [u1.id, u2.id]);
  assert.ok(requirementBrief(second).includes('supersedes ' + first.ref));
});
await turn(undefined, async () => {
  assert.deepEqual(available(), { sources: [] });
  assert.throws(() => save(['current']), unavailable);
  assert.throws(() => save(['current'], prior), invalid);
  assert.equal(read(prior).ref, first.ref, 'background work may only reuse the already bound source');
});
const remoteScope = 'a'.repeat(64);
let enterNative;
await turn(u1.id, async () => {
  assert.equal(currentDeliveryTurn(ws).remoteScope, remoteScope);
  assert.equal(currentDeliveryTurn(ws).userInputId, undefined);
  assert.deepEqual(available(), { sources: [] });
  assert.throws(() => save(['current:1']), unavailable);
  assert.throws(() => read(prior), unavailable);
  enterNative = captureDeliveryTurn(ws);
  runOutsideAgentScope(() => enterNative(() => assert.equal(currentDeliveryTurn(ws).remoteScope, remoteScope)));
}, true, { remoteScope });
assert.throws(() => enterNative(() => assert.fail('expired native context')), /turn has ended/);
assert.throws(() => read({ ...prior, origin: { ...prior.origin, remote: true } }), unavailable);
assert.throws(() => read({ ...prior, origin: { ...prior.origin, schedulerSessionId: 'other-branch' } }), unavailable);

// Use the real persisted Channel pairing service. No scope is supplied by the model.
const bindings = new RemoteBindingService({ file: path.join(root, 'pairing.json'), dispatch: async () => ({ text: '' }) });
ctx.isRemoteDeliveryAuthorized = scope => bindings.isRemoteDeliveryAuthorized(scope);
async function pair(room) {
  const source = { provider: 'weixin', botId: 'paired-bot', conversationType: 'group', conversationId: room };
  const grant = { id: 'grant-' + room, source };
  const event = { ...source, channelKey: source.provider, senderId: 'verified-sender', addressed: true,
    senderIsBot: false, messageId: 'pair-' + ++seq, text: bindings.manageScope(grant, 'remote.begin').binding.code };
  assert.match((await bindings.handle(event, grant)).text, /绑定成功/);
  const id = bindings.manageScope(grant, 'remote.status').boundUsers[0].id;
  return { grant, id, scope: messagingDeliveryScope(event, id) };
}
const roomA = await pair('group-A');
const roomB = await pair('group-B');
const pairedTurn = async (room, content, fn, mismatch = false) => {
  const { userMessageId, assistantMessageId } = messagingTurnIdentity('message-' + ++seq);
  const controller = new AbortController();
  write(userMessageId, content);
  bucket.workbenchRemoteAssistantId = assistantMessageId;
  try {
    await runAsAgentWorkspace(ws, () =>
      runWithDeliveryOrigin(bucket, ws, assistantMessageId, userMessageId, true, () => runAsSchedulerTool(() => runWithToolInvocation({
        sessionId: 'orchestrator:' + ws, schedulerSessionId: parentId, turnId: assistantMessageId, toolCallId: 'create',
        remote: true, remoteScope: room.scope
      }, () => fn(controller, userMessageId))), {
        text: mismatch ? content.trim() : content, remoteScope: room.scope, remoteSignal: controller.signal
      }));
  } finally {
    delete bucket.workbenchRemoteAssistantId;
  }
};
const pairedPointer = (ref, room = roomA) => ({ requirementsRef: ref,
  origin: { ...pointer(ref).origin, remote: true, remoteScope: room.scope } });
const remoteLine = '  请保留附件中的所有限制，禁止发送。  ';
const remoteMessage = '不同项目的任务\r\n' + remoteLine + '\n';
let imFirst, imSecond;
await pairedTurn(roomA, remoteMessage, async (_controller, userId) => {
  assert.equal(available().sources[1].preview, remoteLine);
  assert.deepEqual(save(['current']).excerpts, [remoteMessage]);
  const q = saveRequirements(ctx, ws, request, { sources: ['current:2'], artifacts: [{ id: 'report', path: 'result.md' }],
    criteria: [{ id: 'output', kind: 'exists', description: 'Check the report', artifact: 'report', source: 'current:2' }] });
  imFirst = pairedPointer(q.ref);
  assert.equal(q.sources[0].messageId, userId);
  assert.deepEqual(read(imFirst).excerpts, [remoteLine]);
  assert.equal(read(imFirst).criteria[0].source, '1');
  const raw = active.requirement(q.ref);
  for (const hidden of [roomA.id, roomA.scope, 'verified-sender', 'group-A', remoteLine, '不同项目']) {
    assert.ok(!raw.includes(hidden));
  }
  assert.ok(!JSON.stringify(active.snapshot()).includes(roomA.scope));
  const actual = currentToolInvocation();
  for (const mismatch of [{ turnId: 'another' }, { remoteScope: roomB.scope }, { schedulerSessionId: 'other' }, { remote: false }]) {
    runOutsideToolInvocation(() => runWithToolInvocation({ ...actual, ...mismatch }, () => {
      assert.throws(() => available(), unavailable);
      assert.throws(() => save(['current:2']), unavailable);
      assert.throws(() => read(imFirst), unavailable);
    }));
  }
  assert.throws(() => read(prior), unavailable);
  assert.throws(() => save(['prior:1', 'current:1'], prior), unavailable);
});
assert.deepEqual(read(imFirst).excerpts, [remoteLine], 'host recovery rechecks the persisted pairing');
assert.throws(() => read(pointer(imFirst.requirementsRef)), unavailable, 'remote references cannot be relabeled local');
assert.throws(() => read(pairedPointer(imFirst.requirementsRef, roomB)), unavailable);
await turn(u1.id, async () => assert.throws(() => read(imFirst), unavailable));
await pairedTurn(roomB, '另一个群', async () => {
  assert.throws(() => read(imFirst), unavailable);
  assert.throws(() => save(['current', 'prior:1'], imFirst), unavailable);
  assert.throws(() => read(pairedPointer(imFirst.requirementsRef, roomB)), unavailable);
});
await pairedTurn(roomA, ' 第二条要求 ', async controller => {
  imSecond = pairedPointer(save(['prior:1', 'current'], imFirst).ref);
  assert.deepEqual(read(imSecond).excerpts, [remoteLine, ' 第二条要求 ']);
  controller.abort();
  assert.throws(() => available(), unavailable);
  assert.throws(() => save(['current']), unavailable);
  assert.throws(() => read(imSecond), unavailable);
});
await pairedTurn(roomA, '  leading whitespace  ', async () => {
  assert.throws(() => available(), unavailable);
  assert.throws(() => save(['current']), unavailable);
  assert.throws(() => saveRequirements(ctx, ws, request, { criteria: [
    { id: 'check', description: 'Cannot bypass provenance', kind: 'review' }
  ] }), unavailable);
}, true);
// A verified background wake can check the saved assignment without creating
// a new user instruction. Replayed IM text, a different pairing or a stale turn cannot.
const wake = async (room, kind, check) => {
  const controller = new AbortController();
  const turnId = 'wake-' + ++seq;
  await runAsAgentWorkspace(ws, () => runWithDeliveryOrigin(bucket, ws, turnId, undefined, true, () =>
    runAsSchedulerTool(() => runWithToolInvocation({ sessionId: 'orchestrator:' + ws, schedulerSessionId: parentId,
      turnId, toolCallId: 'review', remote: true, remoteScope: room.scope }, () => check(controller))),
    { cause: { kind, id: 'notice' }, remoteScope: room.scope, remoteSignal: controller.signal }));
};
await wake(roomA, 'wake', async controller => {
  assert.deepEqual(read(imSecond).excerpts, [remoteLine, ' 第二条要求 ']);
  assert.deepEqual(available(), { sources: [] });
  assert.throws(() => save(['current']), unavailable);
  assert.throws(() => save(['prior:1', 'current'], imSecond), unavailable);
  assert.throws(() => read(pairedPointer(imSecond.requirementsRef, roomB)), unavailable);
  controller.abort();
  assert.throws(() => read(imSecond), unavailable);
});
await wake(roomA, 'remote', async () => assert.throws(() => read(imSecond), unavailable));
await wake(roomB, 'wake', async () => assert.throws(() => read(imSecond), unavailable));
const remoteWorker = { id: 'worker', workspaceId: ws, meta: { workerCompletionNotice: 'enabled' },
  workerDelivery: { ...imSecond, assignmentId: 'worker:worker', round: 1, revision: 1, review: 'working', deliveryRef: 'd' } };
const authority = { inputId: imSecond.origin.inputId, isCurrent: () => true };
const canRead = auth => runAsAgentSession('worker', async () => isBoundDeliveryReader(ctx, remoteWorker), auth);
assert.equal(await canRead(), false, 'a direct /bind chat must not inherit a delegated task');
assert.equal(await canRead({ ...authority, inputId: 'wrong' }), false);
assert.equal(await canRead(authority), true);

for (const extra of [{ queued: true }, { schedulerBackground: true }, { host: true }, { steering: 'host' },
  { source: 'scheduler' }, { source: 'agent' }, { role: 'assistant' }]) {
  const id = write('untrusted-' + ++seq, '不能作为用户原话', extra).id;
  await turn(id, async () => {
    assert.throws(() => available(), unavailable);
    assert.throws(() => save(['current']), unavailable);
  });
}
const secret = 'ghp_' + 'X'.repeat(28);
write('sensitive', '条款\n' + secret);
await turn('sensitive', async () => {
  assert.throws(() => available(), unavailable);
  assert.throws(() => save(['current:1']), unavailable);
});
await turn(u1.id, async () => {
  for (const field of ['id', 'description']) {
    const input = definition(['current:2']);
    input.criteria[0][field] = secret;
    assert.throws(() => saveRequirements(ctx, ws, request, input),
      error => invalid.test(error.message) && !error.message.includes(secret));
  }
});
const pagination = Array.from({ length: 13 }, (_, i) => i === 11 ? '📚'.repeat(1201) : 'line-' + i);
write('long', pagination.join('\n'));
await turn('long', async () => {
  const page = available();
  assert.equal(page.sources.length, 12);
  assert.equal(page.nextOffset, 12);
  assert.equal(page.sources.at(-1).preview, '📚'.repeat(120));
  assert.equal(page.sources.at(-1).chars, 1201);
  assert.deepEqual(available(page.nextOffset).sources, [{ id: 'current:13', chars: 7, preview: 'line-12' }]);
  assert.throws(() => save(['current:12']), unavailable);
  assert.deepEqual(save(['current:13']).excerpts, ['line-12']);
});
write('two-lines', '📗'.repeat(650) + '\n' + '📙'.repeat(600));
await turn('two-lines', async () => {
  assert.throws(() => save(['current:1', 'current:2']), /No quote was truncated/);
});
const edited = write('editable', 'model input');
await turn(edited.id, async () => {
  write(edited.id, 'replaced before source selection');
  assert.throws(() => available(), unavailable);
  assert.throws(() => save(['current']), unavailable);
}, false, { text: edited.content });
await turn(u1.id, async () => {
  assert.throws(() => available(), unavailable, 'a prefix pretending to be the actual input cannot bind');
}, false, { text: 'injected context\n' + u1.content });
await turn(u1.id, async () => {
  await turn(u2.id, async () => assert.equal(currentDeliveryTurn(ws).userInputId, u2.id));
  assert.equal(currentDeliveryTurn(ws), undefined, 'a late superseded turn must never recover the old input');
  assert.throws(() => save(['current']), unavailable);
});
let releaseDetached;
const detached = new Promise(resolve => { releaseDetached = resolve; });
let afterReturn;
await turn(u1.id, async () => {
  afterReturn = detached.then(() => currentDeliveryTurn(ws));
});
releaseDetached();
assert.equal(await afterReturn, undefined, 'a detached callback must lose request authority at settlement');

const steer = write('steer', '已实际收到的更正', { steering: 'send' });
await turn(u1.id, async () => {
  const session = bucket.piSession = {};
  const pending = { id: steer.id, text: steer.content, serial: 1, accepted: false, consumed: false, session };
  Object.assign(bucket, { busy: true, desktopPendingSteers: [pending], desktopSteerSerial: 1, desktopSteersInFlight: 1 });
  const observe = content => observeSchedulerDesktopSteer(env, bucket, ws, { type: 'message_start', message: { role: 'user', content } });
  observe('模型改写的提醒');
  assert.equal(pending.consumed, false);
  assert.equal(currentDeliveryTurn(ws).userInputId, u1.id);
  observe(steer.content);
  assert.equal(pending.consumed, true);
  assert.equal(currentDeliveryTurn(ws).userInputId, u1.id, 'consumption without engine acceptance is insufficient');
  pending.accepted = true;
  bucket.desktopSteersInFlight = 0;
  activateSchedulerDesktopSteer(env, bucket, ws);
  assert.equal(currentDeliveryTurn(ws).userInputId, steer.id);
  assert.deepEqual(save(['current']).excerpts, [steer.content]);
});

// Closing and reopening the active adapter must preserve its definitions and validate pointers again.
await active.flush('fixture');
active.close();
adapters.delete(active);
const reopened = new SchedulerSessionAdapter(root, ws, empty);
bucket.schedulerSession = reopened;
adapters.add(reopened);
assert.equal(read(prior).ref, first.ref);
assert.deepEqual(read(pointer(second.ref)).excerpts, [exact, u2.content]);
assert.deepEqual(read(imSecond).excerpts, [remoteLine, ' 第二条要求 ']);
await pairedTurn(roomA, 'remove', async () => {
  bindings.manageScope(roomA.grant, 'remote.revoke', roomA.id);
  assert.throws(() => read(imSecond), unavailable);
  assert.throws(() => available(), unavailable);
  assert.throws(() => save(['current']), unavailable);
});
assert.equal(await canRead(authority), false);
assert.throws(() => read(imFirst), unavailable);
const rebound = await pair('group-A');
await pairedTurn(rebound, 'same sender and room, different grant', async () => {
  assert.throws(() => read(imSecond), unavailable);
  assert.throws(() => read(pairedPointer(imSecond.requirementsRef, rebound)), unavailable);
  assert.throws(() => save(['prior:1', 'current'], imSecond), unavailable);
});
const child = await reopened.prepareFork([u1, u2], 'synthetic-pi-file', u2.id);
adapters.add(child);
bucket.schedulerSession = child;
assert.equal(child.deliverySource(u1.id).content, u1.content);
assert.equal(child.requirement(first.ref), undefined, 'a fork copies the display only');
assert.throws(() => read(prior), unavailable);
await turn(u2.id, async () => {
  assert.throws(() => save(['prior:1', 'current'], prior), unavailable);
  const own = save(['current']);
  assert.notEqual(own.ref, second.ref);
  assert.equal(own.branch, child.sessionId);
});
bucket.schedulerSession = reopened;
assert.equal(read(prior).ref, first.ref, 'switching branches must not revoke an in-flight parent delivery');
write(u2.id, 'changed while the Worker was active');
assert.throws(() => read(pointer(second.ref)), unavailable);
assert.equal(read(prior).ref, first.ref);
reopened.recordEdit({ removeIds: [u1.id] });
assert.throws(() => read(prior), unavailable);
reopened.persist(empty);
assert.equal(reopened.requirement(first.ref), undefined);
reopened.persist({ display: [u1, u2], api: [] });
assert.throws(() => read(prior), unavailable, 'restoring the same display after clear must not revive deleted authority');
child.publishFork();
const restored = new SchedulerSessionAdapter(root, ws, empty);
adapters.add(restored);
bucket.schedulerSession = restored;
assert.equal(restored.sessionId, child.sessionId);
assert.throws(() => read(prior), unavailable);
console.log('delivery-sources: SQLite references, branches, clear/restore, pinned ALS sources, steer acceptance and sensitive input passed');
