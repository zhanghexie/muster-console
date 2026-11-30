import { app } from 'electron';
import { AppImageUpdater, DebUpdater, MacUpdater, NsisUpdater, type AppUpdater } from 'electron-updater';
import type { InstallOptions } from 'electron-updater/out/BaseUpdater';
import { readDebUpdateVersion, replaceAppImage, verifyDebInstalled } from './linuxInstall';
import { armRelaunchWatchdog } from './relaunchGuard';
import type { UpdateTarget } from './target';

/**
 * Windows NSIS：安装器在应用退出后才干活，模板又丢弃 `--force-run` 的拉起错误码，
 * 所以安装触发前先挂上独立看门狗（src/main/updater/watchdog.ts），由它记录时间线
 * 并在新实例没起来时主动拉起安装版。
 */
class MusterNsisUpdater extends NsisUpdater {
  private pendingVersion = '';

  constructor() {
    super();
    this.on('update-downloaded', info => { this.pendingVersion = info.version; });
  }

  protected override doInstall(options: InstallOptions): boolean {
    const installerPath = this.installerPath;
    console.log(
      '[updater] nsis doInstall: silent=' + options.isSilent + ' forceRun=' + options.isForceRunAfter +
      ' version=' + (this.pendingVersion || '?') + ' installer=' + (installerPath ?? '<none>')
    );
    // 只在「重启更新」语义下看：普通退出时的 autoInstallOnAppQuit 不应把应用重新拉起来。
    const armed = options.isForceRunAfter && installerPath != null && this.downloadedUpdateHelper != null
      ? armRelaunchWatchdog(installerPath, { fromVersion: app.getVersion(), toVersion: this.pendingVersion })
      : false;
    const installed = super.doInstall(options);
    // 安装器没起来时应用还在跑：看门狗会看到「应用在跑」自行退出，不会误重启。
    console.log('[updater] nsis doInstall result:', installed, 'watchdog:', armed);
    return installed;
  }
}

class MusterAppImageUpdater extends AppImageUpdater {
  protected override doInstall(options: InstallOptions): boolean {
    const running = process.env.APPIMAGE;
    const downloaded = this.installerPath;
    if (!running || !downloaded) throw new Error('The running or downloaded AppImage is missing.');
    const executable = replaceAppImage(running, downloaded);
    if (options.isForceRunAfter) app.relaunch({ execPath: executable });
    return true;
  }
}

class MusterDebUpdater extends DebUpdater {
  private releaseVersion: string | undefined;

  constructor() {
    super();
    this.on('update-downloaded', info => { this.releaseVersion = info.version; });
  }

  protected override doInstall(options: InstallOptions): boolean {
    const downloaded = this.downloadedUpdateHelper?.file;
    if (!downloaded || !this.releaseVersion) throw new Error('The downloaded deb is missing.');
    const version = readDebUpdateVersion(downloaded, this.releaseVersion);
    if (!super.doInstall({ ...options, isForceRunAfter: false })) return false;
    // Dependency repair can exit successfully even when dpkg never upgraded the app.
    verifyDebInstalled(version);
    if (options.isForceRunAfter) app.relaunch();
    return true;
  }
}

export function createPlatformUpdater(target: UpdateTarget): AppUpdater {
  switch (target) {
    case 'nsis': return new MusterNsisUpdater();
    case 'mac': return new MacUpdater();
    case 'appimage': return new MusterAppImageUpdater();
    case 'deb': return new MusterDebUpdater();
  }
}
