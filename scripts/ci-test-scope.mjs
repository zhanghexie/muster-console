import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const all = ['desktop', 'mobile', 'signaling'];
const desktopPlatforms = ['windows', 'macos', 'linux'];
const commitSha = /^[0-9a-f]{40}$/;
const sharedDesktopMobile = [
  'build/icon.png',
  'src/shared/cjkMarkdownEmphasis.ts',
  'src/shared/markdownMathGuard.ts',
  'src/shared/workspaceIcons.ts'
];
const testInfrastructure = [
  '.npmrc',
  '.github/workflows/release-desktop-target.yml',
  '.github/workflows/release-quality.yml',
  'scripts/ci-test-scope.mjs',
  'scripts/ci-test-scope.test.mjs',
  'scripts/github-release-api.mjs',
  'scripts/release-build-retry.mjs'
];

export function testScopesForPath(file) {
  if (file.startsWith('docs/') || file.startsWith('.tmp/') || file.startsWith('.muster/') ||
      (file.endsWith('.md') && !file.startsWith('src/') && !file.startsWith('resources/'))) return [];
  if (file.startsWith('packages/mobile-protocol/') || testInfrastructure.includes(file)) return all;
  if (file.startsWith('apps/mobile/')) return ['mobile'];
  if (file.startsWith('apps/mobile-signaling/')) return ['signaling'];
  if (file.startsWith('src/renderer/src/assets/workspaces/') || sharedDesktopMobile.includes(file)) {
    return ['desktop', 'mobile'];
  }
  // Root tooling, tests, and unfamiliar paths belong to the desktop suite by default.
  return ['desktop'];
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function pathsChangedBetween(cwd, base, head) {
  // Report both paths on moves so taking a file out of either product still tests it.
  return git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, head, '--']).split('\0').filter(Boolean);
}

function scopeOutputs(scopes, base = '') {
  return {
    ...Object.fromEntries(all.map(scope => [scope, scopes.includes(scope)])),
    test_base: base
  };
}

export function selectCiTestScope({ eventName, event, head, cwd, manualBase = '' }) {
  if (eventName === 'workflow_dispatch') {
    const inputs = event.inputs ?? {};
    if (inputs.quality_only === 'true') return scopeOutputs(all, manualBase);
    if (inputs.desktop_only === 'true') return scopeOutputs(['desktop'], manualBase);
    const scopes = ['desktop', 'mobile'];
    if (manualBase && pathsChangedBetween(cwd, manualBase, head).some(file => testScopesForPath(file).includes('signaling'))) {
      scopes.push('signaling');
    }
    return scopeOutputs(scopes, manualBase);
  }

  const base = eventName === 'pull_request' ? event.pull_request?.base?.sha : event.before;
  if (!commitSha.test(base ?? '') || /^0+$/.test(base)) return scopeOutputs(all);
  try {
    // Pull request runs check out the synthetic merge, so the effective delta starts at its base parent.
    const files = pathsChangedBetween(cwd, base, head);
    return scopeOutputs(files.flatMap(testScopesForPath), base);
  } catch (error) {
    if (error.status !== 128) throw error;
    // A force-push can leave the old SHA out of the checkout despite fetching all current history.
    console.warn('Comparison base unavailable. Running checks for all targets.');
    return scopeOutputs(all);
  }
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args).trim();
  } catch (error) {
    if (error.status !== 1 && error.status !== 128) throw error;
    return undefined;
  }
}

async function verifiedPush({ github, repository, head, cwd, event }, pause) {
  const run = (await github.mainPushRuns(head)).find(item =>
    item.event === 'push' && item.head_branch === 'main' && item.head_sha === head &&
    item.path?.split('@')[0] === '.github/workflows/release-quality.yml' &&
    item.head_repository?.full_name === repository && Number.isSafeInteger(item.id)
  );
  if (!run) return undefined;

  const waitingFor = new Set(['quality / changed paths', ...desktopPlatforms.map(name => `quality / ${name}`)]);
  if (event.inputs?.desktop_only !== 'true') {
    waitingFor.add('quality / mobile');
    waitingFor.add('quality / mobile signaling');
  }
  const belongsToPush = job => job.run_id === run.id && job.head_sha === head;
  let jobs = await github.latestRunJobs(run.id);
  for (let poll = 0; poll < 16 && jobs.some(job =>
    belongsToPush(job) && waitingFor.has(job.name) && job.status !== 'completed'
  ); poll++) {
    if (poll === 0) console.log(`Waiting up to four minutes for quality jobs in main run ${run.id}.`);
    await pause(15_000);
    jobs = await github.latestRunJobs(run.id);
  }
  const completed = jobs.filter(job =>
    belongsToPush(job) && job.status === 'completed' && job.conclusion === 'success');
  const scope = completed.find(job => job.name === 'quality / changed paths');
  // This named step is part of the push workflow's record of the tested diff.
  const base = scope?.steps?.find(step => step.conclusion === 'success' &&
    /^Test scope selection \([0-9a-f]{40}\)$/.test(step.name))?.name.slice(-41, -1);
  if (!base || base === head || tryGit(cwd, ['merge-base', base, head]) !== base) return undefined;
  return { base, runId: run.id, passed: new Set(completed.map(job => job.name)) };
}

async function manualComparisonBase({ github, ref, head, cwd }) {
  if (ref === 'refs/heads/main') {
    const { compareReleaseTags, parseReleaseTag } = await import('./release-version.mjs');
    const published = (await github.releases())
      .filter(release => release.draft === false)
      .map(release => parseReleaseTag(release.tag_name))
      .filter(Boolean)
      .sort(compareReleaseTags)
      .reverse();
    for (const { tag } of published) {
      const commit = tryGit(cwd, ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);
      if (commit && commit !== head && tryGit(cwd, ['merge-base', commit, head]) === commit) return commit;
    }
  } else {
    for (const branch of ['dev', 'main']) {
      const base = tryGit(cwd, ['merge-base', `refs/remotes/origin/${branch}`, head]);
      if (base && base !== head) return base;
    }
  }
  return tryGit(cwd, ['rev-parse', '--verify', `${head}^1`]) ?? '';
}

export async function planCiChecks(context, github, pause = delay) {
  const reusePush = context.eventName === 'workflow_dispatch' && context.ref === 'refs/heads/main' &&
    context.event.inputs?.quality_only !== 'true';
  const previous = reusePush ? await verifiedPush({ ...context, github }, pause) : undefined;
  const manualBase = context.eventName === 'workflow_dispatch'
    ? previous?.base ?? await manualComparisonBase({ ...context, github })
    : undefined;
  const scope = selectCiTestScope({ ...context, manualBase });
  const passed = previous?.passed ?? new Set();
  const desktop = scope.desktop ? desktopPlatforms.filter(platform => !passed.has(`quality / ${platform}`)) : [];
  const mobile = scope.mobile && !passed.has('quality / mobile');
  const signaling = scope.signaling && !passed.has('quality / mobile signaling');
  return {
    desktop: desktop.length > 0, desktop_matrix: JSON.stringify(desktop), mobile, signaling,
    test_base: scope.test_base, main_ci_run: previous?.runId ?? ''
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  let github;
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_REF === 'refs/heads/main') {
    const { githubReleaseApi } = await import('./github-release-api.mjs');
    github = githubReleaseApi(env.GITHUB_REPOSITORY, env.GH_TOKEN);
  }
  const scope = await planCiChecks({
    eventName: env.GITHUB_EVENT_NAME,
    event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    head: env.GITHUB_SHA,
    ref: env.GITHUB_REF,
    repository: env.GITHUB_REPOSITORY,
    cwd: process.cwd()
  }, github);
  const outputs = Object.entries(scope).map(([name, value]) => `${name}=${value}`).join('\n') + '\n';
  appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  process.stdout.write(outputs);
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_STEP_SUMMARY) {
    const desktop = JSON.parse(scope.desktop_matrix).join(', ') || 'none';
    const summary = [
      '### Release quality checks', '',
      '| Check | Selected |', '| --- | --- |',
      `| Commit | ${env.GITHUB_SHA} |`,
      `| Comparison base | ${scope.test_base || 'Initial commit smoke checks'} |`,
      `| Main CI evidence | ${scope.main_ci_run
        ? `[Run ${scope.main_ci_run}](https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${scope.main_ci_run})`
        : 'Current run'} |`,
      `| Desktop jobs in this run | ${desktop} |`,
      `| Mobile job in this run | ${scope.mobile ? 'yes' : 'no'} |`,
      `| Signaling job in this run | ${scope.signaling ? 'yes' : 'no'} |`, ''
    ];
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join('\n'));
  }
}
