/** Real Git task cleanup and create, with mutation probes applied only to fixture bundles. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = path.join(project, '.tmp');
fs.mkdirSync(temp, { recursive: true });
const fixture = fs.mkdtempSync(path.join(temp, 'worktree-artifact-recovery-'));
const compile = createSharedCompiler(project, path.join(fixture, 'compiled'));
const requested = process.argv.find(arg => arg.startsWith('--case='))?.slice(7);
const mutation = process.argv.find(arg => arg.startsWith('--restore='))?.slice(10);
const replacements = {
  retention: ['main/git/worktreeTaskCleanup.ts', 'const integratedTask = hasCompleteWorktreeIntegration(groups);', 'const integratedTask = false;'],
  ignored: ['main/git/worktreeArtifacts.ts', 'if (unknown)', 'if (false && unknown)'],
  tracked: ['main/git/worktreeTaskCleanup.ts', "(await git(item.tree, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'])).length", 'false'],
  unmerged: ['main/git/worktreeTaskCleanup.ts', /if \(mode === 'archive'\)\s+throw new Error\('task branch has unmerged commits'\);/, 'item.merged = true;'],
  'default-floor': ['shared/worktreeStoragePolicy.ts', 'DEFAULT_WORKTREE_MIN_FREE_GIB = 2;', 'DEFAULT_WORKTREE_MIN_FREE_GIB = 10;'],
  disk: ['main/git/worktreeDiskSpace.ts', 'if (volume.available >= BigInt(minimum) * BigInt(BYTES_PER_GIB))', 'if (true)'],
  'root-link': ['main/git/worktreeArtifacts.ts', 'const stat = await fs.lstat(file);', 'const stat = await fs.stat(file);'],
  links: ['main/git/worktreeArtifacts.ts', 'await fs.unlink(entry.file);', 'if (!entry.stat.isSymbolicLink()) await fs.unlink(entry.file);']
};
if (mutation) {
  assert.ok(Object.hasOwn(replacements, mutation), 'unknown mutation');
  const [source, before, after] = replacements[mutation];
  const file = compile(source), original = fs.readFileSync(file, 'utf8');
  const changed = original.replace(before, after);
  assert.notEqual(changed, original, `mutation ${mutation} must change executable code`);
  fs.writeFileSync(file, changed);
}
const load = file => import(pathToFileURL(compile(file)).href);
const { GitService } = await load('main/git/service.ts');
const { createTaskWorktreeGroups } = await load('main/git/worktreeTaskCreate.ts');
const { resolveSessionTarget } = await load('main/sessions/targets.ts');
const { cleanupTaskWorktrees } = await load('main/git/worktreeTaskCleanup.ts');
const { integrateTaskWorktrees } = await load('main/git/worktreeTaskIntegrate.ts');
const { planWorktreeArtifacts, removeWorktreeArtifact } = await load('main/git/worktreeArtifacts.ts');
const { normalizeSessionWorktrees } = await load('shared/sessionWorktrees.ts');
const { BYTES_PER_GIB, DEFAULT_WORKTREE_MIN_FREE_GIB } = await load('shared/worktreeStoragePolicy.ts');
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setup(name, ignore = '/node_modules\n/out/\n/.tmp/\n/private-cache/\n') {
  const main = path.join(fixture, name, 'source'), storage = path.join(fixture, name, 'storage');
  fs.mkdirSync(main, { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.name', 'Fixture');
  git(main, 'config', 'user.email', 'fixture@example.invalid');
  git(main, 'config', 'core.hooksPath', path.join(fixture, 'no-hooks'));
  fs.writeFileSync(path.join(main, 'source.txt'), 'base');
  fs.writeFileSync(path.join(main, '.gitignore'), ignore);
  git(main, 'add', '.');
  git(main, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  const cfg = { workspace: main, activeWorkspaceId: name, worktreeStorageRoot: storage, worktreeMinFreeGiB: 1,
    workspaces: [{ id: name, path: main, roots: [{ id: 'source', path: main }], defaultRootId: 'source' }] };
  const config = { get: () => cfg }, service = new GitService(config);
  const create = async sessionId => createTaskWorktreeGroups({ config, git: service }, {
    target: await resolveSessionTarget(cfg, { workspaceId: name, rootId: 'source' }), sessionId, preserveCwd: true,
    selections: [{ rootId: 'source', relativePath: '', repoSet: [] }], provisionCommands: []
  });
  return { main, storage, cfg, config, service, create };
}

async function fixtureTask(name, options = {}) {
  const task = setup(name, options.ignore);
  const created = await task.create(`${name}-worker`);
  assert.equal(created.ok, true, created.message);
  const owner = { id: `${name}-worker`, name, workspaceId: name, type: 'terminal', cwd: created.cwd, worktreeGroups: created.state };
  normalizeSessionWorktrees(owner);
  const notices = [], flushed = [];
  const ctx = { config: task.config, git: task.service, notify: { push: item => notices.push(item) }, workspaceIdFor: () => name,
    resolveWorkspaceId: () => name, findSession: () => owner, sessions: () => [owner], persist() {}, broadcast() {},
    flushCleanup: async validate => { validate(); flushed.push(structuredClone(owner)); } };
  const { worktreePath: tree, worktreeBranch: branch } = owner;
  const baseline = git(task.main, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(tree, 'source.txt'), 'task commit');
  git(tree, 'add', 'source.txt');
  git(tree, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'task');
  if (options.recordIntegration === false) git(task.main, 'merge', '--ff-only', branch);
  else {
    const result = await integrateTaskWorktrees(ctx, owner, { skipNpmInstall: true, skipTypecheck: true });
    assert.equal(result.ok, true, result.message);
  }
  owner.archived = true;
  const add = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    fs.writeFileSync(path.join(tree, file), content);
  };
  return { ...task, owner, tree, branch, baseline, notices, flushed, add,
    archive: () => cleanupTaskWorktrees(ctx, owner, 'archive') };
}

async function atAvailableGiB(available, run) {
  const statfs = fs.promises.statfs;
  fs.promises.statfs = async (_folder, options) => {
    assert.equal(options?.bigint, true);
    return { bsize: 1n, bavail: BigInt(Math.round(available * BYTES_PER_GIB)) };
  };
  try { return await run(); }
  finally { fs.promises.statfs = statfs; }
}

const cases = {
  async reclaimed() {
    const task = await fixtureTask('reclaimed');
    task.add('node_modules/pkg/cache', 'reproducible dependency');
    task.add('out/electron.js', 'generated bundle');
    assert.equal(git(task.tree, 'status', '--porcelain'), '');
    const outcome = await task.archive();
    assert.equal(outcome.ok, true, outcome.message);
    assert.equal(fs.existsSync(task.tree), false);
    assert.throws(() => git(task.main, 'show-ref', '--verify', 'refs/heads/' + task.branch));
    const reports = task.flushed.map(row => row.worktreeGroups?.groups[0].cleanup?.[0]).filter(Boolean);
    assert.deepEqual(reports[0].artifacts.map(item => [item.path, item.bytes, item.removed]),
      [['node_modules', 23, false], ['out', 16, false]], 'manifest records paths and observed sizes before removal');
    assert.equal(reports.at(-1).artifacts.every(item => item.removed), true);
    assert.equal(reports.at(-1).treeRemoved && reports.at(-1).branchRemoved, true);
    assert.ok(task.notices.some(notice => notice.text.includes('node_modules') && notice.text.includes('23 B')));
  },
  async ignored() {
    const task = await fixtureTask('ignored');
    task.add('node_modules/pkg/cache', 'dependency');
    task.add('private-cache/我的数据.txt', 'must keep');
    const outcome = await task.archive();
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /private-cache/);
    assert.equal(fs.readFileSync(path.join(task.tree, 'private-cache/我的数据.txt'), 'utf8'), 'must keep');
    assert.equal(fs.existsSync(path.join(task.tree, 'node_modules/pkg/cache')), true);
    assert.ok(task.notices.some(notice => notice.text.includes('private-cache')));
  },
  async tracked() {
    const task = await fixtureTask('tracked');
    task.add('node_modules/pkg/cache', 'dependency');
    task.add('source.txt', 'uncommitted work');
    const outcome = await task.archive();
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /未提交/);
    assert.equal(fs.readFileSync(path.join(task.tree, 'source.txt'), 'utf8'), 'uncommitted work');
    assert.equal(fs.existsSync(path.join(task.tree, 'node_modules/pkg/cache')), true);
  },
  async unmerged() {
    const task = await fixtureTask('unmerged');
    task.add('node_modules/pkg/cache', 'dependency');
    git(task.main, 'reset', '--hard', task.baseline);
    const outcome = await task.archive();
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /未合入/);
    assert.equal(fs.existsSync(path.join(task.tree, 'node_modules/pkg/cache')), true);
    assert.equal(git(task.tree, 'show', 'HEAD:source.txt'), 'task commit');
  },
  async evidence() {
    const task = await fixtureTask('no-receipt', { recordIntegration: false });
    task.add('node_modules/pkg/cache', 'dependency');
    assert.equal((await task.archive()).ok, false, 'merge ancestry alone is insufficient');
    assert.equal(fs.existsSync(path.join(task.tree, 'node_modules/pkg/cache')), true);
    const disabled = await fixtureTask('disabled');
    disabled.cfg.worktreeReclaimArtifacts = false;
    disabled.add('node_modules/pkg/cache', 'dependency');
    assert.equal((await disabled.archive()).ok, false);
    assert.equal(fs.existsSync(path.join(disabled.tree, 'node_modules/pkg/cache')), true);
    disabled.cfg.worktreeReclaimArtifacts = true;
    assert.equal((await disabled.archive()).ok, true);
  },
  async links() {
    const task = await fixtureTask('links');
    const target = path.join(fixture, 'external-dependencies');
    fs.mkdirSync(target);
    const sentinel = path.join(target, 'keep');
    fs.writeFileSync(sentinel, 'shared dependency outside the task');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(target, path.join(task.tree, 'node_modules'), type);
    fs.mkdirSync(path.join(task.tree, '.tmp'));
    fs.symlinkSync(target, path.join(task.tree, '.tmp', 'nested link'), type);
    assert.equal(git(task.tree, 'status', '--porcelain'), '');
    const outcome = await task.archive();
    assert.equal(outcome.ok, true, outcome.message);
    assert.equal(fs.existsSync(task.tree), false, 'both links must be unlinked before Git removes the checkout');
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'shared dependency outside the task');
    assert.deepEqual(task.flushed[0].worktreeGroups.groups[0].cleanup[0].artifacts.map(item => [item.bytes, item.links]),
      [[0, 1], [0, 1]], 'target bytes are never measured through a link');
  },
  async 'root-link'() {
    const tree = path.join(fixture, 'linked-artifact-tree');
    const target = path.join(fixture, 'shared-asset-target');
    fs.mkdirSync(tree);
    fs.mkdirSync(target);
    const marker = path.join(target, 'shared.txt'), link = path.join(tree, 'node_modules');
    fs.writeFileSync(marker, 'Shared artifact contents');
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    const [plan] = await planWorktreeArtifacts(tree, ['node_modules']);
    assert.deepEqual({ path: plan.path, bytes: plan.bytes, links: plan.links }, { path: 'node_modules', bytes: 0, links: 1 });
    await removeWorktreeArtifact(plan);
    assert.throws(() => fs.lstatSync(link), { code: 'ENOENT' });
    assert.equal(fs.readFileSync(marker, 'utf8'), 'Shared artifact contents');
  },
  async boundaries() {
    const tracked = await fixtureTask('tracked-under-root');
    tracked.add('node_modules/licence', 'committed source');
    git(tracked.tree, 'add', '-f', 'node_modules/licence');
    git(tracked.tree, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'tracked dependency source');
    // A fresh host receipt still cannot authorize removing a directory containing tracked files.
    git(tracked.main, 'merge', '--ff-only', tracked.branch);
    tracked.owner.worktreeGroups.groups[0].integration[0].headCommit = git(tracked.tree, 'rev-parse', 'HEAD');
    tracked.add('node_modules/cache', 'ignored neighbor');
    assert.equal((await tracked.archive()).ok, false);
    assert.equal(fs.readFileSync(path.join(tracked.tree, 'node_modules/licence'), 'utf8'), 'committed source');
    const nested = await fixtureTask('nested-repository');
    fs.mkdirSync(path.join(nested.tree, '.tmp/scratch'), { recursive: true });
    git(path.join(nested.tree, '.tmp/scratch'), 'init', '-q');
    const outcome = await nested.archive();
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /another Git repository|\.tmp\/scratch/);
    assert.equal(fs.existsSync(path.join(nested.tree, '.tmp/scratch/.git')), true);
  },
  async 'default-allows-7.2gib'() {
    const task = setup('default-allows');
    delete task.cfg.worktreeMinFreeGiB;
    const result = await atAvailableGiB(7.2, () => task.create('allowed-worker'));
    assert.equal(result.ok, true, `the default must allow a worktree at 7.2 GiB: ${result.message ?? ''}`);
    assert.equal(DEFAULT_WORKTREE_MIN_FREE_GIB, 2);
    assert.equal(git(result.state.groups[0].path, 'rev-parse', '--is-inside-work-tree'), 'true');
  },
  async 'default-denies-below-2gib'() {
    const task = setup('default-denies');
    delete task.cfg.worktreeMinFreeGiB;
    const candidate = path.join(fixture, 'merged-archived-tree');
    const archived = { sessionId: 'archived-merge', name: 'Archived merge', paths: [candidate] };
    task.service.setWorktreeReclaimCandidateReader(async () => [archived]);
    const result = await atAvailableGiB(1.75, () => task.create('denied-worker'));
    assert.equal(result.ok, false, 'the default must reject before git worktree add below 2 GiB');
    assert.match(result.message, /可用 1\.75 GiB，至少需要 2 GiB/);
    assert.ok(result.message.includes(candidate), 'the refusal names the reclaimable tree');
    assert.deepEqual(result.diskSpace?.candidates, [archived], 'the unmodified candidate survives task group rollback');
    assert.match(result.diskSpace.error, /可用 1\.75 GiB，至少需要 2 GiB/);
    assert.ok(!result.diskSpace.error.includes(candidate), 'candidate paths are separate from the visible summary');
    assert.equal(fs.existsSync(task.storage), false);
    assert.equal(git(task.main, 'branch', '--list', 'ao/*'), '');
  },
  async disk() {
    const task = setup('disk');
    const { bavail, bsize } = fs.statfsSync(task.main, { bigint: true });
    task.cfg.worktreeMinFreeGiB = Number((bavail * bsize) / BigInt(BYTES_PER_GIB)) + 2;
    const candidate = path.join(fixture, 'archived merged fixture');
    let checked = false;
    task.service.setWorktreeReclaimCandidateReader(async device => {
      assert.equal(device, fs.statSync(task.main).dev, 'probe uses the actual destination volume');
      checked = true;
      return [{ sessionId: 'archived-merge', name: 'Archived merge', paths: [candidate] }];
    });
    const result = await task.create('disk-worker');
    assert.equal(result.ok, false, 'reject before git worktree add');
    assert.ok(checked);
    assert.match(result.message, /空间不足.*GiB/);
    assert.match(result.message, /本机存储/);
    assert.ok(result.message.includes(candidate));
    assert.equal(fs.existsSync(task.storage), false, 'refusal never creates the worktree storage directory');
    assert.equal(git(task.main, 'branch', '--list', 'ao/*'), '');
    assert.equal(git(task.main, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
    fs.writeFileSync(task.storage, 'not a directory');
    const unreadable = await task.service.addSessionWorktree(task.main, 'disk-error-worker');
    assert.equal(unreadable.ok, false);
    assert.match(unreadable.message, /无法检查 worktree 目标卷/);
    assert.match(unreadable.message, /更换 worktree 存储目录/);
    assert.equal(fs.readFileSync(task.storage, 'utf8'), 'not a directory');
  }
};

try {
  assert.ok(!requested || Object.hasOwn(cases, requested), 'unknown test case');
  for (const [name, run] of Object.entries(cases)) {
    if (requested && requested !== name) continue;
    await run();
    console.log(`worktree-artifact-recovery: ${name} passed`);
  }
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
