import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/mobile-pairing-qr.tsx',
  '--scenario', 'test/fixtures/mobile-pairing-qr-scenario.mjs',
  '--target', '[data-settings-item="mobile-remote"]',
  '--styles', 'base,dialogs,settings,keyboard-focus',
  '--themes', 'light,dark', '--widths', '780,390', '--height', '610',
  '--font', 'system-ui', '--allow-fallback-font',
  '--out', '.tmp/ui-captures/mobile-pairing-short-code'
]);
