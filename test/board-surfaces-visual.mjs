/** Production GlobalBoard and theme resolver; mocked IPC, no private app data. */
import { runComponentCapture } from './helpers/run-component-capture.mjs';

await runComponentCapture([
  '--fixture', 'test/fixtures/board-surfaces/fixture.tsx',
  '--scenario', 'test/fixtures/board-surfaces/scenario.mjs',
  '--styles', 'base,chrome,tasks,board,chat,markdown,float,agent-chat,side,left,split,responsive,material',
  '--target', '.app-shell', '--themes', 'light,dark', '--widths', '1920,780',
  '--height', '960', '--out', '.tmp/ui-captures/board-surfaces'
], { timeoutMs: 55_000 });
