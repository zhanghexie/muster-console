import { app } from 'electron';
import { AppImageUpdater, DebUpdater, MacUpdater, NsisUpdater, type AppUpdater } from 'electron-updater';
import type { InstallOptions } from 'electron-updater/out/BaseUpdater';
import { readDebUpdateVersion, replaceAppImage, verifyDebInstalled } from './linuxInstall';
import type { UpdateTarget } from './target';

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
    case 'nsis': return new NsisUpdater();
    case 'mac': return new MacUpdater();
    case 'appimage': return new MusterAppImageUpdater();
    case 'deb': return new MusterDebUpdater();
  }
}
