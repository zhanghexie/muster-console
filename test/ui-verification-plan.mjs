import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { presets, suggest } from '../.agents/skills/ui-verification/scripts/scenarios.mjs';
import { checked, root, newOutput } from '../.agents/skills/ui-verification/scripts/paths.mjs';

const plan = suggest([
  'src/renderer/AgentComposer.tsx',
  'src\\renderer\\CustomSelect.tsx',
  'motion.tsx',
  'ComposerEditable.tsx',
  'keyboard-focus.css',
  'Tooltip.tsx',
  'thinking.tsx',
  'Markdown.tsx',
  'terminal.css',
  'leftPanel.tsx',
  'BgTasks.tsx',
  'unmatched.fixture'
]);
assert.deepEqual(plan.unmatched, ['unmatched.fixture']);
assert.deepEqual(new Set(plan.presets), new Set(Object.keys(presets)));
assert.equal(plan.presets.filter((p) => p === 'composer').length, 1);
assert.ok(plan.unit.includes('test/unit/custom-select-native.spec.tsx'));
for (const file of [...plan.unit, ...plan.visual, ...plan.e2e])
  assert.ok(fs.statSync(path.join(root, file)).isFile(), file);
for (const { fixture, scenario } of Object.values(presets)) {
  for (const file of [fixture, scenario]) assert.ok(fs.statSync(await checked(file)).isFile());
}
await assert.rejects(checked(path.join(root, 'src'), true), /\.tmp/);
await assert.rejects(checked(path.join(root, '..', 'outside.tsx')), /repo/);
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const base = fs.mkdtempSync(path.join(root, '.tmp', 'ui-paths-'));
try {
  const first = await newOutput(base);
  fs.writeFileSync(path.join(first, 'manifest.json'), 'evidence');
  const second = await newOutput(base);
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(path.join(first, 'manifest.json'), 'utf8'), 'evidence');
  const link = path.join(base, 'link');
  fs.symlinkSync(second, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(newOutput(path.join(link, 'child')), /Symlinks/);
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
console.log('UI verification: targeted scenario hints, fixture paths and evidence isolation passed');
