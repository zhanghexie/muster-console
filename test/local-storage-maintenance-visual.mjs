/** Real Chromium verification of the Other data review and queued state. */
import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/local-storage-settings.tsx',
  '--scenario', 'test/fixtures/local-storage-maintenance-scenario.mjs',
  '--out', '.tmp/ui-captures/local-storage-maintenance',
  '--themes', 'dark,light', '--widths', '1100,390', '--height', '640',
  '--styles', 'base,dialogs,settings,float,responsive', '--target', '.local-storage', '--show-scrollbars'
]);
