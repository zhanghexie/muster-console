import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler, createFixtureDirectory } from './helpers/shared-compile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dir = createFixtureDirectory(root, 'board-next-');
const compile = createSharedCompiler(root, dir);
const load = file => import(pathToFileURL(compile(file)).href);
const { nextBoardItem, currentBoardRequests, compareBoardItems, boardIcon, RECENT_RESULT_MS } = await load('shared/boardNext.ts');
const { schedulerBoardItem, visibleSchedulerActivity } = await load('shared/schedulerBoard.ts');
const { settledBoardReply } = await load('shared/boardReplyPreview.ts');
const { bindDelegateProblems, listBoardQueues } = await load('main/tasks/delegateProblems.ts');
const now = 2 * RECENT_RESULT_MS;
const session = { id: 's', type: 'terminal', lifecycle: 'idle', status: 'running', createdAt: now - 30 };
const delivery = { assignmentId: 'worker:s', origin: { requestId: 's', inputId: 'in' }, round: 2, revision: 5,
  requirementsRef: 'q', deliveryRef: 'current', review: 'pending', pendingSince: now - 10 };
const done = { value: 'done', source: 'model', ts: now - 22 };
const review = { ...done, value: 'needs_you' };
const worker = (patch, extra) => ({ meta: { workerCompletionNotice: 'enabled' }, phase: done,
  workerDelivery: { ...delivery, ...patch }, ...extra });
const check = (s, group, state) => {
  const summary = nextBoardItem({ ...session, ...s }, now);
  assert.deepEqual([summary.group, summary.state], [group, state], JSON.stringify(s));
  assert.equal(boardIcon(summary) === 'done', state === 'accepted' || state === 'merged', state);
  return summary;
};
const response = { id: 'a', role: 'assistant', parts: [{ kind: 'text', text: 'answer' }], finishedAt: now };
const receipt = settledBoardReply([response, { host: true, role: 'assistant' }]);
assert.deepEqual(receipt, { id: 'a', finishedAt: now });
for (const latest of [{ role: 'user' }, { ...response, error: 'lost' }, { ...response, aborted: true },
  { ...response, finishedAt: undefined }, { ...response, parts: [{ kind: 'thinking', text: 'private' }] }])
  assert.equal(settledBoardReply([response, latest]), null);
check({}, 'other', 'idle');
check({ boardReply: receipt }, 'done', 'reply');
check({ boardReply: { ...receipt, finishedAt: now - RECENT_RESULT_MS - 1 } }, 'other', 'reply');
check({ phase: done }, 'done', 'reported');
check({ phase: done, acceptanceLog: [{ at: done.ts, decision: 'passed' }] }, 'done', 'reported');
check({ archived: true, acceptanceLog: [{ at: now, decision: 'processed' }] }, 'archived', 'stopped');
check({ archived: true, acceptanceLog: [{ at: now, decision: 'passed', actor: 'human', round: 1, deliveryRef: 'old' }] },
  'archived', 'archived');
check({ phase: { ...done, source: 'user' } }, 'done', 'marked');
check({ boardReply: receipt, lifecycle: 'quiet' }, 'working', 'quiet');
check({ lifecycle: 'exited' }, 'needsYou', 'recover');
check({ lifecycle: 'exited', archived: true }, 'archived', 'archived');
check({ activity: { kind: 'active', guiTurn: true, ts: 0 }, boardReply: receipt, phase: done }, 'working', 'working');
check({ lifecycle: 'starting', createdAt: 1, startedAt: 1, status: 'starting' }, 'attention', 'noSignal');

const expired = { id: '0', kind: 'approval', deadlineAt: now };
const ask = { id: '1', kind: 'question', deadlineAt: now + 5, desktopOnly: true, prompt: 'private' };
const approve = { id: '2', kind: 'approval', since: now - 300, deadlineAt: now + 20 };
const requested = worker({}, { boardRequests: [expired, approve, ask], phase: review, reviewDeferred: true,
  activity: { kind: 'blocked', guiTurn: true, event: 'gui-approval' } });
const question = check(requested, 'needsYou', 'question');
assert.deepEqual(currentBoardRequests(requested, now), [ask, approve]);
assert.equal(question.pending, 2);
assert.equal(question.desktopOnly, true);
assert.ok(!JSON.stringify(question).includes('private'));
const approval = check({ ...requested, boardRequests: [approve] }, 'needsYou', 'approval');
assert.ok(compareBoardItems(question, approval) < 0);
check({ ...requested, boardRequests: [expired] }, 'working', 'working');
check({ phase: review, reviewDeferred: true }, 'other', 'held');
check({ phase: review, boardGatePending: true }, 'working', 'checking');
check({ phase: review, dimensionGates: { at: now, results: [{ id: 'i18n', status: 'red' }] } }, 'working', 'blocked');
check({ phase: review }, 'needsYou', 'review');
const restart = { interruptedAt: now, phase: 'needs_you', lastActivityAt: now - 10, worktreeClean: true, uncommitted: [] };
check(worker({ turn: { status: 'completed', finishedAt: now - 11 } },
  { phase: review, interruptSnapshot: restart }), 'needsYou', 'review');
check({ phase: review, interruptSnapshot: { ...restart, reason: 'preemption' } }, 'needsYou', 'recover');
check({ phase: review, reviewDeferred: true, interruptSnapshot: restart }, 'other', 'held');
check({ boardReply: receipt, interruptSnapshot: { ...restart, interruptedAt: now - 10 } }, 'done', 'reply');
check({ phase: review, eventWriteFault: { updatedAt: now } }, 'needsYou', 'recover');
check(worker({}), 'working', 'waiting');
check(worker({ noticeStoredAt: now }), 'working', 'stored');
check(worker({ noticeIssue: 'mismatch' }), 'attention', 'interrupted');
check(worker({ noticeIssue: 'unconfirmed' }), 'attention', 'uncertain');
check(worker({ verification: { startedAt: now - 80 } }), 'working', 'waiting');
check(worker({}, { boardVerifyingSince: now - 45 }), 'working', 'verifying');
const checks = [{ id: 'x', required: true, status: 'fail' }, { id: 'y', required: true, status: 'unchecked' },
  { id: 'z', required: false, status: 'fail' }];
const blocked = check(worker({ checks, mail: { storedAt: now } }), 'working', 'blocked');
assert.equal(blocked.failed, 1);
assert.equal(blocked.missing, 1);
check(worker({ checks }, { phase: review }), 'needsYou', 'decide');
check(worker({ turn: { status: 'failed' } }), 'attention', 'failed');
check(worker({ turn: { status: 'cancelled' } }), 'other', 'cancelled');
check(worker({ review: 'stopped' }), 'other', 'stopped');
check(worker({ review: 'working', rework: true }, { phase: undefined }), 'working', 'returned');
check(worker({ review: 'working', rework: true, execution: { turnId: '1' } },
  { phase: undefined, activity: { kind: 'active', guiTurn: true, ts: 0 } }), 'working', 'repairing');

const record = { actor: 'scheduler', round: 2, requirementsRef: 'q', deliveryRef: 'reviewed', decision: 'verified', at: now - 5 };
const verified = { review: 'verified', lastDecision: { decision: 'verified', deliveryRef: 'reviewed' } };
const log = { acceptanceLog: [record] };
check(worker(verified, log), 'done', 'verified');
check(worker({ ...verified, goal: 'human' }, { ...log, phase: review }), 'needsYou', 'review');
check(worker({ ...verified, goal: 'integrate' }, log), 'working', 'integrate');
check(worker({ goal: 'integrate', request: { messageId: 'm', storedAt: now - 10 } }), 'working', 'stored');
check(worker(verified, { acceptanceLog: [{ ...record, deliveryRef: 'other' }] }), 'attention', 'uncertain');
const passed = { review: 'passed', lastDecision: { decision: 'passed', deliveryRef: 'reviewed' } };
const accepted = { ...record, actor: 'human', decision: 'passed' };
const archived = { archived: true, acceptanceLog: [accepted] };
check(worker(passed, archived), 'done', 'accepted');
check(worker(passed, { ...archived, acceptanceLog: [{ ...accepted, at: now - RECENT_RESULT_MS - 1 }] }), 'archived', 'accepted');
for (const change of [{ round: 1 }, { requirementsRef: 'previous' }, { deliveryRef: 'old' }, { decision: 'processed' }])
  check(worker(passed, { ...archived, acceptanceLog: [{ ...accepted, ...change }] }), 'attention', 'uncertain');
check(worker({ ...passed, checks }, archived), 'attention', 'uncertain');

const candidate = ['a', 'b'].map(repository => ({ repository, sourceCommit: repository, target: 'main', targetCommit: 'target' }));
const results = candidate.map(c => ({ repo: c.repository, status: 'merged', target: c.target, headCommit: c.sourceCommit }));
const op = { id: 'op', expected: 'reviewed', kind: 'integrate', candidate };
const merged = { ...passed, lastDecision: { ...passed.lastDecision, merged: true }, lastOperation: op, candidate };
const mergedLog = (rows, patch) => ({ acceptanceLog: [{ ...accepted, operationId: op.id, results: rows, ...patch }] });
check(worker(merged, mergedLog([...results].reverse())), 'done', 'merged');
check(worker(merged, mergedLog(results, { operationId: 'other' })), 'attention', 'partial');
for (const rows of [[results[0]], [results[0], results[0]], ...[{ status: 'not-started' }, { status: 'failed' },
  { headCommit: 'different' }, { target: 'another' }, { targetCommit: 'different' }].map(patch => [results[0], { ...results[1], ...patch }])]) {
  const partial = check(worker(merged, mergedLog(rows)), 'attention', 'partial');
  assert.equal(partial.merged, 1);
  assert.equal(partial.total, 2);
}
check(worker({ operation: { ...op, results, stage: 'unknown' } }), 'attention', 'partial');
check(worker({ operation: { ...op, stage: 'running' } }), 'working', 'merging');

const card = { questionId: 'q', approval: true, status: 'pending', deadlineAt: now + 60, localOnly: true };
const last = { role: 'assistant', createdAt: now - 10, content: '', userQuestion: card };
assert.equal(visibleSchedulerActivity(last), true);
assert.equal(visibleSchedulerActivity({ ...last, host: true }), false);
assert.equal(visibleSchedulerActivity({ ...last, userQuestion: undefined, parts: [{ kind: 'thinking', text: 'private' }] }), false);
const active = schedulerBoardItem({ last, now, busy: true });
assert.equal(active.state, 'approval');
assert.equal(active.desktopOnly, true);
assert.equal(active.deadlineAt, now + 60);
assert.equal(schedulerBoardItem({ last, now: now + 60, busy: true }).state, 'working');
assert.equal(schedulerBoardItem({ last, now, busy: false }).state, 'idle');
assert.equal(schedulerBoardItem({ last, now, busy: true, wait: null }).state, 'working');
assert.equal(schedulerBoardItem({ now, busy: false, wait: { ...card, since: now } }).state, 'approval');
assert.equal(schedulerBoardItem({ now, status: { phase: 'needs_you', ts: now } }).group, 'needsYou');
assert.equal(schedulerBoardItem({ last: { ...last, userQuestion: undefined, content: 'visible', finishedAt: now }, now }).state, 'reply');
assert.equal(schedulerBoardItem({ last: { ...last, aborted: true }, now }).state, 'cancelled');

const queued = { owner: 'scheduler', workspaceId: 'team', state: 'queued', enqueuedAt: now - 11, task: 'private' };
const pool = new Map([{}, { state: 'launching', enqueuedAt: now - 50 }, { state: 'failed' }, { state: 'blocked' },
  { workspaceId: 'closed' }, { reservedId: 'live' }, { sessionId: 'live' }, { owner: 'worker' }].map((p, i) => [String(i), { ...queued, ...p }]));
bindDelegateProblems(pool);
assert.deepEqual(listBoardQueues(new Set(['team']), new Set(['live'])), [{ workspaceId: 'team', queued: 1, starting: 1, since: now - 50 }]);
bindDelegateProblems(undefined);
console.log('board-next: request priority, waiting, delivery identity, rework, receipts, archive, queue and reply boundaries passed');
