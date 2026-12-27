import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/chat-reply-readability.tsx',
  '--scenario', 'test/fixtures/chat-reply-readability-scenario.mjs',
  '--target', '.turn-fold',
  '--out', '.tmp/ui-captures/chat-reply-readability',
  '--themes', 'dark,light', '--widths', '1040,390', '--height', '1300', '--strict'
]);
