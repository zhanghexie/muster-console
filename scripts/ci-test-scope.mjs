import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const all = ['desktop', 'mobile', 'signaling'];
const sharedDesktopMobile = [
  'build/icon.png',
  'src/shared/cjkMarkdownEmphasis.ts',
  'src/shared/markdownMathGuard.ts',
  'src/shared/workspaceIcons.ts'
];
const testInfrastructure = [
  '.npmrc',
  '.github/workflows/release-quality.yml',
  'scripts/ci-test-scope.mjs',
  'scripts/ci-test-scope.test.mjs'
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

export function selectCiTestScope({ eventName, event, head, cwd }) {
  if (eventName === 'workflow_dispatch') {
    const inputs = event.inputs ?? {};
    if (inputs.quality_only === 'true') return scopeOutputs(all);
    return scopeOutputs(inputs.desktop_only === 'true' ? ['desktop'] : ['desktop', 'mobile']);
  }

  const base = eventName === 'pull_request' ? event.pull_request?.base?.sha : event.before;
  if (!/^[0-9a-f]{40}$/i.test(base ?? '') || /^0+$/.test(base)) return scopeOutputs(all);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const scope = selectCiTestScope({
    eventName: process.env.GITHUB_EVENT_NAME,
    event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    head: process.env.GITHUB_SHA,
    cwd: process.cwd()
  });
  const outputs = Object.entries(scope).map(([name, value]) => `${name}=${value}`).join('\n') + '\n';
  appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  process.stdout.write(outputs);
}
