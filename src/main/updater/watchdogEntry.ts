/**
 * 看门狗子进程入口（esbuild → out/main/updaterWatchdog.cjs，见 electron.vite.config.ts）。
 * 由主进程用 `ELECTRON_RUN_AS_NODE=1 <app exe> <this file> <state.json> <trigger>` 拉起：
 * 应用退出后仍要活着，因此这里不能碰任何 Electron API（纯 Node）。
 */
import { runWatchdogMain } from './watchdog';

void runWatchdogMain(process.argv.slice(2)).then(code => {
  process.exitCode = code;
});