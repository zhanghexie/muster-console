import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/markdown-code-block.tsx',
  '--scenario', 'test/fixtures/markdown-code-block-scenario.mjs',
  '--styles', 'base,float,agent-chat,markdown,chat',
  '--target', '.md-body.chat-text',
  '--out', '.tmp/ui-captures/markdown-code-block',
  '--themes', 'dark,light', '--widths', '820,390', '--height', '590'
]);
