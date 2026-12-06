import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { selectCiTestScope, testScopesForPath } from './ci-test-scope.mjs';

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
    '.github/workflows/release-quality.yml': ['desktop', 'mobile', 'signaling'],
    'docs/features/testing.md': [],
    'apps/mobile/README.md': [],
    'resources/skills/host/SKILL.md': ['desktop']
  };
  for (const [file, expected] of Object.entries(cases)) assert.deepEqual(testScopesForPath(file), expected, file);
});

test('push and pull request scopes follow the checked out Git comparison', t => {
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
  function scope(eventName, event, head = git('rev-parse', 'HEAD')) {
    return selectCiTestScope({ eventName, event, head, cwd });
  }

  git('init', '--initial-branch=base');
  git('config', 'user.name', 'CI Scope Test');
  git('config', 'user.email', 'ci@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '.git/disabled-hooks');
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
