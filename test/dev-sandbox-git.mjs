import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-git-'));
try {
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = path.join(temp, 'empty.gitconfig');
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  const compile = createSharedCompiler(process.cwd(), path.join(temp, 'compiled'));
  const { seedSingleRepo, needsSeedRepo } = await import(pathToFileURL(compile('main/devSandboxGit.ts')));
  const { gitCommandArgs, gitCommandEnvironment } = await import(pathToFileURL(compile('main/git/gitEnvironment.ts')));
  const init = ['init', '-b', 'main'];
  for (const platform of ['win32', 'darwin', 'linux']) {
    const expected = platform === 'win32' ? ['-c', 'core.longpaths=true', ...init] : init;
    assert.deepEqual(gitCommandArgs(init, platform), expected);
  }
  assert.deepEqual(gitCommandEnvironment({
    GIT_DIR: 'parent', Git_Work_Tree: 'other', GIT_INDEX_FILE: 'index', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'key', GIT_CONFIG_VALUE_0: 'value', PATH: 'keep'
  }), { PATH: 'keep' });
  const parent = path.join(temp, 'parent');
  fs.mkdirSync(parent);
  const run = (cwd, args) => execFileSync('git', gitCommandArgs(args), { cwd, env: gitCommandEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  run(parent, ['init', '-b', 'main']);
  run(parent, ['config', '--local', 'user.name', 'Parent User']);
  run(parent, ['config', '--local', 'user.email', 'parent@example.invalid']);
  fs.writeFileSync(path.join(parent, 'parent.txt'), 'parent');
  run(parent, ['add', 'parent.txt']);
  run(parent, ['commit', '-m', 'parent']);
  const before = fs.readFileSync(path.join(parent, '.git', 'config'), 'utf8');
  const beforeHead = fs.readFileSync(path.join(parent, '.git', 'HEAD'), 'utf8');
  const beforeRefs = run(parent, ['for-each-ref', '--format=%(refname):%(objectname)']);
  let calls = 0;
  assert.throws(() => seedSingleRepo(path.join(parent, 'failed'), { 'a.txt': 'x' }, 'initial', undefined, undefined, () => {
    calls++;
    throw new Error('simulated init failure');
  }), /simulated init failure/);
  assert.equal(calls, 1, 'no mutation may follow a failed init');
  assert.throws(() => seedSingleRepo(path.join(parent, 'fake'), {}, 'initial', undefined, undefined, () => ''), /missing local .git/);
  assert.throws(() => seedSingleRepo(path.join(parent, 'wrong-root'), {}, 'initial', undefined, undefined, (cwd, args) => {
    if (args[0] === 'init') return run(cwd, args);
    assert.equal(args[0], 'rev-parse');
    return parent;
  }), /repository root mismatch/);
  const failConfig = path.join(parent, 'fail-config');
  const attempted = [];
  assert.throws(() => seedSingleRepo(failConfig, {}, 'initial', undefined, undefined, (cwd, args) => {
    attempted.push(args[0]);
    if (args[0] === 'config') throw new Error('simulated config failure');
    return run(cwd, args);
  }), /simulated config failure/);
  assert.deepEqual(attempted, ['init', 'rev-parse', 'config']);
  assert.throws(() => needsSeedRepo(failConfig), /incomplete demo repository/);
  assert.equal(fs.readFileSync(path.join(parent, '.git', 'config'), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(parent, '.git', 'HEAD'), 'utf8'), beforeHead);
  assert.equal(run(parent, ['for-each-ref', '--format=%(refname):%(objectname)']), beforeRefs);

  // Git for Windows must be able to read .git/config before core.longpaths takes effect.
  // Keep Git metadata short even when the runner expands a Windows 8.3 temp directory.
  const physicalParent = fs.realpathSync.native(parent);
  const segmentLength = Math.max(1, Math.floor((200 - physicalParent.length - 7) / 2));
  const nested = path.join(physicalParent, 'l'.repeat(segmentLength), 'p'.repeat(segmentLength), 'demo');
  const extension = `.muster/extensions/hello-action/${'nested'.repeat(12)}/action.js`;
  assert.ok(path.join(nested, extension).length > 260);
  seedSingleRepo(nested, { 'a.txt': 'main', [extension]: 'hello' }, 'initial', {
    branchName: 'feature/test', files: { 'a.txt': 'branch', [extension]: 'branch action' }, commitMsg: 'branch'
  });
  assert.equal(fs.readFileSync(path.join(nested, extension), 'utf8'), 'hello');
  assert.equal(needsSeedRepo(nested), false);
  const runLong = args => execFileSync('git', ['-c', 'core.longpaths=true', '-C', nested, ...args], { cwd: path.parse(nested).root, env: gitCommandEnvironment(), encoding: 'utf8' }).trim();
  assert.equal(fs.realpathSync.native(runLong(['rev-parse', '--show-toplevel'])), fs.realpathSync.native(nested));
  assert.equal(runLong(['show', 'main:' + extension]), 'hello');
  assert.equal(runLong(['show', 'feature/test:' + extension]), 'branch action');
  assert.equal(fs.readFileSync(path.join(parent, '.git', 'config'), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(parent, '.git', 'HEAD'), 'utf8'), beforeHead);
  assert.equal(run(parent, ['for-each-ref', '--format=%(refname):%(objectname)']), beforeRefs);
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

console.log('dev sandbox Git isolation regression passed');
