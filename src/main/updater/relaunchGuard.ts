/**
 * 「重启更新」的落地保障：状态标记 + 看门狗子进程。
 *
 * NSIS 静默安装会在应用退出后接管，应用侧不再有任何日志；模板里的
 * `StdUtils.ExecShellAsUser` 返回码也被丢弃，所以「窗口消失 → 没起来 → 不知道发生了什么」
 * 无法从应用日志判断。这里把三条信息补齐：
 * - install-pending.json：本次安装的 from/to 版本与安装包路径（下次启动据此判定成功/未完成）
 * - logs/updater-install.log：看门狗时间线（应用退出、安装器出现/结束、新实例拉起）
 * - install-outcome.json：看门狗最终结论（拉起成功 / 反复起不来）
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { app } from 'electron';
import { toUnpackedAsarPath } from '../asarPaths';
import type { InstallWatchPlan } from './watchdog';

export interface InstallPending {
  fromVersion: string;
  toVersion: string;
  installerPath?: string;
  at: number;
}

export interface InstallOutcome {
  outcome: string;
  detail: string;
  fromVersion: string;
  toVersion: string;
  at: number;
}

function updaterDir(): string {
  return path.join(app.getPath('userData'), 'updater');
}

/** 看门狗写入、主进程日志引用的同一条时间线。 */
export function updaterInstallLogPath(): string {
  return path.join(app.getPath('userData'), 'logs', 'updater-install.log');
}

function pendingPath(): string {
  return path.join(updaterDir(), 'install-pending.json');
}

function outcomePath(): string {
  return path.join(updaterDir(), 'install-outcome.json');
}

/** esbuild 产出物与主进程同目录（out/main），打包后必须走 app.asar.unpacked。 */
export function watchdogScriptPath(): string {
  return toUnpackedAsarPath(path.join(__dirname, 'updaterWatchdog.cjs'));
}

function writeJson(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
  } catch (error) {
    console.error('[updater] could not write', file, error);
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeInstallPending(pending: InstallPending): void {
  writeJson(pendingPath(), pending);
}

export function readInstallPending(): InstallPending | null {
  return readJson<InstallPending>(pendingPath());
}

export function readInstallOutcome(): InstallOutcome | null {
  return readJson<InstallOutcome>(outcomePath());
}

/** 安装结论只播报一次：读完即清（pending 与 outcome 一起收口）。 */
export function clearInstallMarkers(): void {
  for (const file of [pendingPath(), outcomePath()]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* 清理失败不影响启动 */
    }
  }
}

/**
 * 安装触发前的最后一步：拉起看门狗。必须在 quitAndInstall 之前调用。
 * 子进程用 app 自身的 exe + ELECTRON_RUN_AS_NODE 运行（安装环境没有独立 node）。
 */
export function armRelaunchWatchdog(installerPath: string, info: { fromVersion: string; toVersion: string }): boolean {
  if (process.platform !== 'win32') return false;
  const script = watchdogScriptPath();
  if (!fs.existsSync(script)) {
    console.error('[updater] relaunch watchdog missing:', script);
    return false;
  }
  const statePath = path.join(updaterDir(), 'install-watch.json');
  const plan: InstallWatchPlan = {
    appExe: process.execPath,
    appPid: process.pid,
    installerPath,
    fromVersion: info.fromVersion,
    toVersion: info.toVersion,
    triggeredAt: Date.now(),
    logFile: updaterInstallLogPath(),
    outcomeFile: outcomePath()
  };
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(plan, null, 2));
    const child = spawn(process.execPath, [script, statePath, 'quitAndInstall'], {
      cwd: app.getPath('userData'),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.on('error', error => console.error('[updater] relaunch watchdog failed to start:', error));
    child.unref();
    console.log('[updater] relaunch watchdog armed:', script, 'installer:', installerPath);
    return true;
  } catch (error) {
    console.error('[updater] could not arm relaunch watchdog:', error);
    return false;
  }
}