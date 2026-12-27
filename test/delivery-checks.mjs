import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { create, begin, finish, review, service, ctx, scheduler, sessionsHost, messages, load, handoff, ledger, source, ws } = f;
const { saveRequirements, readRequirements, safeArtifactPath } = load('main/tasks/deliveryRequirements.ts');
const { checkDelivery } = load('main/tasks/deliveryChecks.ts');
const { observeHost } = load('main/sessions/observe.ts');
const { readMailbox } = load('main/messages/read.ts');
const { runAsAgentSession } = load('main/agent/agentScope.ts');
const file = path.join(source, '报告.md');
const r = create('checks');
messages.set('instruction', { id: 'instruction', role: 'user', content: '报告含 macOS 🐈、Windows 和 Linux。\n不要发布。' });
const input = {
  sources: ['current:1', 'current:2'], artifacts: [{ id: 'report', path: '报告.md' }],
  criteria: [
    { id: 'file', kind: 'exists', artifact: 'report', description: 'Report' },
    { id: 'linux', source: 'current:1', kind: 'contains', literal: 'Linux', artifact: 'report', description: 'Linux section' },
    { id: 'safe', source: 'current:2', kind: 'excludes', literal: 'published', artifact: 'report', description: 'No publication' },
    { id: 'optional', kind: 'candidate', required: false, description: 'Git candidate' },
    { id: 'mail', kind: 'contains', artifact: 'handoff', literal: 'Report', description: 'Full handoff' },
    { id: 'turn', kind: 'receipt', receipt: 'turn.completed', description: 'Successful execution' },
    { id: 'receipt', kind: 'receipt', receipt: 'handoff.stored', description: 'Trusted mail' },
    { id: 'suite', kind: 'receipt', receipt: 'test.passed', required: false, description: 'Trusted test receipt' },
    { id: 'quality', kind: 'review', description: 'Reviewer checked all three platforms' }
  ]
};
const q = await scheduler(() => saveRequirements(ctx, ws, r.id, input), 'instruction');
r.workerDelivery.requirementsRef = q.ref;
process.env.MUSTER_DELIVERY_PAUSE_REQUIREMENTS = '1';
await assert.rejects(scheduler(() => saveRequirements(ctx, ws, 'new-job', input), 'instruction'), /delivery_paused/);
assert.equal((await scheduler(() => saveRequirements(ctx, ws, r.id, input), 'instruction')).ref, q.ref);
const strict = f.store.saveSessionsStrict.bind(f.store);
const instruction = messages.get('instruction');
f.store.saveSessionsStrict = (snapshot, publish) => strict(() => {
  messages.set('instruction', { ...instruction, content: 'Changed just before GUI submission.' });
  return snapshot();
}, publish);
await assert.rejects(begin(r), /source_unavailable/);
assert.equal(r.workerDelivery.execution, undefined);
messages.set('instruction', instruction);
f.store.saveSessionsStrict = strict;
const brief = await begin(r);
assert.match(brief, /macOS 🐈/);
assert.match(brief, /不要发布/);
assert.ok(!JSON.stringify(r).includes('不要发布'), 'no source text in session registry');
fs.writeFileSync(file, 'Windows macOS Linux\n');
const mail = await handoff(r, { text: 'Report — test.passed (self-reported)' });
assert.equal(r.workerDelivery.checks, undefined, 'early mail cannot scan a running delivery');
await finish(r, 'needs_you');
const statuses = Object.fromEntries(r.workerDelivery.checks.map(c => [c.id, c.status]));
assert.deepEqual(statuses, { file: 'pass', linux: 'pass', safe: 'pass', optional: 'unchecked', mail: 'pass',
  turn: 'pass', receipt: 'pass', suite: 'unchecked', quality: 'unchecked' });
const detail = await scheduler(() => observeHost(ctx, { sessionId: r.id }));
assert.equal(detail.delivery.requirementsMode, 'structured');
assert.equal(detail.deliveryPreview.round, 1);
assert.deepEqual(Object.keys(detail.delivery.origin).sort(), ['inputId', 'remote']);
assert.equal(detail.requirements.sources[1].text, '不要发布。');
assert.equal(ledger().find(m => m.id === mail.messageId).read, false);
const reason = { id: 'quality', evidence: mail.messageId, reason: 'Compared the three sections with the review.' };
await assert.rejects(review(r, 'verified'), /quality/);
await assert.rejects(review(r, 'verified', { judgments: [{ ...reason, id: 'linux' }] }), /invalid judgment/);
await assert.rejects(review(r, 'verified', { judgments: [{ ...reason, evidence: 'someone-else' }] }), /invalid judgment/);
await assert.rejects(review(r, 'verified', { judgments: [reason, reason] }), /invalid judgment/);
await review(r, 'verified', { judgments: [reason] });
assert.equal(r.workerDelivery.review, 'verified');
assert.equal(r.acceptanceLog[0].judgments[0].evidence, mail.messageId);
const directory = await scheduler(() => observeHost(ctx, { mode: 'directory', limit: 1 }));
assert.equal(directory.sessions.find(s => s.sessionId === r.id).deliverySummary.blocked, false,
  'a validated manual judgment resolves an unchecked human criterion in the directory');
fs.writeFileSync(file, 'published\n');
await assert.rejects(review(r, 'passed'), /stale_delivery/);
assert.equal(r.workerDelivery.review, 'pending');
assert.equal(r.workerDelivery.judgments, undefined);
await assert.rejects(review(r, 'passed', { judgments: [reason] }), /literal-missing/);
fs.writeFileSync(file, 'Windows macOS Linux (local only)\n');
const stale = r.workerDelivery.deliveryRef;
const refreshed = await scheduler(() => observeHost(ctx, { sessionId: r.id }));
assert.equal(refreshed.deliveryPreview.deliveryRef, r.workerDelivery.deliveryRef);
assert.equal(refreshed.delivery.deliveryRef, refreshed.deliveryPreview.deliveryRef);
assert.notEqual(stale, refreshed.deliveryPreview.deliveryRef);
assert.equal(refreshed.deliveryPreview.checks.find(c => c.id === 'safe').status, 'pass');
await assert.rejects(review(r, 'passed', { deliveryRef: stale }), /stale_delivery/);
await assert.rejects(review(r, 'passed'), /quality/);
const amend = { to: r.id, text: 'Cover both Linux display systems.', deliveryRef: r.workerDelivery.deliveryRef,
  amendment: { requirementsRef: q.ref, requirements: { sources: ['prior:2', 'current'], artifacts: input.artifacts,
    criteria: [{ id: 'wayland', kind: 'contains', artifact: 'report', literal: 'Wayland',
      description: 'Include Wayland', source: 'current' }] } } };
messages.set('correction', { id: 'correction', role: 'user', content: 'Linux 要区分 X11 和 Wayland。' });
await assert.rejects(scheduler(() => sessionsHost['sessions.message'](ctx, amend)), /explicit current user source/);
const amended = await scheduler(() => sessionsHost['sessions.message'](ctx, amend), 'correction');
delete process.env.MUSTER_DELIVERY_PAUSE_REQUIREMENTS;
assert.equal(amended.round, 1);
assert.notEqual(amended.requirementsRef, q.ref);
assert.equal(r.workerDelivery.review, 'working');
assert.equal(r.workerDelivery.execution, undefined);
assert.equal(r.workerDelivery.checks, undefined);
assert.deepEqual(readRequirements(ctx, ws, r.workerDelivery).excerpts, ['不要发布。', 'Linux 要区分 X11 和 Wayland。']);
assert.equal(r.acceptanceLog.at(-1).decision, 'amended');
await assert.rejects(review(r, 'verified', { deliveryRef: amend.deliveryRef }), /stale_delivery/);
await service.rounds.bindWake(r.id, 'amend-wake', [amended.messageId]);
assert.match(await begin(r), /Wayland/);
fs.writeFileSync(file, 'Windows macOS Linux X11');
await finish(r, 'needs_you');
assert.equal(r.workerDelivery.checks[0].status, 'fail');
await assert.rejects(review(r, 'passed', { skipDimensionGate: true, note: 'Override only the original dimension gate.' }), /literal-missing/);
const redo = await review(r, 'rejected', { note: 'Missing the second Linux display system.' });
assert.equal(redo.round, 2);
assert.equal(redo.requirementsRef, amended.requirementsRef);
assert.equal(r.workerDelivery.checks, undefined);
const inbox = args => runAsAgentSession(r.id, () => readMailbox(ctx, args, { id: r.id, hostView: false, workspaceId: ws }));
const expected = { status: 'superseded', round: 1, requirementsRef: amended.requirementsRef };
const listed = await inbox({ includeBody: false });
assert.deepEqual(listed.messages.find(m => m.id === amended.messageId).deliveryBinding, expected);
assert.deepEqual((await inbox({ messageId: amended.messageId })).deliveryBinding, expected);
const incoming = await inbox({ unreadOnly: false, includeBody: true });
assert.deepEqual(incoming.messages.find(m => m.id === amended.messageId).deliveryBinding, expected);
assert.deepEqual(incoming.messages.find(m => m.id === redo.messageId).deliveryBinding,
  { status: 'current', round: 2, requirementsRef: amended.requirementsRef });
const previous = await scheduler(() => readMailbox(ctx, { messageId: mail.messageId },
  { id: 'host', hostView: true, workspaceId: ws }));
assert.deepEqual(previous.deliveryBinding, { status: 'superseded', round: 1, requirementsRef: q.ref });
await service.rounds.bindWake(r.id, 'redo-wake', [redo.messageId]);
const second = await begin(r);
assert.match(second, /不要发布/);
assert.match(second, /Wayland/);
assert.doesNotMatch(second, /macOS 🐈/);
fs.writeFileSync(file, 'Windows macOS Linux X11 Wayland');
await finish(r, 'needs_you');
assert.equal(r.workerDelivery.checks.length, 1);
assert.equal(r.workerDelivery.checks[0].status, 'pass');
// Reproduce a file changing after the async re-read but before the queued registry commit.
f.store.saveSessionsStrict = (snapshot, publish) => strict(() => {
  fs.writeFileSync(file, 'Windows macOS Linux X11');
  return snapshot();
}, publish);
await assert.rejects(review(r, 'passed'), /stale_delivery/);
f.store.saveSessionsStrict = strict;
assert.equal(r.archived, undefined);
assert.equal(r.acceptanceLog.at(-1).decision, 'rejected');
fs.writeFileSync(file, 'Windows macOS Linux X11 Wayland');
await review(r, 'passed');
assert.equal(r.workerDelivery.review, 'passed');
assert.equal(r.acceptanceLog.at(-1).requirementsRef, amended.requirementsRef);
assert.equal(r.acceptanceLog.at(-1).round, 2);

const probe = create('paths');
const sub = input.criteria.filter(c => c.id === 'safe');
const check = async () => (await checkDelivery(ctx, probe, probe.workerDelivery, { ...q, criteria: sub }))[0];
const deadline = new AbortController();
deadline.abort();
assert.equal((await checkDelivery(ctx, probe, probe.workerDelivery, q, undefined, { deadline: deadline.signal }))[0].reason, 'check-timeout');
for (const invalid of ['../escape', 'C:/secret.txt', 'file:stream', '\\\\host\\share', 'a/../b', '/absolute', 'secrets',
    'docs/journal/entry.md', 'sub/Docs/MEMORY/q.md', 'MEMORY.md',
    'aux.txt', 'NUL', 'COM3.md', 'LPT².txt', 'a//b', 'a/.git/config', 'private/runtime.json', '.muster/local/q', 'name. ', 'a\\b', 'USER.md']) {
  assert.equal(safeArtifactPath(invalid), false, invalid);
}
fs.writeFileSync(file, Buffer.from([0xfe, 0xff, 0]));
assert.equal((await check()).status, 'unchecked', 'unsupported encoding cannot prove absence');
fs.writeFileSync(file, 'x'.repeat(262145) + 'published');
assert.equal((await check()).reason, 'size-limit');
fs.rmSync(file);
assert.equal((await check()).status, 'fail');
const other = path.join(f.root, 'outside.txt');
fs.writeFileSync(other, 'secret');
fs.linkSync(other, file);
assert.equal((await check()).status, 'unchecked');
fs.unlinkSync(file);
if (process.platform !== 'win32') {
  fs.symlinkSync(other, file);
  assert.equal((await check()).status, 'unchecked');
  fs.unlinkSync(file);
}
fs.writeFileSync(file, 'valid');
probe.cwd = path.join(source, 'docs', 'journal');
fs.mkdirSync(probe.cwd, { recursive: true });
assert.equal((await check()).reason, 'unsafe-path', 'a nested working directory cannot bypass a private directory rule');
probe.cwd = source;
probe.sourceRoot.physicalPath = f.root;
assert.equal((await check()).status, 'unchecked');

// Q2 may be checked against the same file, with no second model run and no invented Q2 execution receipt.
const local = create('reuse');
const original = await scheduler(() => saveRequirements(ctx, ws, local.id, { sources: ['current:1'],
  artifacts: input.artifacts, criteria: [input.criteria[0]] }), 'instruction');
local.workerDelivery.requirementsRef = original.ref;
fs.writeFileSync(file, 'Windows macOS Linux X11 Wayland');
await begin(local);
await finish(local, 'needs_you');
const old = local.workerDelivery;
const id = old.checks[0].fingerprint;
const reuse = recheckEvidenceId => scheduler(() => sessionsHost['sessions.message'](ctx, {
  to: local.id, text: 'This section already distinguishes both environments. Verify the same file.',
  deliveryRef: old.deliveryRef, amendment: { ...amend.amendment, requirementsRef: original.ref,
    requirements: { ...amend.amendment.requirements, sources: ['current'] }, recheckEvidenceId }
}), 'correction');
await assert.rejects(reuse(old.turn.messageId), /evidence_missing/);
fs.writeFileSync(file, 'A different file containing Wayland');
await assert.rejects(reuse(id), /stale_delivery/);
assert.equal(local.workerDelivery.requirementsRef, original.ref);
assert.equal(ledger().some(letter => letter.to === local.id), false);
fs.writeFileSync(file, 'Windows macOS Linux X11 Wayland');
const reapplied = await reuse(id);
assert.equal(reapplied.round, 1);
assert.equal(local.workerDelivery.rechecked.evidenceId, id);
assert.equal(local.workerDelivery.checks[0].status, 'pass');
assert.equal(local.workerDelivery.turn, undefined);
assert.equal(ledger().find(letter => letter.id === reapplied.messageId).meta.digest, true);
assert.equal(local.phase.value, 'needs_you');
await review(local, 'verified');
fs.writeFileSync(file, 'Edited after recheck. Still mentions Wayland.');
await assert.rejects(review(local, 'passed'), /stale_delivery/);
await assert.rejects(review(local, 'passed'), /artifact-changed/);
assert.equal(local.archived, undefined);
console.log('delivery-checks: files, receipts, manual review, version drift, same-round correction and path containment passed');
