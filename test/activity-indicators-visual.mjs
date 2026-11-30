/** Real Chromium checks for conversation activity indicators and reduced motion. */
import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/activity-indicators.tsx',
  '--scenario', 'test/fixtures/activity-indicators-scenario.mjs',
  '--out', '.tmp/ui-captures/activity-indicators-regression',
  '--themes', 'light,dark', '--widths', '780,390',
  '--styles', 'base,chat,markdown,agent-chat,float', '--target', 'main'
]);
