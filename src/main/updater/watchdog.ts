/**
 * 更新重启看门狗（独立 Node 子进程，不依赖 Electron）。
 *
 * 背景：Windows NSIS 的「重启更新」链路全部在应用进程之外完成——
 * `quitAndInstall(true, true)` 让应用退出，再由安装器以 `--updated /S --force-run`
 * 静默安装并拉起新实例。应用一退出就再没有任何日志，安装器侧
 * `StdUtils.ExecShellAsUser` 的返回码也被模板丢弃，于是 2026-11-30 出现了
 * 「窗口直接消失、5 分钟后才回来、无法判断是否在更新」的盲区。
 *
 * 因此安装触发前先拉起本看门狗（`ELECTRON_RUN_AS_NODE` + app exe），由它：
 * 1) 记录应用退出、安装器出现/消失、新实例拉起的时间线到 logs/updater-install.log；
 * 2) 安装器结束后新实例没起来时，自己拉起安装版（不依赖 NSIS 的 `--force-run`）；
 * 3) 仍然起不来就写结果标记并弹系统提示，避免「静默失败」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export interface InstallWatchPlan {
  /** 安装版可执行文件（process.execPath） */
  appExe: string;
  /** 原进程 pid：先等它退出，否则第一轮就会把「自己」判成新实例 */
  appPid: number;
  /** 已下载的更新安装包 */
  installerPath: string;
  fromVersion: string;
  toVersion: string;
  /** 触发安装的时间戳（ms） */
  triggeredAt: number;
  /** 看门狗时间线日志 */
  logFile: string;
  /** 看门狗结果标记（下次启动由应用读取） */
  outcomeFile: string;
}

export type WatchOutcome =
  /** 看门狗自己拉起了新实例 */
  | 'relaunched'
  /** 应用已在运行（安装器的 --force-run 或用户手动启动） */
  | 'app-running'
  /** 安装器从未出现（spawn 失败/立刻中止），只做了重启 */
  | 'installer-missing'
  /** 安装器结束但新实例反复起不来 */
  | 'relaunch-failed'
  /** 超时：安装器长时间未结束 */
  | 'timeout';

export interface WatchResult {
  outcome: WatchOutcome;
  detail: string;
}

export interface WatchDeps {
  /** 原进程是否还活着（按 pid） */
  isProcessAlive(pid: number): boolean;
  /** 是否有可执行文件名为 exeName 的进程在跑 */
  isRunning(exeName: string): boolean;
  /** 启动安装版，返回 spawn 是否成功 */
  launch(exePath: string): boolean;
  /** 需要用户感知的失败提示（系统弹窗） */
  notify(text: string): void;
  log(event: string, data?: Record<string, unknown>): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface WatchTiming {
  /** 等原进程退出的上限 */
  appExitGraceMs: number;
  /** 拉起后等安装器出现/结束的轮询间隔 */
  pollMs: number;
  /** 安装器从 spawn 到可见的宽限：超出仍未出现即认为没启动 */
  installerStartGraceMs: number;
  /**
   * 安装器结束后的交接宽限：NSIS 的 `--force-run` 会用 ExecShellAsUser 拉起新实例，
   * 进程出现比安装器退出晚几秒。不留这段宽限，看门狗会与它同时拉起，
   * 后到的一方撞单实例锁并弹出「已在运行」错误框。
   */
  handoffGraceMs: number;
  /** 整条链路的预算 */
  budgetMs: number;
  /** 拉起新实例的尝试次数 */
  relaunchAttempts: number;
  /** 每次拉起后等新进程可见的验证时间 */
  relaunchVerifyMs: number;
}

export const DEFAULT_TIMING: WatchTiming = {
  appExitGraceMs: 60_000,
  pollMs: 2_000,
  installerStartGraceMs: 90_000,
  handoffGraceMs: 20_000,
  budgetMs: 10 * 60_000,
  relaunchAttempts: 3,
  relaunchVerifyMs: 20_000
};

export function exeName(file: string): string {
  return path.basename(file);
}

/**
 * 时间线状态机。所有时间/进程/启动能力都由 deps 注入，便于纯逻辑单测。
 * 契约：先等原应用退出（否则「应用在跑」永远成立），再盯安装器；
 * 安装器结束（或根本没出现）而应用不在跑 → 自己拉起。
 */
export async function watchInstall(
  plan: InstallWatchPlan,
  deps: WatchDeps,
  timing: Partial<WatchTiming> = {}
): Promise<WatchResult> {
  const t: WatchTiming = { ...DEFAULT_TIMING, ...timing };
  const startedAt = deps.now();
  const appName = exeName(plan.appExe);
  const installerName = exeName(plan.installerPath);
  deps.log('watch-start', {
    appExe: plan.appExe,
    installer: installerName,
    from: plan.fromVersion,
    to: plan.toVersion,
    sinceTriggerMs: plan.triggeredAt ? startedAt - plan.triggeredAt : null
  });

  // 1) 原应用必须先退出：quitAndInstall 之后进程还会存活一小段时间。
  let installerSeen = false;
  let installerGone = false;
  let relaunched = false;
  let handoffDeadline = 0;
  const exitDeadline = startedAt + t.appExitGraceMs;
  while (deps.isProcessAlive(plan.appPid)) {
    if (deps.now() >= exitDeadline) {
      // 退出很慢本身就是现象（NSIS 会 taskkill 再退出），记录但不阻断。
      deps.log('app-exit-timeout', { elapsedMs: deps.now() - startedAt });
      break;
    }
    await deps.sleep(Math.min(t.pollMs, 500));
  }
  if (!deps.isProcessAlive(plan.appPid)) deps.log('app-exited', { elapsedMs: deps.now() - startedAt });

  // 2) 盯安装器 + 新实例。
  for (;;) {
    const now = deps.now();
    if (deps.isRunning(appName)) {
      const detail = relaunched ? 'app relaunched by watchdog' : 'app already running';
      if (!relaunched) deps.log('app-running', { installerSeen, installerGone, elapsedMs: now - startedAt });
      else deps.log('relaunch-ok', { elapsedMs: now - startedAt });
      return { outcome: relaunched ? 'relaunched' : 'app-running', detail };
    }
    if (now - startedAt >= t.budgetMs) {
      deps.log('watch-timeout', { elapsedMs: now - startedAt, installerSeen, installerGone });
      return { outcome: 'timeout', detail: `gave up after ${Math.round((now - startedAt) / 1000)}s` };
    }
    if (deps.isRunning(installerName)) {
      if (!installerSeen) deps.log('installer-started', { elapsedMs: now - startedAt });
      installerSeen = true;
      await deps.sleep(t.pollMs);
      continue;
    }
    if (installerSeen) {
      if (!installerGone) {
        deps.log('installer-finished', { elapsedMs: now - startedAt });
        handoffDeadline = now + t.handoffGraceMs;
      }
      installerGone = true;
    } else if (now - startedAt < t.installerStartGraceMs) {
      // spawn 到进程可见之间可能有 UAC/自解压延迟，先等。
      await deps.sleep(t.pollMs);
      continue;
    }
    // 安装器刚结束：先给 NSIS 的 --force-run 留几秒交接时间，再自己拉起。
    if (installerGone && now < handoffDeadline) {
      await deps.sleep(t.pollMs);
      continue;
    }

    // 3) 安装器已结束（或压根没起来）而应用不在跑 → 主动拉起。
    if (!installerSeen) deps.log('installer-missing', { elapsedMs: now - startedAt });
    for (let attempt = 1; attempt <= t.relaunchAttempts; attempt += 1) {
      const ok = deps.launch(plan.appExe);
      deps.log('relaunch-attempt', { attempt, spawned: ok, elapsedMs: deps.now() - startedAt });
      const verifyDeadline = deps.now() + t.relaunchVerifyMs;
      while (deps.now() < verifyDeadline) {
        await deps.sleep(Math.min(1_000, t.pollMs));
        if (deps.isRunning(appName)) {
          relaunched = true;
          deps.log('relaunch-ok', { attempt, elapsedMs: deps.now() - startedAt });
          return { outcome: 'relaunched', detail: `relaunched on attempt ${attempt}` };
        }
      }
    }
    deps.log('relaunch-failed', { attempts: t.relaunchAttempts, elapsedMs: deps.now() - startedAt });
    return {
      outcome: installerSeen ? 'relaunch-failed' : 'installer-missing',
      detail: installerSeen ? 'installer finished but the app did not start' : 'installer never started and the app did not start'
    };
  }
}

/* ─────────────────────────── 子进程实现（真实依赖） ─────────────────────────── */

function nowIso(at: number): string {
  return new Date(at).toISOString();
}

export function appendWatchLog(logFile: string, line: string): void {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line + '\n');
  } catch {
    /* 日志失败不能影响重启 */
  }
}

function commandOutput(command: string, args: string[]): string {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    return typeof result.stdout === 'string' ? result.stdout : '';
  } catch {
    return '';
  }
}

/** 进程名查询：Windows 用 tasklist（无 PowerShell 启动开销），其他平台用 pgrep。 */
export function isRunningByName(exeName: string): boolean {
  if (!exeName) return false;
  if (process.platform === 'win32') {
    const out = commandOutput('tasklist', ['/FI', `IMAGENAME eq ${exeName}`, '/NH']);
    return out.toLowerCase().includes(exeName.toLowerCase());
  }
  return commandOutput('pgrep', ['-f', '--', exeName]).trim().length > 0;
}

export function isProcessAliveByPid(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM：进程存在但没权限（Windows 上很常见），仍算存活
    return code === 'EPERM';
  }
}

/** 启动安装版：必须剥掉 ELECTRON_RUN_AS_NODE，否则新实例会当纯 Node 跑。 */
export function launchDetached(exePath: string): boolean {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const child = spawn(exePath, [], {
      cwd: path.dirname(exePath),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env
    });
    child.on('error', () => {
      /* 拉起失败由验证轮询兜底 */
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** 系统弹窗：只在最终失败时用，宁可吵也不能静默。 */
export function notifySystem(text: string): void {
  const escaped = text.replace(/'/g, "''");
  try {
    if (process.platform === 'win32') {
      const script = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${escaped}','Muster Console') | Out-Null`;
      spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref();
    }
  } catch {
    /* 弹窗失败仍有日志与结果标记 */
  }
}

export function readPlan(statePath: string): InstallWatchPlan {
  return JSON.parse(fs.readFileSync(statePath, 'utf8')) as InstallWatchPlan;
}

/** 子进程入口（由 out/main/updaterWatchdog.cjs 调用）。 */
export async function runWatchdogMain(argv: string[]): Promise<number> {
  const statePath = argv[0];
  if (!statePath) return 2;
  let plan: InstallWatchPlan;
  try {
    plan = readPlan(statePath);
  } catch {
    return 2;
  }
  const log = (event: string, data?: Record<string, unknown>): void =>
    appendWatchLog(plan.logFile, `${nowIso(Date.now())} ${event}${data ? ' ' + JSON.stringify(data) : ''}`);
  const entry = argv[1];
  if (entry) log('watchdog-entry', { entry });

  const deps: WatchDeps = {
    isProcessAlive: isProcessAliveByPid,
    isRunning: isRunningByName,
    launch: launchDetached,
    notify: notifySystem,
    log,
    sleep: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
    now: Date.now
  };
  const result = await watchInstall(plan, deps);
  try {
    fs.mkdirSync(path.dirname(plan.outcomeFile), { recursive: true });
    fs.writeFileSync(
      plan.outcomeFile,
      JSON.stringify({ ...result, fromVersion: plan.fromVersion, toVersion: plan.toVersion, at: Date.now() }, null, 2)
    );
  } catch {
    /* 结果标记失败不影响已完成的拉起 */
  }
  if (result.outcome === 'relaunch-failed' || result.outcome === 'timeout') {
    notifySystem(
      `Muster Console 更新已安装，但应用没有自动启动。\n请手动打开：${plan.appExe}\n\n` +
        `The update was installed but the app could not be restarted automatically.\nOpen it manually: ${plan.appExe}`
    );
  }
  return result.outcome === 'relaunch-failed' || result.outcome === 'timeout' ? 1 : 0;
}