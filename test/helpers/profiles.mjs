import fs from 'node:fs';
import path from 'node:path';

/** Broad source scans and implementation-text guards belong in an explicit audit. */
const AUDITS = new Set([
  'agent-execution-boundaries.mjs',
  'catalog-public-surface.mjs', 'composer-material-css.mjs', 'composer-overlay.mjs',
  'css-syntax.mjs', 'design-lint.mjs', 'glass-surfaces-css.mjs', 'i18n-coverage.mjs',
  'jump-bottom-hover-css.mjs', 'main-cjs-externals.mjs', 'memory-overview-css.mjs',
  'motion-skeleton-css.mjs', 'packaging-file-filters.mjs', 'renderer-safe-shared.mjs', 'renderer-use-effect-boundary.mjs',
  'service-source-layout.mjs', 'source-cycles.mjs', 'sessions-slide-css.mjs', 'settings-css.mjs', 'surface-parity.mjs',
  'test-hygiene.mjs', 'impact-select.mjs', 'theme-del-keyboard-css.mjs', 'updater-notify-wiring.mjs'
]);

export const SMOKE_TESTS = [
  'run-scope.mjs', 'test-policy.mjs', 'gate-plan.mjs',
  'chat-time.mjs', 'board-status.mjs',
  'ws-protocol.mjs', 'declaration-trust.mjs', 'gui-worker-policy.mjs'
];
export const SMOKE_SPECS = [
  'test/unit/confirm-dialog.spec.tsx', 'test/unit/motion-presence.spec.tsx'
];

/** Classification is visible through --list; full runs still include every offline test. */
export function testProfile(root, name) {
  const source = fs.readFileSync(path.join(root, 'test', name), 'utf8');
  if (name.endsWith('-visual.mjs') || /\bchromium\.launch\s*\(/.test(source)) return 'visual';
  if (/\b(?:execFileSync|spawnSync|spawn|execFile)\(\s*['"]git['"]|\bexecSync\(\s*[`'"]git\b/.test(source)) return 'integration';
  if (AUDITS.has(name)) return 'audit';
  return 'daily';
}

/** Classify once per analysis. Source edits can change a test's tier. */
export function testProfiles(root, files) {
  return new Map(files.map(name => [name, testProfile(root, name)]));
}

/** A configuration change requests broad coverage; the daily tier is an explicit smoke subset. */
export function dailySelection(root, allFiles, changed, selectAffected, profiles = testProfiles(root, allFiles)) {
  const daily = allFiles.filter(name => profiles.get(name) === 'daily');
  const broad = selectAffected(root, daily, changed);
  if (!broad.reason.startsWith('all')) return limitDaily(broad, changed, daily);
  const narrowChanges = changed.filter(file =>
    (file.startsWith('src/') || file.startsWith('test/')) &&
    !file.startsWith('test/helpers/') && file !== 'test/run.mjs' &&
    fs.existsSync(path.join(root, file))
  );
  const affected = selectAffected(root, daily, narrowChanges);
  const selected = new Set([...SMOKE_TESTS.filter(name => daily.includes(name)), ...affected.selected]);
  return limitDaily({ ...affected, selected: daily.filter(name => selected.has(name)), reason: `quick-smoke（${broad.reason}）`, broad: true }, changed, daily);
}

// Keep a few critical regressions even when directly edited tests fill the sample.
const offlineChecks = {
  'board-next.mjs': ['src/shared/boardNext.ts'],
  'browser-run-tool.mjs': ['src/main/agentSession/tools/catalogHostTools.ts'],
  'delivery-board.mjs': ['src/main/tasks/deliveryReturn.ts', 'src/main/tasks/deliveryRounds.ts'],
  'delivery-checks.mjs': ['src/main/tasks/deliveryReturn.ts'],
  'delivery-rounds.mjs': ['src/main/tasks/deliveryRounds.ts'],
  'delivery-gui-binding.mjs': ['src/main/tasks/deliveryRounds.ts'],
  'panel-snapshot-bridge.mjs': ['src/main/capabilities/hosts/panel.ts', 'src/shared/panelState.ts'],
  'scheduler-wake-identity.mjs': ['src/main/agent/agentScope.ts', 'src/main/agent/orchestrator/turnExecution.ts',
    'src/main/agent/providers/schedulerCatalogTool.ts', 'src/main/resumeWait/runtime.ts'],
  'session-launch-recovery.mjs': ['src/main/sessions.ts'],
  'sessions-workspace-isolation.mjs': ['src/main/sessions.ts'],
  'web-access-server-dispatch.mjs': ['src/main/ipc/accessPolicy.ts', 'src/main/webAccess/server.ts'],
  'web-api-packing.mjs': ['src/shared/agentSessionIpc.ts', 'src/shared/ipcRequests.ts', 'src/shared/webApiPacking.ts', 'src/renderer/src/webApiShim.ts']
};
const unitChecks = {
  'test/unit/extensions-ipc.spec.ts': ['src/main/ipc/extensions.ts'],
  'test/unit/node-main/turn-changes-ipc-i18n.spec.ts': ['src/main/turnChanges/ipc.ts'],
  'test/unit/node-main/turn-snapshot-retention-ipc.spec.ts': ['src/main/turnChanges/ipc.ts'],
  'test/unit/web-ipc-transport.spec.ts': [
    'src/shared/ipcRequests.ts', 'src/shared/webApiPacking.ts', 'src/preload/index.ts', 'src/renderer/src/webApiShim.ts',
    'src/main/turnChanges/ipc.ts', 'src/main/ipc/extensions.ts', 'src/main/ipc/accessPolicy.ts', 'src/main/ipc/handle.ts',
    'src/main/ipc/agentSession.ts', 'src/main/ipc/fs.ts', 'src/main/ipc/workspaces.ts', 'src/main/ipc/uiWidgets.ts',
    'src/main/webAccess/server.ts'
  ],
  'test/unit/agent-session-transport.spec.ts': ['src/preload/index.ts', 'src/shared/agentSessionIpc.ts',
    'src/shared/webApiPacking.ts', 'src/renderer/src/webApiShim.ts', 'src/main/ipc/agentSession.ts'],
  'test/unit/node-main/session-persister.spec.ts': ['src/main/sessions.ts', 'src/main/sessions/persister.ts'],
  'test/unit/node-main/gui-cold-browse.spec.ts': ['src/main/agentSession/host/eventWriteFault.ts'],
  'test/unit/agent-right-panel-control.spec.tsx': ['src/renderer/src/App.tsx', 'src/renderer/src/rightPanelState.ts', 'src/shared/panelState.ts']
};
function requiredChecks(checks, changed) {
  const paths = new Set(changed);
  return new Set(Object.keys(checks).filter(test => checks[test].some(file => paths.has(file))));
}

function limitDaily(plan, changed, daily) {
  const controlsRequired = changed.some(file => file.startsWith('src/renderer/') || file === 'test/capability-ui-controls.mjs');
  const required = requiredChecks(offlineChecks, changed);
  const self = new Set(changed.filter(file => file.startsWith('test/')).map(file => file.slice(5)));
  if (controlsRequired) required.add('capability-ui-controls.mjs');
  if (changed.some(file => file === 'docs/README.md' || /^docs\/features\/[^/]+\.md$/.test(file))) {
    required.add('docs-feature-index.mjs');
  }
  for (const name of required) {
    if (daily.includes(name) && !plan.selected.includes(name)) plan.selected.push(name);
    self.add(name);
  }
  const matched = new Set(plan.matched);
  const direct = new Set(plan.directMatches);
  const rank = name => {
    if (self.has(name)) return 0;
    if (plan.broad && SMOKE_TESTS.includes(name)) return 1;
    if (direct.has(name)) return 2;
    if (matched.has(name)) return 3;
    return SMOKE_TESTS.includes(name) ? 4 : 5;
  };
  const ranked = [...plan.selected].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  // Modified tests always run. Remaining related coverage is a bounded daily sample.
  const selected = ranked.slice(0, Math.max(16, ranked.filter(name => self.has(name)).length));
  return { ...plan, selected, required: selected.filter(name => required.has(name)), deferredRelated: ranked.filter(name => !selected.includes(name)) };
}

export function dailyUnitPlan(root, changed, plan) {
  const required = requiredChecks(unitChecks, changed);
  if (plan.mode === 'none') return required.size ? { mode: 'files', files: [...required] } : plan;
  const direct = new Set(changed.filter(file => /test\/unit\/.*\.spec\.tsx?$/.test(file)));
  const basenames = changed.filter(file => file.startsWith('src/')).map(file => path.basename(file).replace(/\.tsx?$/, ''));
  const specificNames = basenames.filter(name => !['types', 'index', 'config', 'internal', 'setup'].includes(name));
  const scores = new Map();
  const candidates = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.spec\.tsx?$/.test(entry.name)) {
        const relative = path.relative(root, file).replace(/\\/g, '/');
        const source = fs.readFileSync(file, 'utf8');
        scores.set(relative, specificNames.filter(name => source.includes(name)).length);
        if (required.has(relative) || direct.has(relative) || SMOKE_SPECS.includes(relative) || plan.files?.includes(relative) || basenames.some(name => source.includes(name))) {
          candidates.push(relative);
        }
      }
    }
  };
  walk(path.join(root, 'test/unit'));
  const rank = file => direct.has(file) || required.has(file) ? 0 :
    SMOKE_SPECS.includes(file) ? 1 : plan.files?.includes(file) ? 2 : 3;
  candidates.sort((a, b) => rank(a) - rank(b) || (scores.get(b) - scores.get(a)) || a.localeCompare(b));
  const files = candidates.slice(0, Math.max(6, direct.size, candidates.filter(file => rank(file) === 0).length));
  return { mode: 'files', files };
}

/** Counts describe the plan, never an assertion that a test ran or passed. */
export function dailyReport(changed, offline, files, specs) {
  const edited = new Set(changed);
  const deferred = new Set(offline.deferredRelated);
  const required = requiredChecks(unitChecks, changed);
  const critical = [...offline.required, ...specs.filter(file => required.has(file))];
  const e2e = changed.filter(file => /^test\/e2e\/.+\.spec\.ts$/.test(file));
  const lines = [
    '### Desktop test selection (plan only)',
    '',
    `- Offline: ${files.length} selected. Edited files: ${files.filter(file => edited.has('test/' + file)).length}.`,
    `- Deferred daily candidates: ${deferred.size}, including ${(offline.matched ?? []).filter(file => deferred.has(file)).length} dependency matches.`,
    `- Vitest: ${specs.length} selected, including ${specs.filter(file => edited.has(file)).length} edited specs.`,
    `- Required regressions: ${critical.join(', ') || 'none'}.`,
    `- Changed E2E paths (including deletions): ${e2e.length}. Electron E2E requires separate validation.`
  ];
  // Only render ordinary repository paths. Do not interpolate arbitrary Git filenames into Markdown.
  for (const file of e2e.filter(file => /^[a-zA-Z0-9_./-]+$/.test(file)).slice(0, 30)) lines.push('  - ' + file);
  return lines.join('\n') + '\n';
}
