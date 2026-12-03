import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/background-tasks-panel.tsx',
  '--scenario', 'test/fixtures/background-tasks-panel-scenario.mjs',
  '--styles', 'base,float,left,terminal,agent-chat,markdown,chat',
  '--target', '.chat-input-shell',
  '--out', '.tmp/ui-captures/background-tasks-panel',
  '--themes', 'dark,light', '--widths', '860,520,390', '--height', '640'
]);
