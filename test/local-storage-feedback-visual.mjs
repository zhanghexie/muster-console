/** Compact cleanup feedback and failure disclosure in the production storage pane. */
import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/local-storage-settings.tsx',
  '--scenario', 'test/fixtures/local-storage-feedback-scenario.mjs',
  '--out', '.tmp/ui-captures/local-storage-feedback',
  '--themes', 'dark,light', '--widths', '1100,390', '--height', '640',
  '--styles', 'base,dialogs,settings,float,responsive', '--target', '.local-storage'
]);
