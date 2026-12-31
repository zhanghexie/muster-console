/** Exercise the real reset CLI inside a disposable parent repository. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

const { gitCommandArgs } = createRequire(import.meta.url)('../src/main/git/gitEnvironment.ts');
// Keep development dependencies resolvable but use an isolated path with URL-sensitive characters.
await using fixture = createTemporaryFixture('sandbox-reset-', { workspaceRoot: process.cwd() });
const root = path.join(fixture.path, '演示项目 #1');
const script = 'scripts/reset-dev-sandbox.mjs';
for (const file of [script, 'src/main/devSandboxGit.ts', 'src/main/git/gitEnvironment.ts']) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.resolve(file), dest);
}
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'),
  GIT_CEILING_DIRECTORIES: path.dirname(root), MUSTER_DEV_MOBILE_WS: ''
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const git = (cwd, ...args) => execFileSync('git', gitCommandArgs(['-C', cwd, ...args]), {
  cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
}).trim();
git(root, 'init', '-b', 'main');
git(root, 'config', '--local', 'user.name', 'Parent User');
git(root, 'config', '--local', 'user.email', 'parent@example.invalid');
fs.writeFileSync(path.join(root, '.gitignore'), '.dev-sandbox/\n');
git(root, 'add', '.gitignore');
git(root, 'commit', '-m', 'parent');
fs.writeFileSync(path.join(root, 'pending.txt'), 'not ready to commit');
git(root, 'add', 'pending.txt');

const parentState = () => ({
  config: fs.readFileSync(path.join(root, '.git', 'config'), 'utf8'),
  head: git(root, 'symbolic-ref', 'HEAD'),
  refs: git(root, 'for-each-ref', '--format=%(refname):%(objectname)'),
  index: git(root, 'ls-files', '--stage')
});
const before = parentState();
assert.match(before.index, /pending\.txt/);
const sandbox = path.join(root, '.dev-sandbox');
const playground = path.join(sandbox, 'workspaces', 'demo-playground');
const frontend = path.join(sandbox, 'workspaces', 'demo-frontend');
const backend = path.join(sandbox, 'workspaces', 'demo-backend');

// Fail only Git init. Any later Git operation would still reach the disposable parent.
const stub = path.join(root, 'reject-init.mjs');
fs.writeFileSync(stub, `
  import child from 'node:child_process';
  import { appendFileSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const original = child.execFileSync;
  child.execFileSync = (file, args, opts) => {
    if (file === 'git') {
      const { GIT_DIR, GIT_INDEX_FILE } = opts.env ?? process.env;
      appendFileSync('git-calls.txt', JSON.stringify({ args, cwd: opts.cwd, GIT_DIR, GIT_INDEX_FILE }) + '\\n');
      if (args.includes('init')) throw new Error('sandbox init failure fixture');
    }
    return original(file, args, opts);
  };
  syncBuiltinESMExports();
`);
function reset(rejectInit = false) {
  const flags = rejectInit ? ['--import', pathToFileURL(stub).href] : [];
  const result = spawnSync(process.execPath, [...flags, script], {
    cwd: root, encoding: 'utf8', windowsHide: true,
    env: { ...env, GIT_DIR: path.join(root, '.git'), GIT_INDEX_FILE: path.join(root, '.git', 'index') }
  });
  if (result.error) throw result.error;
  assert.deepEqual(parentState(), before, 'reset must preserve parent config, refs, branch and staged files');
  return result;
}
const failed = reset(true);
assert.match(failed.stderr, /sandbox init failure fixture/);
assert.doesNotMatch(failed.stderr, /data:text\/javascript;base64,/);
assert.equal(failed.status, 1, 'a failed init cannot be reported as a successful reset');
const calls = () => fs.readFileSync(path.join(root, 'git-calls.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const windows = process.platform === 'win32';
assert.deepEqual(calls(), [{
  args: [...(windows ? ['-c', 'core.longpaths=true', '-C', path.toNamespacedPath(playground)] : []), 'init', '-b', 'main'],
  cwd: windows ? path.parse(playground).root : playground
}], 'only init may run, without inherited Git overrides');
assert.equal(fs.existsSync(path.join(sandbox, 'userData', 'sessions.json')), false);

// Retrying a partial reset must replace it with three real, independently rooted repositories.
fs.writeFileSync(path.join(playground, 'dirty.txt'), 'discard me');
const seeded = reset();
assert.equal(seeded.status, 0, seeded.stderr);
for (const repo of [playground, frontend, backend]) {
  assert.equal(fs.realpathSync.native(git(repo, 'rev-parse', '--show-toplevel')), fs.realpathSync.native(repo));
  assert.equal(git(repo, 'branch', '--show-current'), 'main');
  assert.equal(git(repo, 'config', '--local', 'user.name'), 'Muster Console Demo');
}
assert.equal(fs.existsSync(path.join(playground, 'dirty.txt')), false);
assert.equal(fs.existsSync(path.join(playground, '.muster', 'HOST.md')), false);
assert.match(git(playground, 'log', '-1', '--pretty=%s'), /initial demo playground/);
assert.match(git(frontend, 'show', 'main:src/App.tsx'), /<div>Frontend<\/div>/);
assert.match(git(frontend, 'show', 'feature/dark-mode:src/App.tsx'), /<div>Dark Mode<\/div>/);
assert.ok(fs.existsSync(path.join(backend, 'src/server.ts')));

// A broken development install must not erase the existing demo.
fs.unlinkSync(path.join(root, 'src/main/devSandboxGit.ts'));
const unavailable = reset();
assert.equal(unavailable.status, 1);
assert.match(unavailable.stderr, /npm install --include=dev/);
assert.equal(git(frontend, 'branch', '--show-current'), 'main');

// The template route still works without invoking Git or loading the seed module.
const template = path.join(root, '.dev-sandbox-template', 'workspaces', 'demo-playground');
fs.mkdirSync(template, { recursive: true });
fs.writeFileSync(path.join(template, 'README.md'), 'saved snapshot');
const restored = reset(true);
assert.equal(restored.status, 0, restored.stderr);
assert.equal(fs.readFileSync(path.join(playground, 'README.md'), 'utf8'), 'saved snapshot');
assert.equal(calls().length, 1);
console.log('dev-sandbox: failed init, parent isolation, retry, branches and template restore passed');
