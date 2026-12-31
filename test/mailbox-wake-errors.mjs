/** Wake-path error regressions: corrupted host letters, missing app service, repeated failures, shell targets. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mailbox-wake-errors-'));
const compile = createSharedCompiler(root, tmp);
const load = rel => import(pathToFileURL(compile(rel)).href);
const store = await load('main/metaAgent/messageStore.ts');
const { hostNotificationDelivery } = await load('main/messages/hostNotifications.ts');
const { readMailbox } = await load('main/messages/read.ts');
const { MailboxWakes } = await load('main/messages/wake.ts');
after(() => {
  store.resetMessageStoreChainsForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
function world(overrides = {}) {
  const dir = path.join(tmp, `world-${++seq}`); fs.mkdirSync(dir);
  store.setAgentMessagesUserDataDir(dir);
  let broadcasts = 0;
  const people = new Map(Object.entries({
    a: { id: 'a', name: 'a', runtime: 'pi', workspaceId: 'ws', lifecycle: 'idle' },
    b: { id: 'b', name: 'b', runtime: 'pi', workspaceId: 'ws', lifecycle: 'idle', launchKind: 'shell' },
    c: { id: 'c', name: 'c', runtime: 'pi', workspaceId: 'ws', lifecycle: 'idle' }
  }));
  const ctx = {
    sessions: { get: id => people.get(id), peek: id => people.get(id),
      broadcastMessagesChanged() { broadcasts++; }, isChatRuntime: () => true,
      onLifecycle() { return () => {}; } },
    workspaces: { list: () => [{ id: 'ws', path: dir }] },
    resolveBubbleWorkspaceId: () => 'ws',
    agentSessions: { isOpen: () => true, isBusy: () => false, send: async () => ({ ok: true }) },
    ...overrides
  };
  const seed = entry => store.appendAgentMessageToStore(dir, 'ws', {
    kind: 'notice', ts: Date.now(), receipt: 'stored', fromName: entry.from, toName: entry.to, ...entry
  });
  const ledger = () => store.readAgentMessageLedger(dir, 'ws');
  return { ctx, dir, people, seed, ledger, broadcasts: () => broadcasts };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('a device worker receives only its addressed text and marks it read after the actual receipt', async () => {
  const w = world();
  w.people.get('c').deviceExecution = { job: 'c' };
  const other = await w.seed({ id: 'mail-other', from: 'human', to: 'a', text: 'unrelated message' });
  const text = 'Please amend the previous result. ' + 'x'.repeat(1024) + ' end of instruction.';
  const addressed = await w.seed({ id: 'mail-device', from: 'human', to: 'c', subject: 'Review notes', text });
  const sends = [];
  const wakes = new MailboxWakes(w.ctx, async (_ctx, recipient, ws, payload, _id, needed) => {
    assert.equal(recipient, 'c');
    assert.equal(ws, 'ws');
    assert.equal(needed(), true);
    sends.push(payload);
    assert.equal(w.ledger().messages.find(m => m.id === addressed.id).read, false);
    return { status: 'accepted', method: 'sent' };
  });
  try {
    await wakes.flush('c', 'ws');
    await wakes.flush('c', 'ws');
  } finally { wakes.dispose(); }
  assert.equal(sends.length, 1);
  assert.ok(sends[0].includes(text));
  assert.ok(sends[0].includes('Review notes'));
  assert.doesNotMatch(sends[0], /host\.mail\.read|unrelated message/);
  const messages = w.ledger().messages;
  assert.equal(messages.find(m => m.id === addressed.id).read, true);
  assert.equal(messages.find(m => m.id === other.id).read, false);
});

test('an unanswered device wake stays unread and does not turn into a delivery receipt', async () => {
  const w = world();
  w.people.get('c').deviceExecution = { job: 'c' };
  await w.seed({ id: 'mail-device', from: 'human', to: 'c', text: 'Correction' });
  const wakes = new MailboxWakes(w.ctx, async () => ({ status: 'deferred', reason: 'busy' }));
  try { await wakes.flush('c', 'ws'); } finally { wakes.dispose(); }
  const [item] = w.ledger().messages;
  assert.equal(item.read, false);
  assert.equal(item.notifiedAt, undefined);
});

test('corrupted host event letter is retired without blocking the batch', async () => {
  const w = world();
  const bad = await w.seed({ id: 'mail-bad', from: 'host', to: 'orchestrator:ws', text: 'not-json{',
    meta: { eventId: 'e-bad', subscriptionIds: ['s1'] } });
  const good = await w.seed({ id: 'mail-good', from: 'host', to: 'orchestrator:ws',
    text: JSON.stringify({ eventType: 'session.phase', sourceSessionId: 'a', occurredAt: 1, summary: '相位变化', data: { value: 'needs_you' } }),
    meta: { eventId: 'e-good', subscriptionIds: ['s1'] } });
  const errors = []; const originalError = console.error; console.error = (...a) => errors.push(a);
  let batch;
  try {
    batch = await hostNotificationDelivery(w.ctx, 'ws').prepare();
  } finally { console.error = originalError; }
  assert.ok(batch, 'good letter still prepares a batch');
  assert.deepEqual(batch.ids, [good.id]);
  assert.ok(errors.length >= 1, 'corruption is logged');
  await tick(); await tick();
  const messages = w.ledger().messages;
  assert.equal(messages.find(m => m.id === bad.id).read, true, 'corrupted letter retired as read');
  assert.equal(messages.find(m => m.id === good.id).read, false, 'good letter stays unread');
});

test('missing agentApps service skips the app letter instead of throwing', async () => {
  const w = world();
  await w.seed({ id: 'mail-app', from: 'host', to: 'orchestrator:ws', text: 'ignored',
    meta: { notificationKey: 'app:evt-1' } });
  const batch = await hostNotificationDelivery(w.ctx, 'ws').prepare();
  assert.equal(batch, null, 'nothing preparable while the service is down');
  await tick();
  assert.equal(w.ledger().messages[0].read, false, 'skipped letter stays unread for a later retry');
});

test('a failing wake writes the error once and never rewrites the same reason', async () => {
  const w = world();
  await w.seed({ id: 'mail-1', from: 'a', to: 'c', text: '结果汇报' });
  const warn = console.warn; console.warn = () => {};
  const wakes = new MailboxWakes(w.ctx, async () => { throw new Error('boom-prepare'); });
  try {
    await wakes.flush('c', 'ws');
    await wakes.flush('c', 'ws');
    await wakes.flush('c', 'ws');
  } finally { wakes.dispose(); console.warn = warn; }
  const message = w.ledger().messages[0];
  assert.equal(message.wakeError, 'boom-prepare');
  assert.equal(message.wakeUncertain, undefined);
  assert.equal(w.broadcasts(), 1, 'same failing reason must not rewrite or re-broadcast');
});

test('a paused Worker gets four wake retries, then automatic reminders pause without deleting the letter', async t => {
  const w = world();
  const input = { id: 'm-1', from: 'a', to: 'c', text: '一直未能送达的提醒' };
  const message = await w.seed(input);
  const body = store.agentMessageBodyPath('ws', message.id);
  const send = t.mock.method(w.ctx.agentSessions, 'send', async () => ({
    ok: false, error: 'Worker delivery is paused. Review the previous attempt before sending a new instruction.'
  }));
  const warn = t.mock.method(console, 'warn', () => {});
  const wakes = new MailboxWakes(w.ctx);
  t.after(() => wakes.dispose());

  for (let attempt = 0; attempt < 4; attempt++) await wakes.flush('c', 'ws');
  assert.equal(w.ledger().messages.length, 1, 'the last retry has not run yet');
  assert.equal(fs.existsSync(body), true);

  await wakes.flush('c', 'ws');
  assert.equal(w.ledger().messages[0].wakePaused, true);
  assert.equal(fs.existsSync(body), true);
  const warnings = warn.mock.callCount();
  assert.equal(warnings, 2, 'log the first failure and the final pause');
  wakes.scan('c');
  await wakes.flush('c', 'ws');
  assert.equal(send.mock.callCount(), 5);
  assert.equal(warn.mock.callCount(), warnings);
  assert.equal((await w.seed(input)).wakePaused, true);
  store.resetMessageStoreChainsForTest();
  await wakes.flush('c', 'ws');
  assert.equal(send.mock.callCount(), 5);
  const received = await readMailbox(w.ctx, {}, { id: 'c', hostView: false, workspaceId: 'ws' });
  assert.equal(received.messages[0].text, input.text);
  assert.equal(w.ledger().messages[0].wakePaused, undefined);
  assert.ok((await w.seed({ ...input, id: undefined })).sequence > message.sequence);
});

test('reopening the mailbox keeps the old letter budget and gives newly batched mail its own budget', async t => {
  const w = world();
  const original = await w.seed({ from: 'a', to: 'c', text: 'old letter' });
  let outcome;
  const send = async () => {
    if (outcome) return outcome;
    throw new Error('transport rejected');
  };
  t.mock.method(console, 'warn', () => {});
  const before = new MailboxWakes(w.ctx, send);
  t.after(() => before.dispose());
  for (let attempt = 0; attempt < 4; attempt++) await before.flush('c', 'ws');
  before.dispose();
  store.resetMessageStoreChainsForTest();

  const latest = await w.seed({ from: 'a', to: 'c', text: 'new letter' });
  const after = new MailboxWakes({ ...w.ctx }, send);
  t.after(() => after.dispose());
  outcome = { status: 'deferred', reason: '等待当前回合结束后重查未读信' };
  for (let check = 0; check < 6; check++) await after.flush('c', 'ws');
  assert.deepEqual(w.ledger().messages.map(mail => mail.id), [original.id, latest.id]);

  outcome = { status: 'unsupported', reason: '当前接入未提供原生消息通道' };
  await after.flush('c', 'ws');
  assert.deepEqual(w.ledger().messages.map(mail => mail.wakePaused), [true, undefined]);
  assert.equal(store.readAgentMessageBody(w.dir, 'ws', original), 'old letter');
  assert.equal(store.readAgentMessageBody(w.dir, 'ws', latest), 'new letter');
});

test('a read during the final failed attempt protects the letter and an uncertain attempt is never retired', async t => {
  const w = world();
  w.people.set('d', { ...w.people.get('c'), id: 'd', name: 'd' });
  const read = await w.seed({ from: 'a', to: 'c', text: 'read during admission' });
  const uncertain = await w.seed({ from: 'a', to: 'd', text: 'no native receipt' });
  const attempts = { c: 0, d: 0 };
  let readDuringWake;
  const wakes = new MailboxWakes(w.ctx, async (_ctx, recipient) => {
    ++attempts[recipient];
    if (recipient === 'c' && attempts.c === 5) {
      readDuringWake = await readMailbox(w.ctx, { messageId: read.id }, { id: 'c', hostView: false, workspaceId: 'ws' });
    }
    if (recipient === 'd' && attempts.d === 5) {
      throw Object.assign(new Error('native receipt lost'), { deliveryUncertain: true });
    }
    throw new Error('transport rejected');
  });
  t.after(() => wakes.dispose());
  t.mock.method(console, 'warn', () => {});
  for (let attempt = 0; attempt < 6; attempt++) {
    await wakes.flush('c', 'ws');
    await wakes.flush('d', 'ws');
  }
  assert.deepEqual(attempts, { c: 5, d: 5 });
  assert.equal(readDuringWake.text, 'read during admission');
  const messages = w.ledger().messages;
  assert.equal(messages.find(mail => mail.id === read.id).read, true);
  assert.equal(messages.find(mail => mail.id === uncertain.id).wakeUncertain, true);
  assert.equal(store.readAgentMessageBody(w.dir, 'ws', uncertain), 'no native receipt');
});

test('a matching explicit retry reactivates a paused wake without replacing its body', async t => {
  const w = world();
  const { deliverAgentMessage } = await load('main/messages/deliver.ts');
  const { attachMailboxWakes } = await load('main/messages/wake.ts');
  const owner = attachMailboxWakes(w.ctx);
  t.after(async () => { owner(); await owner.drain(); });
  const input = { from: 'a', to: 'c', text: 'keep me', subject: 'A', idempotencyKey: 'retry' };
  const original = await deliverAgentMessage(w.ctx, input);
  await store.recordAgentMessageWakeFailureInStore('ws', [original.messageId], 'transport rejected', 1);
  assert.equal(w.ledger().messages[0].wakePaused, true);
  await assert.rejects(deliverAgentMessage(w.ctx, { ...input, subject: 'B' }), /不同内容/);
  assert.equal(w.ledger().messages[0].wakePaused, true);
  assert.equal((await deliverAgentMessage(w.ctx, input)).messageId, original.messageId);
  assert.deepEqual(w.ledger().messages.map(m => m.wakePaused), [undefined]);
});

test('pausing an unselected letter allows a batch read to finish', async () => {
  const w = world();
  const first = await w.seed({ from: 'a', to: 'c', text: 'selected letter' });
  const second = await w.seed({ from: 'a', to: 'c', text: 'expires during the batch read' });
  const expiration = store.recordAgentMessageWakeFailureInStore('ws', [second.id], 'transport rejected', 1);
  const received = await readMailbox(w.ctx, { limit: 1 }, { id: 'c', hostView: false, workspaceId: 'ws' });
  await expiration;
  assert.deepEqual(received.messages.map(mail => [mail.id, mail.read]), [[first.id, true]]);
  assert.deepEqual(w.ledger().messages.map(mail => mail.id), [first.id, second.id]);
  assert.equal(w.ledger().messages[1].wakePaused, true);
});

test('letters to a plain shell terminal get a definite wakeError instead of silent stranding', async () => {
  const w = world();
  await w.seed({ id: 'mail-shell', from: 'a', to: 'b', text: '给 shell 的信' });
  const wakes = new MailboxWakes(w.ctx, async () => { throw new Error('must not send to shell'); });
  await wakes.flush('b', 'ws');
  const message = w.ledger().messages[0];
  assert.equal(message.wakeError, '普通 shell 终端不接收唤醒');
  assert.equal(message.notifiedAt, undefined);
  assert.equal(w.broadcasts(), 1);
  await wakes.flush('b', 'ws');
  assert.equal(w.broadcasts(), 1, 'already recorded non-delivery is not rewritten');
});

test('letters to an archived recipient get a definite wakeError instead of silent stranding (X2-F01)', async () => {
  const w = world();
  await w.seed({ id: 'mail-archived', from: 'a', to: 'c', text: '投递后才归档的信' });
  w.people.get('c').archived = true;
  const wakes = new MailboxWakes(w.ctx, async () => { throw new Error('must not send to archived'); });
  await wakes.flush('c', 'ws');
  const message = w.ledger().messages[0];
  assert.equal(message.wakeError, '会话已归档，不再唤醒');
  assert.equal(message.notifiedAt, undefined);
  assert.equal(w.broadcasts(), 1);
  await wakes.flush('c', 'ws');
  assert.equal(w.broadcasts(), 1, 'already recorded non-delivery is not rewritten');
});

test('letters to a deleted recipient get a definite wakeError instead of silent stranding (X2-F01)', async () => {
  const w = world();
  await w.seed({ id: 'mail-deleted', from: 'a', to: 'ghost', text: '投递后才删除的信' });
  const wakes = new MailboxWakes(w.ctx, async () => { throw new Error('must not send to deleted'); });
  await wakes.flush('ghost', 'ws');
  const message = w.ledger().messages[0];
  assert.equal(message.wakeError, '会话已删除，不再唤醒');
  assert.equal(message.notifiedAt, undefined);
  assert.equal(w.broadcasts(), 1);
});
