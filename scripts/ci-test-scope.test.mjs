import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { planCiChecks, selectCiTestScope, testScopesForPath } from './ci-test-scope.mjs';

test('each target follows its code, dependencies, and test inputs', () => {
  const cases = {
    'apps/mobile/src/ui/MobileRoot.tsx': ['mobile'],
    'apps/mobile/package-lock.json': ['mobile'],
    'apps/mobile/modules/android-updater/android/build.gradle': ['mobile'],
    'apps/mobile/scripts/android-launcher.test.mjs': ['mobile'],
    'src/main/mobileRemote/service.ts': ['desktop'],
    'test/e2e/native-mobile-access.spec.ts': ['desktop'],
    'package-lock.json': ['desktop'],
    'apps/mobile-signaling/src/index.ts': ['signaling'],
    'apps/mobile-signaling/package-lock.json': ['signaling'],
    'build/icon.png': ['desktop', 'mobile'],
    'src/shared/markdownMathGuard.ts': ['desktop', 'mobile'],
    'src/shared/cjkMarkdownEmphasis.ts': ['desktop', 'mobile'],
    'src/shared/workspaceIcons.ts': ['desktop', 'mobile'],
    'src/renderer/src/assets/workspaces/development.webp': ['desktop', 'mobile'],
    'packages/mobile-protocol/wire.ts': ['desktop', 'mobile', 'signaling'],
    '.github/workflows/release-desktop-target.yml': ['desktop', 'mobile', 'signaling'],
    'scripts/release-build-retry.mjs': ['desktop', 'mobile', 'signaling'],
    '.github/workflows/release-quality.yml': ['desktop', 'mobile', 'signaling'],
    'docs/features/testing.md': [],
    'apps/mobile/README.md': [],
    'resources/skills/host/SKILL.md': ['desktop']
  };
  for (const [file, expected] of Object.entries(cases)) assert.deepEqual(testScopesForPath(file), expected, file);
});

function createRepo(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'muster-ci-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function write(file) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), file);
  }
  function commit(subject) {
    git('add', '-A');
    git('commit', '-m', subject);
    return git('rev-parse', 'HEAD');
  }
  git('init', '--initial-branch=base');
  git('config', 'user.name', 'CI Scope Test');
  git('config', 'user.email', 'ci@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '.git/disabled-hooks');
  return { cwd, git, write, commit };
}

test('offline runner can import the comparison helpers without release-only modules', t => {
  const { cwd, git, write, commit } = createRepo(t);
  write('README.md');
  const base = commit('Initial');
  write('src/main/changed.ts');
  const head = commit('Changed');
  copyFileSync(new URL('./ci-test-scope.mjs', import.meta.url), path.join(cwd, 'ci-test-scope.mjs'));
  const changed = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { pathsChangedBetween } from './ci-test-scope.mjs'; console.log(JSON.stringify(pathsChangedBetween(process.cwd(), process.argv[1], process.argv[2])));",
    base, head], { cwd, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(changed), ['src/main/changed.ts']);
});

test('push and pull request scopes follow the checked out Git comparison', t => {
  const { cwd, git, write, commit } = createRepo(t);
  function scope(eventName, event, head = git('rev-parse', 'HEAD')) {
    return selectCiTestScope({ eventName, event, head, cwd });
  }
  write('README.md');
  const initial = commit('Initial');

  git('switch', '-c', 'mobile-change');
  write('apps/mobile/new screen.tsx');
  commit('Mobile change');
  git('switch', 'base');
  write('src/main/unrelated.ts');
  const base = commit('Desktop work already on base');
  git('merge', '--no-ff', 'mobile-change', '-m', 'Synthetic PR merge');
  const merge = git('rev-parse', 'HEAD');
  assert.deepEqual(scope('pull_request', { pull_request: { base: { sha: base } } }, merge), {
    desktop: false, mobile: true, signaling: false, test_base: base
  });

  // A push can contain multiple commits. A rename between products affects both.
  mkdirSync(path.join(cwd, 'apps/mobile-signaling'), { recursive: true });
  renameSync(path.join(cwd, 'apps/mobile/new screen.tsx'), path.join(cwd, 'apps/mobile-signaling/new screen.tsx'));
  const moved = commit('Move test fixture');
  write('docs/testing.md');
  commit('Docs');
  assert.deepEqual(scope('push', { before: merge }), {
    desktop: false, mobile: true, signaling: true, test_base: merge
  });
  assert.deepEqual(scope('push', { before: moved }), {
    desktop: false, mobile: false, signaling: false, test_base: moved
  });
  assert.deepEqual(scope('push', { before: initial }), {
    desktop: true, mobile: false, signaling: true, test_base: initial
  });
  assert.deepEqual(scope('push', { before: '0'.repeat(40) }), {
    desktop: true, mobile: true, signaling: true, test_base: ''
  });
  assert.deepEqual(scope('push', { before: 'f'.repeat(40) }), {
    desktop: true, mobile: true, signaling: true, test_base: ''
  });
});

test('manual checks cover all targets and release dispatches check the requested platforms', () => {
  const select = inputs => selectCiTestScope({ eventName: 'workflow_dispatch', event: { inputs } });
  assert.deepEqual(select({ quality_only: 'true', desktop_only: 'true' }),
    { desktop: true, mobile: true, signaling: true, test_base: '' });
  assert.deepEqual(select({}), { desktop: true, mobile: true, signaling: false, test_base: '' });
  assert.deepEqual(select({ desktop_only: 'true' }), { desktop: true, mobile: false, signaling: false, test_base: '' });
});

test('release reuses only successful checks on its exact main push and runs missing checks with that push base', async t => {
  const { cwd, git, write, commit } = createRepo(t);
  write('README.md');
  const base = commit('Previously verified');
  write('apps/mobile-signaling/src/endpoint.ts');
  const parent = commit('Signaling changed in the push');
  write('src/main/release.ts');
  const head = commit('Release candidate');
  const repository = 'fixture/muster-console';
  const push = {
    id: 42, event: 'push', head_branch: 'main', head_sha: head,
    path: '.github/workflows/release-quality.yml', head_repository: { full_name: repository }
  };
  const succeeded = (name, extra = {}) => ({
    name, run_id: push.id, head_sha: head, status: 'completed', conclusion: 'success', ...extra
  });
  const receipt = succeeded('quality / changed paths', {
    steps: [{ name: `Test scope selection (${base})`, conclusion: 'success' }]
  });
  const jobs = [
    receipt,
    succeeded('quality / windows'),
    succeeded('quality / macos', { conclusion: 'failure' }),
    succeeded('quality / linux', { head_sha: parent }),
    succeeded('quality / mobile', { conclusion: 'skipped' })
  ];
  const github = {
    async mainPushRuns(sha) {
      assert.equal(sha, head);
      return [
        { ...push, id: 41, head_sha: parent },
        { ...push, id: 43, event: 'pull_request' },
        { ...push, id: 44, head_branch: 'dev' },
        { ...push, id: 45, head_repository: { full_name: 'fork/muster-console' } },
        push
      ];
    },
    async latestRunJobs(id) {
      assert.equal(id, push.id);
      return jobs;
    },
    async releases() {
      assert.fail('the same main push supplies the original comparison base');
    }
  };
  const context = { eventName: 'workflow_dispatch', event: {}, ref: 'refs/heads/main', cwd, head, repository };
  assert.deepEqual(await planCiChecks(context, github), {
    desktop: true, desktop_matrix: '["macos","linux"]', mobile: true, signaling: true,
    test_base: base, main_ci_run: push.id
  });
  jobs.splice(2, Infinity, ...['macos', 'linux', 'mobile', 'mobile signaling'].map(name => succeeded(`quality / ${name}`)));
  assert.deepEqual(await planCiChecks(context, github), {
    desktop: false, desktop_matrix: '[]', mobile: false, signaling: false,
    test_base: base, main_ci_run: push.id
  });

  jobs[2] = succeeded('quality / macos', { status: 'in_progress', conclusion: null });
  const waits = [];
  const whilePushRuns = await planCiChecks(context, github, async ms => {
    waits.push(ms);
    jobs[2] = succeeded('quality / macos');
  });
  assert.deepEqual(waits, [15_000]);
  assert.equal(whilePushRuns.desktop, false);
  assert.equal(whilePushRuns.main_ci_run, push.id);
});

test('missing comparison evidence uses the latest published ancestor and verifies all required jobs again', async t => {
  const { cwd, git, write, commit } = createRepo(t);
  write('README.md');
  const base = commit('Published Beta');
  git('tag', 'v0.1.1-beta.1', base);
  write('apps/mobile-signaling/src/endpoint.ts');
  const parent = commit('Unreleased candidate');
  git('tag', 'v0.1.1-beta.2', parent);
  write('src/main/release.ts');
  const head = commit('Release candidate');
  const repository = 'fixture/muster-console';
  const context = { eventName: 'workflow_dispatch', event: {}, ref: 'refs/heads/main', cwd, head, repository };
  const github = {
    async mainPushRuns() {
      return [{ event: 'push', head_branch: 'main', head_sha: head, id: 7,
        path: '.github/workflows/release-quality.yml', head_repository: { full_name: repository } }];
    },
    async latestRunJobs() {
      return [{ name: 'quality / windows', run_id: 7, head_sha: head, status: 'completed', conclusion: 'success' }];
    },
    async releases() {
      return [{ tag_name: 'v0.1.1-beta.1', draft: false }, { tag_name: 'v0.1.1-beta.2', draft: true }];
    }
  };
  assert.deepEqual(await planCiChecks(context, github), {
    desktop: true, desktop_matrix: '["windows","macos","linux"]', mobile: true, signaling: true,
    test_base: base, main_ci_run: ''
  });

  git('update-ref', 'refs/remotes/origin/dev', parent);
  assert.deepEqual(await planCiChecks({
    ...context, event: { inputs: { desktop_only: 'true' } }, ref: 'refs/heads/codex/verify'
  }), {
    desktop: true, desktop_matrix: '["windows","macos","linux"]', mobile: false, signaling: false,
    test_base: parent, main_ci_run: ''
  });
});
