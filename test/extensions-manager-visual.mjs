import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/extensions-manager.tsx',
  '--scenario', 'test/fixtures/extensions-manager-scenario.mjs',
  '--out', '.tmp/ui-captures/extensions-manager',
  '--themes', 'light,dark', '--widths', '780,390',
  '--styles', 'base,ext,tasks', '--target', '.ext-extension-manager'
]);
