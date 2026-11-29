import { appendFileSync, mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow } from 'electron';
import { checkNow, getUpdaterStatus, initUpdater, installNow, setUpdateChannel, takeMacUpdateRestart } from '../../../src/main/updater';
import type { AppContext } from '../../../src/main/context';
import type { UpdateChannel } from '../../../src/shared/updater';

declare const FIXTURE_PROFILE: string;
declare const FIXTURE_REPORT: string;
const version = app.getVersion();
let quitPrepared = false;

function report(phase: string, error?: unknown): void {
  appendFileSync(FIXTURE_REPORT, JSON.stringify({ phase, version, error: error == null ? undefined : String(error) }) + '\n');
}

mkdirSync(FIXTURE_PROFILE, { recursive: true });
app.setPath('userData', FIXTURE_PROFILE);
app.on('before-quit', event => {
  quitPrepared = true;
  const restart = takeMacUpdateRestart();
  if (restart) {
    event.preventDefault();
    setImmediate(restart);
  }
});

void app.whenReady().then(async () => {
  if (version === '1.0.1') {
    report('restarted');
    app.quit();
    return;
  }
  report('started');
  const window = new BrowserWindow({ show: false });
  window.on('close', event => {
    if (!quitPrepared) event.preventDefault();
  });
  let savedChannel: UpdateChannel | undefined;
  initUpdater({
    getWindow: () => window,
    config: {
      get: () => ({ activeWorkspaceId: '', updateChannel: savedChannel }),
      updateReleaseChannel: (channel: UpdateChannel) => { savedChannel = channel; }
    },
    notify: { push: () => {} }
  } as unknown as AppContext);
  await checkNow();
  const start = Date.now();
  while (getUpdaterStatus().state === 'checking' || getUpdaterStatus().state === 'downloading') {
    if (Date.now() - start > 60_000) throw new Error('Update download did not complete');
    await delay(50);
  }
  const status = getUpdaterStatus();
  if (status.state !== 'downloaded' || status.availableVersion !== '1.0.1') {
    throw new Error(`Update did not become ready: ${JSON.stringify(status)}`);
  }
  if (setUpdateChannel('preview') || await checkNow() !== status) {
    throw new Error('A staged update must keep its channel and remain ready to install');
  }
  report('downloaded');
  if (!installNow()) throw new Error(getUpdaterStatus().errorMessage || 'Install request was not accepted');
}).catch(error => {
  report('failed', error);
  app.exit(1);
});
