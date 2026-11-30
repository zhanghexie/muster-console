import fs from 'node:fs';
import path from 'node:path';
import { app, autoUpdater as nativeUpdater, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import type { AppUpdater, ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater';
import { t } from '../../shared/i18n';
import { isConfirmed } from '../../shared/confirmDialog';
import { canChangeUpdateChannel, isUpdateChannel, type UpdateChannel, type UpdaterProgress, type UpdaterStatus } from '../../shared/updater';
import type { AppContext } from '../context';
import { setTrayUpdateItem } from '../tray';
import { createPlatformUpdater } from './platformUpdater';
import {
  clearInstallMarkers,
  readInstallOutcome,
  readInstallPending,
  updaterInstallLogPath,
  writeInstallPending
} from './relaunchGuard';
import { selectUpdateTarget, type UpdateTarget } from './target';
import {
  UPDATE_NOTIFY_KEY,
  downloadFailedNotifyText,
  downloadStartNotifyText,
  installStartNotifyText,
  taskbarProgressValue
} from './surface';

const STARTUP_CHECK_DELAY_MS = 3 * 60_000;
const DEV_CHECK_DELAY_MS = 2_000;
/** download-progress 事件很密，广播给渲染层按 500ms 节流（状态变化始终即时推） */
const PROGRESS_BROADCAST_INTERVAL_MS = 500;
/** quitAndInstall 后多久内的 error 视为「安装触发失败」，走手动安装兜底提示 */
const INSTALL_FAIL_WINDOW_MS = 30_000;
/**
 * 安装触发到真正 quit 之间的留白：让「正在安装更新」在窗口/任务栏先渲染出来。
 * 直接 quitAndInstall 会让窗口毫无提示地消失，这正是 beta.3 用户看到的现象。
 */
const INSTALL_UI_DELAY_MS = 900;

let updater: AppUpdater | null = null;
let target: UpdateTarget | null = null;
let macDownload: UpdateDownloadedEvent | null = null;
let macRestartPending = false;
let appCtx: AppContext | null = null;
let status: UpdaterStatus;
let installRequestedAt = 0;
/** 延后执行的 quitAndInstall（被 before-quit 确认门取消时须清掉） */
let installQuitTimer: NodeJS.Timeout | null = null;
/** quitAndInstall 是否已真的发出（安装器已 spawn）：此后的 before-quit 取消不再能撤回安装 */
let installQuitFired = false;
let lastProgressSentAt = 0;
/** 每版本只播报一次（通知 + 弹窗），防止「跳过重启 → 再次检查」重复打扰 */
let announcedVersion: string | null = null;
/** 任务栏进度条缓存（值 + 写入时的窗口）：同值短路，但窗口重建后同值也要补设一次 */
let lastTaskbarWin: BrowserWindow | null = null;
let lastTaskbarValue = -1;
/**
 * 通知归属工区：发现更新那一刻的活动工区，全程固定——同键原地更新才成立。
 * 无活动工区时空串：NotifyStore 空桶仍可去重，此时只有 toast/任务栏/托盘/关于页可见。
 */
let notifyWsId = '';
/** 托盘「重启并安装更新」当前展示的版本（null = 不展示） */
let trayItemVersion: string | null = null;

function linuxPackageType(): string | undefined {
  if (process.platform !== 'linux' || !app.isPackaged) return;
  try {
    return fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[updater] could not read Linux package type:', error);
  }
}

export function getUpdaterStatus(): UpdaterStatus {
  return status;
}

function setStatus(patch: Partial<UpdaterStatus>, forceBroadcast = true): void {
  status = { ...status, ...patch };
  const win = appCtx?.getWindow();
  syncTaskbar(win);
  syncTrayItem();
  // 节流只对进度刷新生效；forceBroadcast（状态迁移）永远直发
  if (!forceBroadcast) {
    const now = Date.now();
    if (now - lastProgressSentAt < PROGRESS_BROADCAST_INTERVAL_MS) return;
    lastProgressSentAt = now;
  }
  win?.webContents.send('updater:status', status);
}

/** 活动工区 id（无活动工区时空串——对可见性的影响见 notifyWsId 注释） */
function activeWsId(): string {
  return appCtx?.config.get().activeWorkspaceId || '';
}

/**
 * 更新类通知统一出口：归属 notifyWsId、全程同键（UPDATE_NOTIFY_KEY）原地更新、
 * 一律系统 toast（应用内通知面板已移除）。「全程同键」这一不变量靠这里单点维持，
 * 调用点不得自拼参数。
 */
function pushUpdaterNotify(text: string, updateKey: string = UPDATE_NOTIFY_KEY): void {
  appCtx?.notify.push({
    workspaceId: notifyWsId,
    sessionId: 'updater:app',
    sessionName: '',
    text,
    updateKey,
    update: true,
    toast: true
  });
}

function syncTaskbar(win: BrowserWindow | null | undefined): void {
  const v = taskbarProgressValue(status.state, status.progress?.percent);
  if (v === lastTaskbarValue && win === lastTaskbarWin) return;
  lastTaskbarValue = v;
  lastTaskbarWin = win ?? null;
  win?.setProgressBar(v);
}

function syncTrayItem(): void {
  const v = status.state === 'downloaded' ? status.availableVersion ?? null : null;
  if (v === trayItemVersion) return;
  trayItemVersion = v;
  setTrayUpdateItem(v ? { version: v, install: installNow } : null);
}

/** 挂事件并安排启动检查。更新源由构建写入 resources/app-update.yml。 */
export function initUpdater(ctx: AppContext): void {
  appCtx = ctx;
  // 先看上次「重启更新」的结论：应用能走到这里就说明它被重新拉起了。
  reportPreviousInstallResult();
  target = selectUpdateTarget({
    platform: process.platform,
    packaged: app.isPackaged,
    dev: process.env.MUSTER_UPDATER_DEV === '1',
    appImage: process.env.APPIMAGE,
    packageType: linuxPackageType()
  });
  updater = target ? createPlatformUpdater(target) : null;
  const savedChannel = ctx.config.get().updateChannel;
  const channel = savedChannel ?? (updater?.allowPrerelease ? 'preview' : 'stable');
  status = { state: updater ? 'idle' : 'unsupported', channel, currentVersion: app.getVersion() };

  if (!updater) return;
  applyChannel(updater, channel);
  // Linux installation may need a writable directory or explicit elevation.
  // Keep the app running so failed installs can be reported and retried.
  updater.autoInstallOnAppQuit = target === 'nsis' || target === 'mac';
  status.installOnQuit = updater.autoInstallOnAppQuit;
  status.requiresAdminApproval = target === 'deb';
  if (!app.isPackaged) updater.forceDevUpdateConfig = true;
  // 更新链路问题必须可查：主进程日志统一带前缀；debug 级噪声丢掉
  updater.logger = {
    info: (...args: unknown[]) => console.log('[updater]', ...args),
    warn: (...args: unknown[]) => console.warn('[updater]', ...args),
    error: (...args: unknown[]) => console.error('[updater]', ...args)
  };

  updater.on('checking-for-update', () => {
    setStatus({ state: 'checking', errorMessage: undefined });
  });
  updater.on('update-available', (info: UpdateInfo) => {
    macDownload = null;
    setStatus({
      state: 'downloading',
      availableVersion: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null,
      // merge 语义必须显式清残留：失败/中断后重新检查时，陈旧 progress 会让
      // 渲染层跳过「正在准备下载」分支并闪现旧百分比（首个新进度事件才自愈）
      progress: undefined,
      installerPath: undefined,
      errorMessage: undefined
    });
    notifyUpdateStart(info.version);
  });
  updater.on('update-not-available', () => {
    setStatus({
      state: 'idle',
      checkedAt: Date.now(),
      availableVersion: undefined,
      installerPath: undefined,
      progress: undefined,
      errorMessage: undefined
    });
  });
  updater.on('download-progress', (p: ProgressInfo) => {
    // 幽灵进度防御：downloaded/error 后迟到的 progress 事件不得把状态机倒回下载中
    if (status.state !== 'downloading') return;
    const progress: UpdaterProgress = {
      percent: p.percent,
      transferred: p.transferred,
      total: p.total,
      bytesPerSecond: p.bytesPerSecond
    };
    setStatus({ state: 'downloading', progress }, false);
    // 真下载进行中（缓存命中秒发 downloaded 没有进度事件）：解除「已就绪」播报守卫，
    // 同版本撤回重发/缓存损坏重下后，才能再次走完 下载中→已就绪 并重新播报
    announcedVersion = null;
  });
  updater.on('update-downloaded', (info: UpdateDownloadedEvent) => {
    if (target === 'mac') {
      // The ZIP is cached. Squirrel still needs to stage it and validate the signature.
      macDownload = info;
    } else {
      markDownloaded(info);
    }
  });
  if (target === 'mac') {
    nativeUpdater.on('update-downloaded', () => {
      if (macDownload && status.state === 'downloading') markDownloaded(macDownload);
      macDownload = null;
    });
  }
  updater.on('error', (err: Error) => {
    if (status.state === 'checking' && (err as NodeJS.ErrnoException).code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS') {
      setStatus({
        state: 'no-release',
        checkedAt: Date.now(),
        availableVersion: undefined,
        releaseNotes: null,
        installerPath: undefined,
        progress: undefined,
        errorMessage: undefined
      });
      return;
    }
    console.error('[updater] error:', err);
    macDownload = null;
    // 安装已接手（应用即将退出）：此时任何 error 都不能把「正在安装」倒回失败态。
    if (status.state === 'installing') {
      console.error('[updater] error while installing; quitting anyway:', errorMessageOf(err));
      return;
    }
    // 安装触发失败（spawn/EACCES、UAC 被拒等）：版本已下载，转手动兜底而不是打回 error 态
    if (installRequestedAt && (target === 'deb' || Date.now() - installRequestedAt < INSTALL_FAIL_WINDOW_MS)) {
      installRequestedAt = 0;
      macRestartPending = false;
      setStatus({ state: 'downloaded', errorMessage: errorMessageOf(err) });
      announceInstallFallback(err);
      return;
    }
    // 其余错误（检查/下载失败）：任务栏/托盘由 setStatus 回收；下载途中的失败还要把
    // 同键通知收口成「下载失败」，不能永停「正在后台下载」。启动静默检查等
    // 非下载态的失败不满足条件（state 仍是 checking），不会凭空报「下载失败」；
    // 渲染层「关于」页会显示失败详情。
    const failedDuringDownload = status.state === 'downloading';
    setStatus({ state: 'error', checkedAt: Date.now(), errorMessage: errorMessageOf(err) });
    if (failedDuringDownload) {
      pushUpdaterNotify(downloadFailedNotifyText(status.availableVersion ?? ''));
    }
  });

  const delay = app.isPackaged ? STARTUP_CHECK_DELAY_MS : DEV_CHECK_DELAY_MS;
  const timer = setTimeout(() => {
    void checkNow();
  }, delay);
  // 退出在即就不必再检查了
  timer.unref?.();
}

function applyChannel(instance: AppUpdater, channel: UpdateChannel): void {
  instance.allowPrerelease = channel === 'preview';
  instance.channel = channel === 'preview' ? 'beta' : 'latest';
  // electron-updater enables downgrades when the channel setter is called.
  instance.allowDowngrade = false;
}

export function setUpdateChannel(channel: unknown): boolean {
  if (!updater || !appCtx || !isUpdateChannel(channel) || !canChangeUpdateChannel(status.state)) return false;
  if (channel === status.channel) return true;
  try {
    appCtx.config.updateReleaseChannel(channel);
  } catch (error) {
    console.error('[updater] could not save update channel:', error);
    return false;
  }
  applyChannel(updater, channel);
  status = { ...status, channel, checkedAt: undefined };
  void checkNow();
  return true;
}

function markDownloaded(info: UpdateDownloadedEvent): void {
  setStatus({
    state: 'downloaded',
    availableVersion: info.version,
    releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null,
    progress: undefined,
    installerPath: target === 'mac' ? undefined : info.downloadedFile,
    checkedAt: Date.now()
  });
  announceDownloaded(info.version);
}

/** 手动/定时检查。进行中或已有可安装更新时返回当前快照。 */
export async function checkNow(): Promise<UpdaterStatus> {
  if (!updater) return status;
  // 安装已交给系统：再检查会把「正在安装」倒回 checking，而且马上要退出了。
  if (status.state === 'installing') return status;
  if (status.state === 'checking' || status.state === 'downloading') return status;
  // Recheck a staged download only if its installer was removed. Squirrel owns
  // its staged update and provides no installer path or cancellation API.
  if (status.state === 'downloaded' && (!status.installerPath || fs.existsSync(status.installerPath))) return status;
  setStatus({ state: 'checking', errorMessage: undefined });
  try {
    const result = await updater.checkForUpdates();
    if (!result && getUpdaterStatus().state === 'checking') setStatus({ state: 'unsupported' });
  } catch {
    // error 事件已统一处理状态与日志；这里只吞掉 promise 拒绝
  }
  return status;
}

/** 返回安装请求是否已接受。具体安装失败经状态与通知回传。 */
export function installNow(): boolean {
  // 已经接受过安装请求：重复触发（确认弹窗 + 托盘项）直接回 true，不重复弹。
  if (status.state === 'installing') return true;
  if (!updater || status.state !== 'downloaded' || macRestartPending ||
      (installRequestedAt && Date.now() - installRequestedAt < INSTALL_FAIL_WINDOW_MS)) return false;
  // X7-F03：扩展任务在跑时 quitAndInstall 会先撞 before-quit 确认门，用户选
  // 「返回工作台」后安装静默中止——直接暂缓并提示，退出时 autoInstallOnAppQuit 兜底。
  const running = appCtx?.extensionSystem?.runningTasks() ?? [];
  if (running.length) {
    pushUpdaterNotify(status.installOnQuit
      ? t('有 {{n}} 个扩展任务运行中，更新已暂缓，将在下次退出工作台时完成安装', { n: running.length })
      : t('有 {{n}} 个扩展任务运行中，结束后可在「设置 → 关于」安装更新', { n: running.length }));
    return false;
  }
  installRequestedAt = Date.now();
  installQuitFired = false;
  if (target === 'mac') {
    macRestartPending = true;
    app.quit();
    return true;
  }
  const version = status.availableVersion ?? '';
  // 安装结果只能跨越进程边界判定：落一个 pending 标记，下次启动对照版本号。
  writeInstallPending({
    fromVersion: app.getVersion(),
    toVersion: version,
    installerPath: status.installerPath,
    at: installRequestedAt
  });
  setStatus({ state: 'installing' });
  pushUpdaterNotify(installStartNotifyText(version));
  console.log(
    '[updater] install accepted:', app.getVersion(), '→', version || '?',
    '| timeline:', updaterInstallLogPath(),
    '| quitting in', INSTALL_UI_DELAY_MS, 'ms'
  );
  // 先让「正在安装」渲染出来再退：无提示消失是 beta.3 的主要吐槽点。
  installQuitTimer = setTimeout(() => {
    installQuitTimer = null;
    installQuitFired = true;
    if (!updater) return;
    console.log('[updater] quitAndInstall(silent=true, forceRun=true)');
    updater.quitAndInstall(true, true);
  }, INSTALL_UI_DELAY_MS);
  installQuitTimer.unref?.();
  return true;
}

/**
 * 上次「重启更新」的结论（应用启动时一次性收口）。
 * - pending.toVersion === 当前版本 → 安装成功，告知用户已更新；
 * - 否则 → 安装没生效：给可操作的提示（优先指向仍在的安装包），并把看门狗结论写进日志。
 * 看门狗自己的时间线在 logs/updater-install.log，出问题只认这两处。
 */
function reportPreviousInstallResult(): void {
  const pending = readInstallPending();
  if (!pending) {
    // 没有 pending 就顺手清掉可能残留的 outcome（例如用户手动删了应用）
    clearInstallMarkers();
    return;
  }
  const current = app.getVersion();
  const outcome = readInstallOutcome();
  console.log(
    '[updater] previous install:', pending.fromVersion, '→', pending.toVersion,
    '| running:', current, '| watchdog:', outcome ? `${outcome.outcome} (${outcome.detail})` : '<none>',
    '| timeline:', updaterInstallLogPath()
  );
  notifyWsId = activeWsId();
  if (pending.toVersion && current === pending.toVersion) {
    pushUpdaterNotify(t('已更新到 v{{version}}', { version: current }));
  } else {
    console.warn('[updater] previous update did not apply:', pending);
    const installerStillThere = !!pending.installerPath && fs.existsSync(pending.installerPath);
    pushUpdaterNotify(
      installerStillThere
        ? t('上次更新未完成，可在「设置 → 关于」获取安装包并手动安装')
        : t('上次更新未完成，可在「设置 → 关于」重新检查更新')
    );
  }
  clearInstallMarkers();
}

/** Squirrel closes windows before before-quit. Invoke it only after the host has drained. */
export function takeMacUpdateRestart(): (() => void) | undefined {
  if (!macRestartPending || !updater) return;
  const macUpdater = updater;
  macRestartPending = false;
  return () => {
    const quitAfterError = (error: Error): void => {
      console.error('[updater] native restart failed:', error);
      app.quit();
    };
    macUpdater.once('error', quitAfterError);
    try {
      macUpdater.quitAndInstall();
    } catch (error) {
      quitAfterError(error as Error);
    }
  };
}

/**
 * X7-F03：安装触发的 quit 被 before-quit 扩展任务确认门取消（「返回工作台」）。
 * 清掉 installRequestedAt 残留（否则占 30s 安装失败窗，后续无关 error 会被误判
 * 成「安装触发失败」）并 toast 告知更新已暂缓；下次退出仍由 autoInstallOnAppQuit
 * 兜底安装，托盘「重启并安装更新」项保留可重试。
 */
export function noteInstallDeferred(): void {
  if (!installRequestedAt) return;
  installRequestedAt = 0;
  macRestartPending = false;
  if (installQuitTimer) {
    clearTimeout(installQuitTimer);
    installQuitTimer = null;
  }
  // 安装没发生（quitAndInstall 还没发出）：pending 标记必须撤掉，
  // 否则下次启动会误报「上次更新未完成」。已发出就不能撤——安装器可能照样装完。
  if (!installQuitFired) clearInstallMarkers();
  if (status.state === 'installing') setStatus({ state: 'downloaded' });
  pushUpdaterNotify(t('更新已暂缓，将在下次退出工作台时完成安装'));
}

/** 打开已下载安装包所在文件夹（自动安装失败后的手动兜底入口） */
export async function revealUpdaterInstaller(): Promise<boolean> {
  const p = status.installerPath;
  if (!p || !fs.existsSync(p)) return false;
  shell.showItemInFolder(p);
  return true;
}

function errorMessageOf(err: Error): string {
  return err?.message || String(err);
}

/**
 * 下载开始：弹「发现新版本，正在后台下载」系统 toast（后续状态同键原地更新）。
 * 同版本已播报过「已就绪」时不再覆盖——「跳过重启 → 再次检查」的重复检查会重发
 * update-available（缓存命中随即秒发 downloaded），若不守卫，通知会被倒回
 * 「正在后台下载」且因 announcedVersion 早退永远不再转「已就绪」。
 */
function notifyUpdateStart(version: string): void {
  if (announcedVersion === version) return;
  const ctx = appCtx;
  if (!ctx) return;
  notifyWsId = activeWsId();
  pushUpdaterNotify(downloadStartNotifyText(version));
}

/**
 * 下载完成播报：必弹系统 toast（窗口可见与否都弹，toast 是不依赖应用内界面的
 * 唯一保证可见信号）；窗口可见再叠加「立即重启？」确认弹窗。
 */
function announceDownloaded(version: string): void {
  const ctx = appCtx;
  if (!ctx || announcedVersion === version) return;
  announcedVersion = version;
  pushUpdaterNotify(t('新版本 v{{version}} 已就绪，重启工作台后完成更新', { version }));
  const win = ctx.getWindow();
  if (win?.isVisible()) {
    void ctx.ui
      .confirm(t('发现新版本'), t('v{{version}} 已下载完成，是否立即重启以完成更新？', { version }))
      .then((yes) => {
        if (isConfirmed(yes)) installNow();
      });
  }
}

/** 安装触发失败的手动兜底提示（packaging.md 已知边界：/S 遇 HKLM 残留强制 UAC）。 */
function announceInstallFallback(err: Error): void {
  if (!appCtx) return;
  console.error('[updater] install failed, fallback to manual:', err);
  pushUpdaterNotify(
    t('自动安装未能完成，可在「设置 → 关于」获取安装包并手动安装'),
    'updater:install-fallback'
  );
}

