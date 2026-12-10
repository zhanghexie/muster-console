import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const moduleUrl = process.env.PREFLIGHT_TEST_MODULE
  ? pathToFileURL(process.env.PREFLIGHT_TEST_MODULE).href
  : new URL('../scripts/release-preflight.mjs', import.meta.url).href;
const { runPreflight, findGh } = await import(moduleUrl);
const tag = 'v0.1.36-beta.11';
const notes = '## 修复\n示例\n';
const digest = createHash('sha256').update(notes).digest('hex');
const sha = 'a'.repeat(40);
const remoteSha = 'b'.repeat(40);
const payload = () => ({ quality_only: 'false', signed_release: 'true', publish_release: 'true', desktop_only: 'false',
  release_channel: 'beta', release_tag: tag, release_commit: sha, release_notes: notes });

function fixture(overrides = {}) {
  const state = { gh: true, auth: true, scopes: 'repo, workflow', scopeHeaders: true, free: 3n * 1024n ** 3n,
    tagRefs: '', releases: [], releasePages: undefined, pushAccess: true, notes, payload: payload(), branch: 'dev', dirty: '', counts: '0\t1',
    remoteSha, trackingSha: remoteSha, origin: 'git@github.com:zhanghexie/muster-console.git', ...overrides };
  const argv = ['--tag', tag, '--notes', '/tmp/notes.md', '--notes-sha256', digest, '--payload', '/tmp/payload.json'];
  const env = { PATH: '/mock/bin', HOME: '/mock/home' };
  const io = {
    isExecutable: file => state.gh && file === '/mock/bin/gh',
    statfs: () => { if (state.free instanceof Error) throw state.free; return { bsize: 1n, bavail: state.free }; },
    readFile: file => {
      if (file === '/tmp/notes.md') { if (state.notes instanceof Error) throw state.notes; return Buffer.from(state.notes); }
      if (file === '/tmp/payload.json') { if (state.payload instanceof Error) throw state.payload; return Buffer.from(JSON.stringify(state.payload)); }
      throw new Error(`unexpected file ${file}`);
    },
    run: (file, args) => {
      const key = args.join(' ');
      if (file === '/mock/bin/gh') {
        if (key === 'auth status --active --hostname github.com --no-refresh')
          return { status: state.auth ? 0 : 1, stdout: '', stderr: state.auth ? `Token scopes: '${state.scopes.replaceAll(', ', "', '")}'` : 'not logged in' };
        if (key === 'api --hostname github.com --include user')
          return { status: 0, stdout: `HTTP/2 200\r\n${state.scopeHeaders ? `x-oauth-scopes: ${state.scopes}\r\n` : ''}\r\n{}`, stderr: '' };
        if (key === 'api --hostname github.com repos/zhanghexie/muster-console')
          return { status: 0, stdout: JSON.stringify({ permissions: { push: state.pushAccess } }), stderr: '' };
        if (key === 'api --hostname github.com --paginate --slurp repos/zhanghexie/muster-console/releases?per_page=100')
          return { status: 0, stdout: JSON.stringify(state.releasePages ?? [state.releases]), stderr: '' };
      }
      if (file === 'git') {
        if (key === 'remote get-url origin') return { status: 0, stdout: state.origin };
        if (key === `ls-remote --tags --refs origin refs/tags/${tag}`) return { status: 0, stdout: state.tagRefs };
        if (key === 'branch --show-current') return { status: 0, stdout: state.branch };
        if (key === 'status --porcelain=v1 --untracked-files=all') return { status: 0, stdout: state.dirty };
        if (key === 'ls-remote --heads origin refs/heads/dev') return { status: 0, stdout: `${state.remoteSha}\trefs/heads/dev\n` };
        if (key === 'rev-parse --verify refs/remotes/origin/dev') return { status: 0, stdout: state.trackingSha };
        if (key === 'rev-list --left-right --count refs/remotes/origin/dev...refs/heads/dev') return { status: 0, stdout: state.counts };
      }
      throw new Error(`unexpected command: ${file} ${key}`);
    }
  };
  return { state, argv, env, io, run: () => runPreflight({ argv, env, io, platform: 'linux', cwd: '/work' }) };
}
const result = (run, name) => run.results.find(item => item.name === name);
function mustFail(f, name, expected) {
  const run = f.run();
  assert.equal(run.ok, false);
  assert.equal(result(run, name).ok, false);
  assert.match(result(run, name).message, expected);
}

test('gh discovery, active login and repo/workflow scopes', () => {
  assert.equal(fixture().run().ok, true);
  mustFail(fixture({ gh: false }), 'gh', /install|PATH/i);
  mustFail(fixture({ auth: false }), 'gh', /login/i);
  mustFail(fixture({ scopes: 'repo' }), 'gh', /workflow/i);
  mustFail(fixture({ scopes: 'workflow' }), 'gh', /repo/i);
  mustFail(fixture({ scopes: '' }), 'gh', /scope/i);
  mustFail(fixture({ scopeHeaders: false }), 'gh', /scope/i);
  const windows = new Set(['C:\\Program Files\\GitHub CLI\\gh.exe', 'C:\\Users\\dev\\bin\\gh.exe']);
  assert.equal(findGh({ platform: 'win32', env: { Path: 'C:\\Users\\dev\\bin', ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\dev' }, isExecutable: p => windows.has(p) }), 'C:\\Users\\dev\\bin\\gh.exe');
  assert.equal(findGh({ platform: 'win32', env: { Path: '', ProgramFiles: 'C:\\Program Files' }, isExecutable: p => windows.has(p) }), 'C:\\Program Files\\GitHub CLI\\gh.exe');
  assert.equal(findGh({ platform: 'darwin', env: { PATH: '/usr/bin', HOME: '/Users/dev' }, isExecutable: p => p === '/opt/homebrew/bin/gh' }), '/opt/homebrew/bin/gh');
  assert.equal(findGh({ platform: 'linux', env: { PATH: '/usr/bin', HOME: '/home/dev' }, isExecutable: p => p === '/home/linuxbrew/.linuxbrew/bin/gh' }), '/home/linuxbrew/.linuxbrew/bin/gh');
  assert.equal(findGh({ platform: 'linux', env: { PATH: '/missing' }, isExecutable: () => false }), null);
  assert.equal(findGh({ platform: 'freebsd', env: { PATH: '/mock/bin' }, isExecutable: () => true }), null);
  const fallback = fixture();
  fallback.env.PATH = '/usr/bin';
  fallback.io.isExecutable = p => p === '/opt/homebrew/bin/gh';
  assert.match(result(runPreflight({ ...fallback, io: fallback.io, platform: 'darwin', cwd: '/work' }), 'gh').message, /outside PATH.*\/opt\/homebrew\/bin/);
});

test('disk available bytes, threshold override and statfs errors', () => {
  mustFail(fixture({ free: 2n * 1024n ** 3n - 1n }), 'disk', /free|available/i);
  assert.equal(result(fixture({ free: 2n * 1024n ** 3n }).run(), 'disk').ok, true);
  const f = fixture({ free: 7n });
  f.env.RELEASE_PREFLIGHT_MIN_FREE_BYTES = '8';
  mustFail(f, 'disk', /free|available/i);
  f.argv.push('--min-free-bytes', '7');
  assert.equal(result(f.run(), 'disk').ok, true);
  mustFail(fixture({ free: new Error('not supported') }), 'disk', /statfs|not supported/i);
  for (const platform of ['win32', 'darwin', 'linux']) {
    const x = fixture();
    let measured;
    x.io.statfs = target => { measured = target; return { bsize: 4096n, bavail: 524288n }; };
    assert.equal(result(runPreflight({ ...x, io: x.io, platform, cwd: platform === 'win32' ? 'C:\\work' : '/work' }), 'disk').ok, true);
    assert.equal(measured, platform === 'win32' ? 'C:\\work' : '/work');
    x.io.statfs = () => { throw new Error(`unavailable on ${platform}`); };
    assert.match(result(runPreflight({ ...x, io: x.io, platform, cwd: measured }), 'disk').message, /unavailable/);
  }
});

test('candidate rejects remote tags, drafts, published releases and mismatched origin', () => {
  mustFail(fixture({ tagRefs: `${sha}\trefs/tags/${tag}\n` }), 'candidate', /tag|occupied|reserved/i);
  mustFail(fixture({ releases: [{ tag_name: tag, draft: true }] }), 'candidate', /draft|occupied|reserved/i);
  mustFail(fixture({ releases: [{ tag_name: tag, draft: false }] }), 'candidate', /release|occupied|reserved/i);
  mustFail(fixture({ releasePages: [[], [{ tag_name: tag, draft: true }]] }), 'candidate', /draft|occupied|reserved/i);
  mustFail(fixture({ releasePages: [{ tag_name: tag, draft: true }] }), 'candidate', /incomplete/i);
  mustFail(fixture({ pushAccess: false }), 'candidate', /push access|draft visibility/i);
  mustFail(fixture({ origin: 'git@github.com:other/repo.git' }), 'candidate', /origin|repository/i);
});

test('release notes must exist and match expected SHA-256', () => {
  mustFail(fixture({ notes: new Error('ENOENT') }), 'notes', /notes|ENOENT/i);
  mustFail(fixture({ notes: 'changed' }), 'notes', /sha|hash/i);
  const f = fixture();
  f.argv[f.argv.indexOf('--notes-sha256') + 1] = 'bad';
  mustFail(f, 'notes', /sha|hash/i);
});

test('payload requires matching tag, commit and release notes', () => {
  for (const [key, value] of [['release_tag', 'v9.9.9-beta.1'], ['release_commit', ''], ['release_notes', 'different'], ['release_channel', 'stable']]) {
    const data = payload(); data[key] = value;
    mustFail(fixture({ payload: data }), 'payload', new RegExp(key, 'i'));
  }
  mustFail(fixture({ payload: new Error('ENOENT') }), 'payload', /payload|ENOENT/i);
});

test('payload rejects naked booleans for gh --json', () => {
  for (const key of ['quality_only', 'signed_release', 'publish_release', 'desktop_only']) {
    const data = payload(); data[key] = true;
    mustFail(fixture({ payload: data }), 'payload', new RegExp(key, 'i'));
    delete data[key];
    mustFail(fixture({ payload: data }), 'payload', new RegExp(key, 'i'));
  }
});

test('git requires a clean dev and reports fresh origin/dev ahead and behind', () => {
  const f = fixture();
  assert.match(result(f.run(), 'git').message, /ahead\s+1.*behind\s+0/i);
  mustFail(fixture({ dirty: ' M package.json' }), 'git', /clean|dirty/i);
  mustFail(fixture({ branch: 'feature' }), 'git', /dev/i);
  mustFail(fixture({ branch: '' }), 'git', /detached/i);
  mustFail(fixture({ trackingSha: sha }), 'git', /fetch|stale/i);
  mustFail(fixture({ counts: '1\t0' }), 'git', /behind/i);
});

test('Windows gh and file paths with spaces run the complete preflight', () => {
  const f = fixture();
  const gh = 'C:\\Program Files\\GitHub CLI\\gh.exe';
  const notesPath = 'C:\\Release files\\notes.md';
  const payloadPath = 'C:\\Release files\\payload.json';
  f.env = { Path: 'C:\\Program Files\\GitHub CLI;C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\dev' };
  f.argv[f.argv.indexOf('--notes') + 1] = notesPath;
  f.argv[f.argv.indexOf('--payload') + 1] = payloadPath;
  const run = f.io.run;
  const readFile = f.io.readFile;
  f.io.isExecutable = file => file === gh;
  f.io.run = (file, args) => run(file === gh ? '/mock/bin/gh' : file, args);
  f.io.readFile = file => readFile(file === notesPath ? '/tmp/notes.md' : file === payloadPath ? '/tmp/payload.json' : file);
  const checked = runPreflight({ argv: f.argv, env: f.env, io: f.io, platform: 'win32', cwd: 'C:\\work' });
  assert.equal(checked.ok, true, JSON.stringify(checked.results));
});

test('CLI returns nonzero on missing required inputs', () => {
  const script = process.env.PREFLIGHT_TEST_MODULE || fileURLToPath(new URL('../scripts/release-preflight.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /tag|usage/i);
});

test('CLI consumes the supplied files and returns real exit status', { skip: process.platform === 'win32' && 'POSIX executable fixture; Windows paths are simulated above' }, async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-preflight-cli-'));
  try {
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
    const ghScript = `#!/usr/bin/env node\nconst a=process.argv.slice(2).join(' ');\nif(a.startsWith('auth status')) console.error('Token scopes: repo, workflow');\nelse if(a.includes('--include user')) console.log('HTTP/2 200\\nx-oauth-scopes: repo, workflow\\n');\nelse if(a.includes('/releases?')) console.log('[[]]');\nelse if(a.includes('repos/')) console.log('{"permissions":{"push":true}}');\nelse process.exit(1);\n`;
    const gitScript = `#!/usr/bin/env node\nconst a=process.argv.slice(2).join(' ');\nif(a==='remote get-url origin') console.log('git@github.com:zhanghexie/muster-console.git');\nelse if(a.startsWith('ls-remote --tags')) {}\nelse if(a==='branch --show-current') console.log('dev');\nelse if(a.startsWith('status --porcelain')) {}\nelse if(a.startsWith('ls-remote --heads')) console.log('${remoteSha}\\trefs/heads/dev');\nelse if(a.startsWith('rev-parse')) console.log('${remoteSha}');\nelse if(a.startsWith('rev-list')) console.log('0\\t1');\nelse process.exit(1);\n`;
    for (const [name, content] of [['gh', ghScript], ['git', gitScript]]) {
      fs.writeFileSync(path.join(bin, name), content, { mode: 0o755 });
    }
    const notesFile = path.join(dir, 'release notes.md');
    const payloadFile = path.join(dir, 'payload.json');
    fs.writeFileSync(notesFile, notes); fs.writeFileSync(payloadFile, JSON.stringify(payload()));
    const script = process.env.PREFLIGHT_TEST_MODULE || fileURLToPath(new URL('../scripts/release-preflight.mjs', import.meta.url));
    const args = [script, '--tag', tag, '--notes', notesFile, '--notes-sha256', digest, '--payload', payloadFile, '--min-free-bytes', '0'];
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: 'zhanghexie/muster-console' };
    const passed = spawnSync(process.execPath, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.match(passed.stdout, /OK \[payload\]/);
    fs.writeFileSync(payloadFile, JSON.stringify({ ...payload(), quality_only: false }));
    const failed = spawnSync(process.execPath, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /FAIL \[payload\].*quality_only/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
