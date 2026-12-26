/** Real Git refs, commits and ownership. Merge into temporary local repositories only. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

await using f = deliveryFixture();
const { source: main, load, root, ctx, create, begin, finish, scheduler, sessions, sessionsHost, service, ws, review } = f;
const { nextBoardItem } = load('shared/boardNext.ts');
const { GitService } = load('main/git/service.ts');
const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
const { gitCommandEnvironment } = load('main/git/gitEnvironment.ts');
const { WorktreeIntegrationError } = load('main/git/worktreeIntegrate.ts');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitCommandEnvironment(), windowsHide: true,
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const head = cwd => git(cwd, 'rev-parse', 'HEAD');
const change = (cwd, file, text) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', '--', file);
  git(cwd, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture change');
  return head(cwd);
};
git(main, 'init', '-q', '-b', 'main');
git(main, 'config', 'user.name', 'Fixture');
git(main, 'config', 'user.email', 'fixture@example.invalid');
git(main, 'config', 'core.hooksPath', path.join(root, 'no-hooks'));
const base = change(main, 'input.txt', 'first');
const hostGit = new GitService(ctx.config);
sessions.git = hostGit;
const task = async (id) => {
  const r = create(id);
  const tree = path.join(root, id);
  const branch = 'ao/' + id;
  git(main, 'worktree', 'add', '-qb', branch, tree);
  change(tree, id + '.txt', 'checked source');
  Object.assign(r, { worktreePath: tree, worktreeBranch: branch, worktreeBaseBranch: 'main',
    worktreeSource: { mainRepo: main, commonDir: path.join(main, '.git') } });
  const q = await scheduler(() => saveRequirements(ctx, ws, r.id, {
    artifacts: [{ id: 'report', path: id + '.txt' }], criteria: [
      { id: 'text', kind: 'contains', description: 'Read committed output', artifact: 'report', literal: 'checked source' },
      { id: 'commit', kind: 'candidate', description: 'Ready worktree' }
    ]
  }));
  r.workerDelivery.requirementsRef = q.ref;
  await begin(r);
  await finish(r);
  assert.deepEqual(r.workerDelivery.checks.map(c => c.status), ['pass', 'pass'], JSON.stringify(r.workerDelivery.checks));
  return r;
};
const preview = (row, target) => scheduler(() => service.decisions.preview(row.id, row.workerDelivery.deliveryRef, 'scheduler', true, target));
const integrate = (row, checked, other = {}) => scheduler(() => sessionsHost['sessions.integrate'](ctx,
  { sessionId: row.id, deliveryRef: checked.deliveryRef, previewRef: checked.previewRef,
    skipNpmInstall: true, skipTypecheck: true, note: 'Technical and visible behavior reviewed.', ...other }));
const row = await task('one');
const first = await preview(row);
assert.equal(first.candidate[0].sourceCommit, head(row.worktreePath));
assert.equal(first.candidate[0].targetCommit, base);
await assert.rejects(sessions.integrateWorktree(row.id), /delivery_ref_required/);
await assert.rejects(integrate(row, { ...first, previewRef: undefined }), /stale_delivery/);
await review(row, 'verified');
await assert.rejects(integrate(row, first), /stale_delivery/);
const beforeTarget = await preview(row);
const newTarget = change(main, 'target.txt', 'different root commit');
await assert.rejects(integrate(row, beforeTarget), /stale_delivery/);
assert.equal(row.workerDelivery.review, 'verified', 'target-only drift invalidates preview, not source checks');
assert.equal(head(main), newTarget);
const beforeSource = await preview(row);
change(row.worktreePath, 'other.txt', 'change after review');
await assert.rejects(integrate(row, beforeSource), /stale_delivery/);
assert.equal(head(main), newTarget);
assert.equal(row.workerDelivery.review, 'pending');
const beforeDirty = await preview(row);
fs.writeFileSync(path.join(row.worktreePath, 'one.txt'), 'uncommitted');
await assert.rejects(integrate(row, beforeDirty), /stale_delivery|evidence_missing/);
assert.equal(head(main), newTarget);
git(row.worktreePath, 'restore', '--', 'one.txt');
const current = await preview(row);
assert.equal(current.candidate[0].sourceCommit, head(row.worktreePath), 'explicit preview rechecks the newly clean source');
const candidateHead = head(row.worktreePath);
const result = await integrate(row, current);
assert.equal(result.merged, true);
const replay = await integrate(row, current);
assert.equal(replay.replayed, true);
assert.equal(replay.results[0].status, 'merged');
assert.equal(row.workerDelivery.review, 'passed');
assert.equal(row.acceptanceLog.filter(r => r.decision === 'passed').length, 1);
assert.equal(row.acceptanceLog.at(-1).candidate[0].sourceCommit, candidateHead);
assert.equal(row.acceptanceLog.at(-1).results[0].status, 'merged');
assert.equal(nextBoardItem(row).state, 'merged', 'a real, committed integration receipt is green');
git(main, 'merge-base', '--is-ancestor', candidateHead, head(main));
const failed = await task('registry-failure');
const old = await preview(failed);
const commit = sessions.commitDelivery.bind(sessions);
sessions.commitDelivery = async (r, d, next, opts) => {
  if (r.id === failed.id && next.review === 'passed') throw new Error('Simulated disk failure after merge');
  return commit(r, d, next, opts);
};
await assert.rejects(integrate(failed, old), /outcome_unknown/);
sessions.commitDelivery = commit;
assert.equal(failed.workerDelivery.operation.stage, 'unknown');
assert.equal(nextBoardItem(failed).state, 'partial', 'a merged ref without a committed receipt still needs reconciliation');
assert.equal(failed.workerDelivery.operation.results[0].status, 'merged');
assert.equal(failed.acceptanceLog, undefined);
assert.ok(!failed.archived);
const actual = head(main);
git(main, 'merge-base', '--is-ancestor', head(failed.worktreePath), actual);
await service.recoverRounds();
assert.deepEqual(failed.workerDelivery.operation.reconciliation, [
  { repository: old.candidate[0].repository, currentTarget: actual, unchangedSource: true, containsSource: true }
]);
assert.equal(failed.workerDelivery.operation.stage, 'unknown', 'ancestry is not proof of this operation');
assert.equal(await hostGit.containsDeliveryCommit(main, base, actual), false);
await assert.rejects(integrate(failed, old), /outcome_unknown/);
assert.equal(head(main), actual, 'no replay after ambiguous completion');
const partial = await task('partial');
const approved = await preview(partial);
const outcomes = [{ repo: 'a', status: 'merged' }, { repo: 'b', status: 'failed' }, { repo: 'c', status: 'not-started' }];
sessions.integrateWorktree = async () => { throw new WorktreeIntegrationError('Partial group', true, outcomes); };
await assert.rejects(integrate(partial, approved), /outcome_unknown/);
assert.deepEqual(partial.workerDelivery.operation.results, outcomes);
assert.ok(!partial.archived);
assert.equal(partial.acceptanceLog, undefined);
console.log('delivery-git-integration: real source/target drift, dirty tree, committed files, success, unknown outcome and partial groups passed');
