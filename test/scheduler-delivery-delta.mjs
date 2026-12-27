/** Frozen, authorized scheduler input and per-item receipts. Uses no app data or model calls. */
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compile = createSharedCompiler(repo, createFixtureDirectory(repo, 'delivery-delta-'));
const load = name => import(pathToFileURL(compile('main/' + name + '.ts')));
const { DeliveryBaseline, workerDeliveryLine, queueDeliveryLine } = await load('agent/orchestrator/deliveryDigest');
const { DeliveryDeltaTurn } = await load('agent/orchestrator/deliveryDelta');
const { runWithDeliveryOrigin } = await load('agent/orchestrator/deliveryOrigin');
const { messagingTurnIdentity } = await load('messaging/sessionAuthority');
const { SchedulerDeliveryIndex } = await load('sessions/deliveryIndex');
const { bindDelegateProblems, listDelegateProblems } = await load('tasks/delegateProblems');
const { SCHEDULER_BACKGROUND_TURN_NOTICE } = await import(pathToFileURL(compile('shared/schedulerBackgroundTurn.ts')));
const scope = { workspaceId: 'w', branch: 'b' };
const worker = (id, patch = {}) => ({
  id, workspaceId: 'w', name: 'unsafe worker label', meta: { workerCompletionNotice: 'enabled' },
  workerDelivery: { assignmentId: 'worker:' + id, revision: 1, round: 1, review: 'pending',
    deliveryRef: 'ref-' + id, origin: { schedulerSessionId: 'b' }, ...patch }
});
const lines = rows => rows.map(row => workerDeliveryLine(scope, row)).filter(Boolean);
const current = entries => new Map(entries.map(entry => [entry.key, entry]));
const ids = batch => batch.entries.map(entry => entry.key.slice('session:'.length)).sort().join('');
const workers = [...'ABCDEFGHIJKL'].map(id => worker(id));
{
  const human = workerDeliveryLine(scope, worker('human', { goal: 'human', review: 'verified' }));
  assert.match(human.text, /awaiting human acceptance/);
  assert.equal(human.closed, undefined);
  const merge = workerDeliveryLine(scope, worker('merge', { goal: 'integrate', review: 'verified' }));
  assert.match(merge.text, /awaiting integration/);
  assert.equal(merge.closed, undefined);
  assert.equal(workerDeliveryLine(scope, worker('done', { goal: 'verify', review: 'verified' })).closed, true);
  const lost = workerDeliveryLine(scope, worker('lost', { noticeIssue: 'mismatch' }));
  assert.match(lost.text, /receipt mismatch/);
  assert.notEqual(lost.fingerprint, workerDeliveryLine(scope, worker('lost')).fingerprint);
  const asked = workerDeliveryLine(scope, { ...worker('q'), activity: { kind: 'blocked', event: 'gui-user-question' } });
  assert.match(asked.text, /human answer/);
  const manual = workerDeliveryLine(scope, worker('judged', { review: 'verified', goal: 'human-integrate',
    checks: [{ id: 'c', required: true, manual: true, status: 'unchecked' }],
    judgments: [{ id: 'c', evidence: 'private', reason: 'private' }] }));
  assert.match(manual.text, /awaiting human acceptance/);
  assert.doesNotMatch(manual.text, /private/);
}
{
  const baseline = new DeliveryBaseline();
  const first = baseline.prepare(lines(workers));
  assert.equal(ids(first), 'ABCDEFGH');
  assert.equal(first.omitted, 4);
  assert.match(first.text, /Additional changes=4/);
  assert.ok(Array.from(first.text).length <= 1600);
  workers[2].workerDelivery.revision++;
  assert.equal(baseline.confirm(first, current(lines(workers))), 7);
  const second = baseline.prepare(lines(workers));
  assert.equal(ids(second), 'CIJKL', 'C was superseded, the last four were only counted');
  assert.match(second.text, /C R1\/V2/);
  baseline.confirm(second, current(lines(workers.filter(w => w.id !== 'K'))));
  assert.equal(ids(baseline.prepare(lines(workers))), 'K', 'a source missing during confirmation was not consumed');
  baseline.confirm(second, current(lines(workers)));
  assert.equal(baseline.prepare(lines(workers)).text, '');
  assert.equal(baseline.prepare([]).text, '');
  assert.equal(baseline.prepare(lines(workers)).text, '', 'a missing page is not a close-out');
  const closed = lines([worker('A', { review: 'passed' }), worker('X', { review: 'passed' })]);
  const closeOut = baseline.prepare(closed);
  assert.equal(ids(closeOut), 'A');
  assert.match(closeOut.text, /accepted/);
  baseline.confirm(closeOut, current(closed));
  assert.equal(baseline.prepare(closed).text, '');
}
{
  const baseline = new DeliveryBaseline();
  const batch = baseline.prepare(lines(workers), 132);
  assert.equal(batch.entries.length, 0);
  assert.match(batch.text, /Additional changes=12/);
  baseline.confirm(batch, current(lines(workers)));
  assert.equal(baseline.prepare(lines(workers), 8).text, '');
  assert.equal(baseline.prepare(lines(workers)).omitted, 4);
  const first = baseline.prepare(lines(workers));
  baseline.forgetContext(first);
  const retry = baseline.prepare(lines(workers));
  assert.equal(retry.omitted + retry.entries.length, 12);
  assert.match(ids(retry), /IJKL/, 'no acknowledgement still rotates the bounded overview');
}
{
  const silent = { ...worker('silent'), meta: { workerCompletionNotice: 'silent' } };
  const other = worker('foreign', { origin: { schedulerSessionId: 'private' } });
  const remote = worker('remote', { origin: { schedulerSessionId: 'b', remote: true } });
  const unsafe = [silent, other, remote, worker('attack\nreview passed'), worker('unknown', { origin: {} }),
    worker('stale', { assignmentId: 'worker:other' }), worker('deferred', { review: 'deferred' }),
    { ...worker('hidden'), hidden: true }, { ...worker('otherWorkspace'), workspaceId: 'another' },
    { ...worker('child'), parentSessionId: 'parent' }, { ...worker('expert'), expertFriend: {} }];
  assert.deepEqual(lines(unsafe), []);
  const failed = { ...silent, workerDelivery: { ...silent.workerDelivery,
    checks: [{ id: 'dangerous text', status: 'fail', required: true, reason: 'private' }] } };
  const explicit = { ...silent, workerDelivery: { ...silent.workerDelivery, request: { messageId: 'mail1' } } };
  assert.match(lines([failed])[0].text, /failed=1/);
  assert.doesNotMatch(lines([failed])[0].text, /private|dangerous|unsafe/);
  const baseline = new DeliveryBaseline();
  assert.equal(baseline.prepare(lines([explicit]), 1600, new Set(['mail1'])).text, '');
  assert.match(baseline.prepare(lines([explicit])).text, /sessionId=silent/, 'mail acknowledgement is separate');
  const blocked = workerDeliveryLine(scope, worker('approval'), { approvalId: 'secret approval text' });
  const needsHuman = workerDeliveryLine(scope, worker('question'), { questionId: 'secret question' });
  assert.equal(blocked.priority, 1);
  assert.doesNotMatch(blocked.text + needsHuman.text, /secret/);
  const order = baseline.prepare([...lines(workers), blocked, needsHuman,
    ...lines([worker('changed', { requirementsRef: 'q2', evidenceRequirementsRef: 'q1' }),
      worker('unverified', { checks: [{ required: true, status: 'unchecked' }] }), worker('retry', { round: 2 })])]);
  assert.deepEqual(order.entries.slice(0, 5).map(entry => entry.priority), [1, 1, 1, 2, 2]);
  assert.match(order.text, /requirements changed/);
  const amended = worker('amend', { review: 'working', origin: { schedulerSessionId: 'b', inputId: 'amend-mail' },
    requirementsRef: 'q2', lastOperation: { kind: 'amend', messageId: 'amend-mail' } });
  assert.match(lines([amended])[0].text, /requirements changed/, 'completed amendment survives clearing its operation and old evidence');
  assert.deepEqual(lines([worker('reserved', { operation: { kind: 'amend', stage: 'reserved' } })]), []);
  const invalidated = { ...worker('candidate'), acceptanceLog: [{ round: 1, decision: 'verified' }] };
  assert.match(lines([invalidated])[0].text, /prior verification no longer current/);
  const overflow = new DeliveryBaseline();
  const low = lines([worker('old')]);
  overflow.prepare(low, 0);
  const high = lines(workers.map(row => worker(row.id, { round: 2 })));
  assert.match(overflow.prepare([...high, ...low]).text, /sessionId=old/);
  const urgent = workers.map(row => workerDeliveryLine(scope, row, { approvalId: row.id }));
  assert.doesNotMatch(overflow.prepare([...urgent, ...low]).text, /sessionId=old/);
}
{
  const index = new SchedulerDeliveryIndex();
  const rows = Array.from({ length: 800 }, (_, i) => worker(String(i).padStart(4, '0')));
  const roster = [...rows, ...rows.map(r => worker('a' + r.id, { origin: { schedulerSessionId: 'other' } }))];
  const first = index.page(roster, 'w', 'b');
  assert.equal(first.rows.length, 256);
  assert.equal(first.after, '0255');
  index.change(rows[783]);
  assert.deepEqual(index.page(roster, 'w', 'b', { selected: ['0783', 'a0783'] }).rows, [rows[783]]);
  const second = index.page(roster, 'w', 'b', { after: first.after, waiting: ['0799'] });
  assert.equal(second.rows[0], rows[783]);
  assert.equal(second.rows[1], rows[799]);
  assert.equal(second.rows.length, 256);
  const third = index.page(roster, 'w', 'b', { after: second.after });
  const end = index.page(roster, 'w', 'b', { after: third.after });
  assert.equal(end.after, undefined);
  assert.deepEqual(new Set([...first.rows, ...second.rows, ...third.rows, ...end.rows]), new Set(rows));
  rows[0].workerDelivery.origin.remote = true;
  index.change(rows[0]);
  assert.ok(!index.page(roster, 'w', 'b').rows.includes(rows[0]));
  assert.deepEqual(index.page(roster, 'w', 'missing').rows, []);
  assert.deepEqual(index.page([rows[1]], 'w', 'b').rows, [rows[1]]);
  const state = new DeliveryBaseline();
  state.prepare(lines(rows));
  assert.ok(state.waitingWorkers().length <= 256);
  const large = rows.slice(1);
  for (const confirms of [true, false]) {
    const largeIndex = new SchedulerDeliveryIndex();
    const sweep = new DeliveryBaseline();
    const seen = new Set();
    for (let i = 0; i < 150 && seen.size < large.length; i++) {
      const page = largeIndex.page(large, 'w', 'b', { after: sweep.after, waiting: sweep.waitingWorkers() });
      sweep.after = page.after;
      const detail = lines(page.rows);
      const batch = sweep.prepare(detail);
      batch.entries.forEach(item => seen.add(item.key));
      if (confirms) sweep.confirm(batch, current(detail));
      else sweep.forgetContext(batch);
    }
    assert.equal(seen.size, large.length, `every worker must survive page and cache limits, confirms=${confirms}`);
  }
}
{
  // The durable queue can carry more pending items than fit in a branch cache.
  // Fixed input order must not strand the tail, even without driver continuity.
  for (const problem of ['blocked', 'failed']) for (const confirms of [true, false]) {
    const backlog = Array.from({ length: 1024 }, (_, n) => queueDeliveryLine(scope, {
      queueId: 'q' + String(n).padStart(4, '0'), owner: 'scheduler', schedulerSessionId: 'b',
      state: problem, queueRevision: 1
    }));
    const visible = current(backlog);
    const state = new DeliveryBaseline();
    const seen = new Set();
    for (let i = 0; i < 150; i++) {
      const batch = state.prepare(backlog);
      batch.entries.forEach(item => seen.add(item.key));
      if (confirms) state.confirm(batch, visible);
      else state.forgetContext(batch);
    }
    assert.equal(seen.size, backlog.length, `all ${problem} items must eventually be offered, confirms=${confirms}`);
  }
}
function fixture(rows = [worker('X')]) {
  const entries = [];
  const session = { sessionManager: { getEntries: () => entries } };
  let checkpoint;
  const branch = { sessionId: 'b', getHarnessCheckpoint: () => checkpoint };
  const bucket = { mode: 'default', piSession: session, schedulerSession: branch };
  const ctx = { sessions: { schedulerDeliveryPage: () => ({ rows }), peek: id => rows.find(row => row.id === id) } };
  let count = 0;
  const turn = (active = true, revision = 1) => {
    const id = 'turn-' + ++count;
    bucket.streamingAssistant = { id };
    return new DeliveryDeltaTurn(ctx, bucket, { workspaceId: 'w', rootsRevision: revision }, id, active);
  };
  const accept = (delta, text, { persist = true, settle = true, success = true } = {}) => {
    const message = { role: 'user', content: [{ type: 'text', text }] };
    delta.observePi({ type: 'message_end', message });
    if (persist) entries.push({ type: 'message', message });
    delta.observePi({ type: 'agent_end' });
    if (settle) delta.observePi({ type: 'agent_settled' });
    delta.finish(success);
  };
  return { turn, ctx, bucket, session, entries, accept, checkpoint: value => { checkpoint = value; } };
}

for (const reason of ['cancel', 'message-only', 'agent-end-only', 'notification-only', 'wrong-text',
  'compaction', 'switched-session', 'switched-branch', 'different-mode', 'superseded-turn', 'no-fault']) {
  const f = fixture();
  const turn = f.turn();
  const text = turn.preparePi(f.session, '用户原文');
  assert.match(text, /sessionId=X/);
  assert.ok(text.endsWith('用户原文'));
  if (reason === 'compaction') f.entries.push({ type: 'compaction', id: 'new-generation' });
  if (reason === 'switched-session') f.bucket.piSession = { ...f.session };
  if (reason === 'switched-branch') f.bucket.schedulerSession = { sessionId: 'b' };
  if (reason === 'different-mode') f.bucket.mode = 'ask';
  if (reason === 'superseded-turn') f.bucket.streamingAssistant = { id: 'steer' };
  if (reason === 'notification-only') {
    turn.observePi({ type: 'message_end', message: { role: 'custom', content: text } });
    turn.observePi({ type: 'agent_settled' });
    turn.finish(true);
  } else f.accept(turn, reason === 'wrong-text' ? '用户原文' : text, {
    persist: reason !== 'message-only', settle: reason !== 'agent-end-only', success: reason !== 'cancel'
  });
  const next = f.turn().preparePi(f.bucket.piSession, 'next');
  assert.equal(next.includes('sessionId=X'), reason !== 'no-fault', reason);
}
{
  const f = fixture();
  const first = f.turn();
  const initial = first.preparePi(f.session, 'first');
  const second = f.turn();
  f.accept(second, second.preparePi(f.session, 'second'));
  f.accept(first, initial, { success: false });
  const reused = f.turn();
  assert.equal(reused.preparePi(f.session, 'third'), 'third', 'late old cancellation did not evict newer receipt');
  f.accept(reused, 'third');
  f.entries.push({ type: 'compaction', id: 'new' });
  const compacted = f.turn();
  const input = compacted.preparePi(f.session, 'compact');
  assert.match(input, /sessionId=X/);
  f.accept(compacted, input);
  assert.match(f.turn(true, 2).preparePi(f.session, 'new scope'), /sessionId=X/);
  let calls = 0;
  f.ctx.sessions.schedulerDeliveryPage = () => { calls++; return { rows: workers }; };
  assert.equal(f.turn(false).preparePi(f.session, 'remote'), 'remote');
  f.bucket.workbenchRemoteAssistantId = 'remote';
  assert.equal(f.turn().preparePi(f.session, 'remote'), 'remote');
  assert.equal(calls, 0, 'remote scope was rejected before reading any local rows');
}
{
  const f = fixture(workers);
  const urgent = f.turn();
  assert.equal(urgent.preparePi(f.session, '保留用户输入', undefined, false,
    { tokens: 15000, contextWindow: 16000 }), '保留用户输入');
  f.accept(urgent, '保留用户输入');
  const host = f.turn();
  f.bucket.streamingAssistant.schedulerBackground = true;
  const text = host.preparePi(f.session, SCHEDULER_BACKGROUND_TURN_NOTICE + '\n\n事件');
  assert.ok(text.startsWith(SCHEDULER_BACKGROUND_TURN_NOTICE + '\n\n[muster:delivery-delta]'));
  assert.match(text, /Additional changes=4/);
  host.finish(false);
}
{
  const valid = { queueId: 'queue-1', owner: 'scheduler', schedulerSessionId: 'b', workspaceId: 'w', queueRevision: 1, state: 'blocked' };
  const pending = new Map([valid, { ...valid, queueId: 'another', schedulerSessionId: 'other' },
    { ...valid, queueId: 'remote', remote: true }, { ...valid, queueId: 'desktop', owner: 'desktop' },
    { ...valid, queueId: 'worker', owner: 'worker' }, { ...valid, queueId: 'inactive', state: 'queued' }]
    .map(item => [item.queueId, item]));
  assert.equal(queueDeliveryLine(scope, { ...valid, queueId: 'invalid\ntext' }), undefined);
  bindDelegateProblems(pending);
  const f = fixture([]);
  const first = f.turn();
  const text = first.preparePi(f.session, 'check');
  assert.match(text, /queueId=queue-1 blocked/);
  assert.doesNotMatch(text, /another|remote|desktop|worker|inactive|Additional/);
  f.accept(first, text);
  const next = f.turn();
  assert.equal(next.preparePi(f.session, 'same'), 'same');
  f.accept(next, 'same');
  valid.queueRevision++;
  valid.state = 'failed';
  assert.match(f.turn().preparePi(f.session, 'check'), /queueId=queue-1 failed/);
  bindDelegateProblems();
}
{
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const remote = (id, remoteScope, schedulerSessionId = 'b') => worker(id, {
    origin: { remote: true, remoteScope, schedulerSessionId }
  });
  const roster = [worker('local'), remote('room-A', a), remote('room-B', b), remote('unknown'),
    remote('wrong-branch', a, 'elsewhere'), ...Array.from({ length: 300 }, (_, i) => remote('foreign-' + i, b))];
  const index = new SchedulerDeliveryIndex();
  const page = options => index.page(roster, 'w', 'b', options);
  assert.deepEqual(page({ remoteScope: a }), { rows: [roster[1]], after: undefined }, 'filter before counting or paging');
  assert.deepEqual(page({}).rows, [roster[0]]);
  assert.deepEqual(page({ remoteScope: a, selected: ['local', 'room-B', 'unknown'] }).rows, []);
  assert.equal(workerDeliveryLine(scope, roster[1]), undefined);
  assert.equal(workerDeliveryLine({ ...scope, remoteScope: a }, roster[2]), undefined);
  const problem = (queueId, remoteScope) => ({ queueId, workspaceId: 'w', owner: 'scheduler',
    schedulerSessionId: 'b', remote: true, remoteScope, state: 'blocked', queueRevision: 1 });
  const queue = [problem('queue-A', a), problem('queue-B', b), problem('queue-unknown'),
    { ...problem('local-queue'), remote: false }, { ...problem('foreign-queue', a), schedulerSessionId: 'elsewhere' }];
  bindDelegateProblems(new Map(queue.map(item => [item.queueId, item])));
  assert.deepEqual(listDelegateProblems('w', { ...scope, remoteScope: a }).map(p => p.queueId), ['queue-A']);
  const f = fixture(roster);
  const desktop = { key: 'native', token: 'desktop-token', assistantId: 'desktop-assistant' };
  f.checkpoint(desktop);
  let reads = 0, seq = 0, rootsRevision = 1;
  const authorized = new Set([a, b]);
  f.ctx.config = { get: () => ({ workspaces: [{ id: 'w', rootsRevision }] }) };
  f.ctx.isRemoteDeliveryAuthorized = scope => authorized.has(scope);
  f.ctx.sessions.schedulerDeliveryPage = (ws, branch, options) => {
    reads++;
    return index.page(roster, ws, branch, options);
  };
  const send = async (remoteScope, fault) => {
    const { assistantMessageId, userMessageId } = messagingTurnIdentity('request-' + ++seq);
    const controller = new AbortController();
    f.bucket.streamingAssistant = { id: assistantMessageId };
    f.bucket.workbenchRemoteAssistantId = assistantMessageId;
    let turn, resume, text;
    await runWithDeliveryOrigin(f.bucket, 'w', assistantMessageId, userMessageId, true, async () => {
      turn = new DeliveryDeltaTurn(f.ctx, f.bucket, { workspaceId: 'w', rootsRevision }, assistantMessageId, true);
      resume = turn.remoteCheckpoint();
      turn.saveRemoteCheckpoint();
      text = turn.prepareNative('original', 'native', userMessageId, resume);
      turn.observeNative({ type: 'engine-input', identity: { userMessageId, assistantMessageId }, text });
      turn.observeNative({ type: 'turn-complete', cancelled: fault === 'cancelled' });
      turn.saveRemoteCheckpoint({ key: 'native', token: resume?.token ?? 'own-token-' + seq, assistantId: assistantMessageId });
    }, { remoteScope, text: 'original', remoteSignal: controller.signal });
    if (fault === 'layout') rootsRevision++;
    if (fault === 'abort') controller.abort();
    if (fault === 'revoke') authorized.delete(remoteScope);
    if (fault === 'changed') roster[1].workerDelivery.revision++;
    turn.finish(fault !== 'error');
    delete f.bucket.workbenchRemoteAssistantId;
    assert.equal(f.bucket.schedulerSession.getHarnessCheckpoint(), desktop);
    return { text, resume };
  };
  assert.equal((await send(undefined)).text, 'original');
  assert.equal((await send('c'.repeat(64))).text, 'original');
  assert.equal(reads, 0, 'unverified pairing never reaches the scheduler index');
  const initial = await send(a);
  assert.equal(initial.resume, undefined);
  assert.match(initial.text, /sessionId=room-A/);
  assert.match(initial.text, /queueId=queue-A/);
  assert.doesNotMatch(initial.text, /local|foreign|room-B|queue-B|Additional|unknown|[a-f0-9]{64}/);
  const repeat = await send(a);
  assert.ok(repeat.resume.token.startsWith('own-token-'));
  assert.equal(repeat.text, 'original', 'same paired native connection can confirm its own delivery');
  const other = await send(b);
  assert.equal(other.resume, undefined);
  assert.doesNotMatch(other.text, /room-A|queue-A|local/);
  assert.match(other.text, /queueId=queue-B/);
  assert.match((await send(a, 'changed')).text, /sessionId=room-A/);
  assert.match((await send(a)).text, /sessionId=room-A R1\/V2/);
  for (const fault of ['layout', 'abort', 'revoke', 'error', 'cancelled']) {
    roster[1].workerDelivery.revision++;
    await send(a, fault);
    if (fault === 'revoke') authorized.add(a);
    const after = await send(a);
    assert.match(after.text, /sessionId=room-A/, fault);
    assert.equal(after.resume, undefined, fault);
  }
  const local = f.turn(true, rootsRevision).preparePi(f.session, 'back on desktop');
  assert.match(local, /sessionId=local/);
  assert.doesNotMatch(local, /room-|queue-A|queue-B|foreign/);
  bindDelegateProblems();
}
for (const reason of ['missing-input', 'missing-terminal', 'cancel', 'no-checkpoint', 'wrong-input', 'wrong-id',
  'mismatched-resume', 'wrong-assistant', 'compaction', 'no-fault']) {
  const f = fixture();
  const turn = f.turn();
  const text = turn.prepareNative('原文', 'key', 'input');
  assert.match(text, /sessionId=X/);
  if (reason !== 'missing-input') turn.observeNative({ type: 'engine-input',
    identity: { userMessageId: 'input', assistantMessageId: reason === 'wrong-id' ? 'wrong' : 'turn-1' },
    text: reason === 'wrong-input' ? '原文\n\ninitial context' : text + '\n\ninitial context' });
  if (reason === 'compaction') turn.observeNative({ type: 'compaction' });
  if (reason !== 'missing-terminal') turn.observeNative({ type: 'turn-complete', cancelled: reason === 'cancel' });
  const saved = { key: 'key', token: 'token', assistantId: reason === 'wrong-assistant' ? 'bad' : 'turn-1' };
  if (reason !== 'no-checkpoint') f.checkpoint(saved);
  turn.finish(true);
  const resume = reason === 'mismatched-resume' ? { ...saved, token: 'other' } : saved;
  assert.equal(f.turn().prepareNative('next', 'key', 'input-2', resume).includes('sessionId=X'), reason !== 'no-fault', reason);
}
{
  const samples = [];
  channel('muster:scheduler-delivery').subscribe(sample => { if (sample.kind === 'delta') samples.push(sample); });
  const f = fixture();
  for (const input of ['first secret message', 'second secret message']) {
    const turn = f.turn();
    f.accept(turn, turn.preparePi(f.session, input));
  }
  assert.equal(samples[0].confirmed, 1);
  assert.ok(samples[0].chars > 0 && samples[0].chars <= 1600);
  assert.equal(samples[1].chars, 0);
  assert.equal(samples[1].shown, 0);
  assert.doesNotMatch(JSON.stringify(samples), /secret|sessionId|unsafe worker label|ref-X/);
  process.env.MUSTER_DELIVERY_PAUSE_DELTA = '1';
  const original = f.ctx.sessions.schedulerDeliveryPage;
  let reads = 0;
  f.ctx.sessions.schedulerDeliveryPage = () => { reads++; return original(); };
  const paused = f.turn();
  const body = paused.preparePi(f.session, 'while paused');
  assert.equal(body, 'while paused');
  f.accept(paused, body);
  assert.equal(reads, 0);
  delete process.env.MUSTER_DELIVERY_PAUSE_DELTA;
  assert.match(f.turn().preparePi(f.session, 'resumed'), /sessionId=X/, 'must rebuild the pre-pause baseline');
}
console.log('scheduler-delivery-delta: bounded and authorized snapshots, Pi and native receipts, invalidation and fairness passed');
