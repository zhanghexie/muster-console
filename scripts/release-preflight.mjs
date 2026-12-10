import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, readFileSync, statSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseReleaseTag } from './release-version.mjs';

const defaultMinimum = 2n * 1024n ** 3n;
const defaultRepository = 'zhanghexie/muster-console';
const booleanInputs = ['quality_only', 'signed_release', 'publish_release', 'desktop_only'];
const usage = 'Usage: node scripts/release-preflight.mjs --tag vX.Y.Z-beta.N --notes <file> --notes-sha256 <sha256> --payload <json-file> [--repo owner/repo] [--min-free-bytes <bytes>]';

function envValue(env, name) {
  const key = Object.keys(env).find(item => item.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

export function findGh({ platform, env, isExecutable }) {
  if (!['win32', 'darwin', 'linux'].includes(platform)) return null;
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const dirs = (envValue(env, 'PATH') || '').split(windows ? ';' : ':').filter(Boolean);
  const home = envValue(env, windows ? 'USERPROFILE' : 'HOME');
  if (windows) {
    const local = envValue(env, 'LOCALAPPDATA');
    for (const root of [envValue(env, 'ProgramFiles'), envValue(env, 'ProgramFiles(x86)')].filter(Boolean)) {
      dirs.push(paths.join(root, 'GitHub CLI'));
    }
    if (local) dirs.push(paths.join(local, 'Programs', 'GitHub CLI'), paths.join(local, 'Microsoft', 'WinGet', 'Links'));
  } else {
    if (home) dirs.push(paths.join(home, '.local', 'bin'));
    dirs.push('/usr/local/bin', '/usr/bin');
    if (platform === 'darwin') dirs.push('/opt/homebrew/bin');
    else dirs.push('/home/linuxbrew/.linuxbrew/bin', '/snap/bin');
  }
  for (const dir of [...new Set(dirs)]) {
    const candidate = paths.join(dir, windows ? 'gh.exe' : 'gh');
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function parseArgs(argv, env) {
  const options = {};
  const names = new Set(['tag', 'notes', 'notes-sha256', 'payload', 'repo', 'min-free-bytes']);
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index].startsWith('--') ? argv[index].slice(2) : '';
    if (!names.has(name) || options[name] !== undefined || !argv[index + 1] || argv[index + 1].startsWith('--')) {
      throw new Error(usage);
    }
    options[name] = argv[++index];
  }
  for (const name of ['tag', 'notes', 'notes-sha256', 'payload']) {
    if (!options[name]) throw new Error(`${usage}\nMissing --${name}.`);
  }
  options.repo ||= env.GITHUB_REPOSITORY || defaultRepository;
  options['min-free-bytes'] ??= env.RELEASE_PREFLIGHT_MIN_FREE_BYTES ?? String(defaultMinimum);
  return options;
}

function defaultIO(platform, env, cwd) {
  return {
    isExecutable(file) {
      try {
        if (!statSync(file).isFile()) return false;
        accessSync(file, platform === 'win32' ? constants.F_OK : constants.X_OK);
        return true;
      } catch { return false; }
    },
    statfs: file => statfsSync(file, { bigint: true }),
    readFile: file => readFileSync(file),
    run: (file, args) => spawnSync(file, args, {
      cwd, env: { ...env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
      encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true
    })
  };
}

function command(io, file, args, action) {
  const result = io.run(file, args);
  if (result.error || result.status !== 0) {
    const detail = result.error?.code ? ` (${result.error.code})` : result.status === null ? ' (timeout or signal)' : ` (exit ${result.status})`;
    throw new Error(`${action} failed${detail}. Check network, credentials and command availability.`);
  }
  return result;
}

function repositoryFromOrigin(url) {
  const scp = /^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url);
  if (scp) return scp[1];
  try {
    const parsed = new URL(url);
    if (!['https:', 'ssh:', 'git:'].includes(parsed.protocol) || parsed.hostname.toLowerCase() !== 'github.com') return null;
    const repo = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
  } catch { return null; }
}

export function runPreflight({ argv = [], env = process.env, platform = process.platform, cwd = process.cwd(), io = defaultIO(platform, env, cwd) } = {}) {
  const options = parseArgs(argv, env);
  const results = [];
  let gh;
  let notes;
  let notesValid = false;
  function check(name, fn) {
    try { results.push({ name, ok: true, message: fn() }); }
    catch (error) { results.push({ name, ok: false, message: error.message }); }
  }

  check('gh', () => {
    gh = findGh({ platform, env, isExecutable: io.isExecutable });
    if (!gh) throw new Error(`gh executable not found for ${platform}; install GitHub CLI and add it to PATH.`);
    const windows = platform === 'win32';
    const paths = windows ? path.win32 : path.posix;
    const pathEntries = (envValue(env, 'PATH') || '').split(windows ? ';' : ':').filter(Boolean);
    const normalize = value => windows ? paths.normalize(value).toLowerCase() : paths.normalize(value);
    if (!pathEntries.some(dir => normalize(paths.join(dir, windows ? 'gh.exe' : 'gh')) === normalize(gh))) {
      throw new Error(`gh was found at ${gh} outside PATH; add ${paths.dirname(gh)} to PATH and repeat preflight so later gh commands can run.`);
    }
    command(io, gh, ['auth', 'status', '--active', '--hostname', 'github.com', '--no-refresh'], 'gh auth status; run gh auth login');
    const headers = command(io, gh, ['api', '--hostname', 'github.com', '--include', 'user'], 'gh API scope check').stdout || '';
    const matches = [...headers.matchAll(/^x-oauth-scopes:[ \t]*([^\r\n]*)/gim)];
    if (!matches.length) throw new Error('Cannot verify repo and workflow scopes for this token; use a classic token with both scopes or run gh auth refresh -s repo,workflow.');
    const scopes = matches.at(-1)[1].split(',').map(scope => scope.trim());
    const missing = ['repo', 'workflow'].filter(scope => !scopes.includes(scope));
    if (missing.length) throw new Error(`Missing GitHub token scopes: ${missing.join(', ')}; run gh auth refresh -s repo,workflow or replace GH_TOKEN.`);
    return `${gh}: authenticated on github.com; scopes repo and workflow verified.`;
  });

  check('disk', () => {
    if (!/^\d+$/.test(options['min-free-bytes'])) throw new Error('Minimum free bytes must be a non-negative integer (--min-free-bytes or RELEASE_PREFLIGHT_MIN_FREE_BYTES).');
    const minimum = BigInt(options['min-free-bytes']);
    let volume;
    try { volume = io.statfs(cwd); }
    catch (error) { throw new Error(`Cannot read available disk space with Node statfs for the working directory: ${error.message}. Check the filesystem and Node version.`); }
    if (typeof volume.bsize !== 'bigint' || typeof volume.bavail !== 'bigint' || volume.bsize <= 0n || volume.bavail < 0n) {
      throw new Error('Node statfs returned invalid disk availability; check filesystem support.');
    }
    const available = volume.bsize * volume.bavail;
    if (available < minimum) throw new Error(`Available disk space ${available} bytes is below ${minimum} bytes; free space or adjust the threshold.`);
    return `Available disk space ${available} bytes; minimum ${minimum} bytes.`;
  });

  check('candidate', () => {
    if (!parseReleaseTag(options.tag)) throw new Error('Invalid candidate tag; use vX.Y.Z or vX.Y.Z-beta.N.');
    if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo)) throw new Error('Repository must be owner/repo (--repo or GITHUB_REPOSITORY).');
    const origin = command(io, 'git', ['remote', 'get-url', 'origin'], 'Read git origin').stdout.trim();
    if (repositoryFromOrigin(origin)?.toLowerCase() !== options.repo.toLowerCase()) {
      throw new Error('Git origin must point to the same github.com repository as --repo/GITHUB_REPOSITORY; check the remote and repository.');
    }
    const remoteTag = command(io, 'git', ['ls-remote', '--tags', '--refs', 'origin', `refs/tags/${options.tag}`], 'Read remote tags').stdout.trim();
    if (remoteTag) throw new Error(`Candidate ${options.tag} is occupied by a remote tag; choose another candidate or inspect the existing release.`);
    if (!results.find(item => item.name === 'gh').ok) throw new Error('Cannot check release drafts until gh authentication and scopes pass.');
    const repoJson = command(io, gh, ['api', '--hostname', 'github.com', `repos/${options.repo}`], 'Check repository access for draft visibility').stdout;
    let repository;
    try { repository = JSON.parse(repoJson); } catch { throw new Error('GitHub repository response is not valid JSON; cannot verify draft visibility.'); }
    if (repository?.permissions?.push !== true) throw new Error('GitHub repository push access is not confirmed; obtain access before checking release drafts.');
    const raw = command(io, gh, ['api', '--hostname', 'github.com', '--paginate', '--slurp', `repos/${options.repo}/releases?per_page=100`], 'Read GitHub releases and drafts').stdout;
    let pages;
    try { pages = JSON.parse(raw); } catch { throw new Error('GitHub releases response is not valid JSON; retry the release lookup.'); }
    if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page) || page.some(item => typeof item?.tag_name !== 'string' || typeof item?.draft !== 'boolean'))) {
      throw new Error('GitHub releases response is incomplete; cannot verify drafts.');
    }
    const release = pages.flat().find(item => item.tag_name === options.tag);
    if (release) throw new Error(`Candidate ${options.tag} is occupied by a ${release.draft ? 'draft' : 'published release'}; choose another candidate or inspect it.`);
    return `${options.tag} is unoccupied by remote tag or visible GitHub release/draft in ${options.repo}.`;
  });

  check('notes', () => {
    if (!/^[a-f\d]{64}$/i.test(options['notes-sha256'])) throw new Error('Expected release notes SHA-256 must be 64 hexadecimal characters.');
    try { notes = io.readFile(options.notes); }
    catch (error) { throw new Error(`Cannot read release notes file: ${error.message}. Supply an existing --notes file.`); }
    const actual = createHash('sha256').update(notes).digest('hex');
    if (actual !== options['notes-sha256'].toLowerCase()) throw new Error(`Release notes SHA-256 mismatch: got ${actual}; verify the file and expected hash.`);
    notesValid = true;
    return `Release notes SHA-256 matches ${actual}.`;
  });

  check('payload', () => {
    let payload;
    try { payload = JSON.parse(io.readFile(options.payload).toString('utf8')); }
    catch (error) { throw new Error(`Cannot read JSON payload: ${error.message}. Supply an existing --payload file.`); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Workflow payload must be a JSON object.');
    for (const key of booleanInputs) {
      if (payload[key] !== 'true' && payload[key] !== 'false') throw new Error(`${key} must be the JSON string "true" or "false" for gh workflow run --json.`);
    }
    for (const [key, value] of Object.entries(payload)) {
      if (typeof value !== 'string') throw new Error(`${key} must be a JSON string for gh workflow run --json.`);
    }
    if (payload.release_tag !== options.tag) throw new Error('release_tag must equal the candidate --tag.');
    if (!/^[a-f\d]{40}$/.test(payload.release_commit || '')) throw new Error('release_commit must be a complete 40-character commit SHA.');
    if (!notesValid || typeof payload.release_notes !== 'string' || !payload.release_notes.trim() || payload.release_notes !== notes.toString('utf8')) {
      throw new Error('release_notes must exactly match the verified non-empty release notes file.');
    }
    const channel = parseReleaseTag(options.tag)?.beta === null ? 'stable' : 'beta';
    if ((payload.release_channel ?? 'beta') !== channel) throw new Error(`release_channel must be ${channel} for ${options.tag}.`);
    if (payload.quality_only !== 'false' || payload.signed_release !== 'true' || payload.publish_release !== 'true') {
      throw new Error('For publication set quality_only="false", signed_release="true" and publish_release="true".');
    }
    return `Workflow JSON values are strings; release_tag, release_commit and release_notes verified.`;
  });

  check('git', () => {
    const branch = command(io, 'git', ['branch', '--show-current'], 'Read current branch').stdout.trim();
    const dirty = command(io, 'git', ['status', '--porcelain=v1', '--untracked-files=all'], 'Read git status').stdout.trim();
    const remote = command(io, 'git', ['ls-remote', '--heads', 'origin', 'refs/heads/dev'], 'Read origin/dev').stdout.trim();
    const remoteMatch = /^([a-f\d]{40,64})\s+refs\/heads\/dev$/i.exec(remote);
    if (!remoteMatch) throw new Error('Cannot determine remote origin/dev SHA; check the remote branch.');
    const tracking = command(io, 'git', ['rev-parse', '--verify', 'refs/remotes/origin/dev'], 'Read local origin/dev tracking ref; run git fetch origin dev').stdout.trim();
    const counts = command(io, 'git', ['rev-list', '--left-right', '--count', 'refs/remotes/origin/dev...refs/heads/dev'], 'Compare dev with origin/dev').stdout.trim();
    const match = /^(\d+)\s+(\d+)$/.exec(counts);
    if (!match) throw new Error('Cannot determine dev ahead/behind counts; check branch history.');
    const summary = `dev vs origin/dev: ahead ${match[2]}, behind ${match[1]}.`;
    if (branch !== 'dev') throw new Error(`${summary} Current branch is ${branch || 'detached'}; switch to dev.`);
    if (dirty) throw new Error(`${summary} Working tree is dirty; commit or otherwise resolve changes before release.`);
    if (tracking !== remoteMatch[1]) throw new Error(`${summary} origin/dev tracking ref is stale; run git fetch origin dev and repeat preflight.`);
    if (match[1] !== '0') throw new Error(`${summary} dev is behind; reconcile with origin/dev before release.`);
    return `${summary} Current dev working tree is clean and origin/dev is current.`;
  });

  return { ok: results.every(item => item.ok), results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runPreflight({ argv: process.argv.slice(2) });
    for (const item of result.results) console.log(`${item.ok ? 'OK' : 'FAIL'} [${item.name}] ${item.message}`);
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(`FAIL [arguments] ${error.message}`);
    process.exitCode = 1;
  }
}
