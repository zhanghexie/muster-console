import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, screen } from 'electron';
import koffi from 'koffi';
import { createCuaDesktopBackend } from '../../../src/main/desktop/cuaDesktopBackend';
import { resolveCuaDriverPath } from '../../../src/main/desktop/cuaDriverPath';
import { DesktopActivityRuntime } from '../../../src/main/desktop/desktopActivityRuntime';
import { createIdempotentDesktopComposition } from '../../../src/main/desktop/idempotentDesktopComposition';
import { createLocalDesktopDeliverySelector } from '../../../src/main/desktop/localDesktopDeliverySelector';

const data = process.env.MUSTER_TEST_USER_DATA;
if (!data || !path.isAbsolute(data) || process.platform !== 'win32') throw new Error('Windows fixture userData is required');
app.setPath('userData', data);
app.commandLine.appendSwitch('force-renderer-accessibility');

async function main() {
  await app.whenReady();
  app.setAccessibilitySupportEnabled(true);
  const work = screen.getPrimaryDisplay().workArea;
  const options = { x: work.x + 30, y: work.y + 40, width: 440, height: 280, show: false,
    webPreferences: { sandbox: true, backgroundThrottling: false } };
  const target = new BrowserWindow(options);
  const cover = new BrowserWindow({ ...options, alwaysOnTop: true, focusable: false });
  const title = 'Muster sequence test window';
  const labels = ['Open settings', 'Choose display', 'Review options', 'Confirm changes', 'Apply settings', 'Save settings', 'Changes saved'];
  const steps = labels.slice(0, -1).map((label, index) => ({
    action: 'click' as const, target: { label }, expect: { label: labels[index + 1] }
  }));
  const clickHandler = 'this.textContent = ' + JSON.stringify(labels).replaceAll('"', '&quot;') +
    '[++this.dataset.step]; this.setAttribute(&quot;aria-label&quot;, this.textContent)';
  const composition = createIdempotentDesktopComposition(path.join(data!, 'sequence-receipts'));
  const activity = new DesktopActivityRuntime({
    createIndicator: () => ({ async show() {}, close() {} }),
    releaseAll: async () => {},
    labels: { active: 'Active', stopping: 'Stopping', unknown: 'Unknown', escape: 'Esc', stop: 'Stop', escapeUnavailable: 'Use Stop' }
  });
  const backend = createCuaDesktopBackend({
    platform: 'win32', activity, dispatcher: composition.dispatcher, selector: createLocalDesktopDeliverySelector(),
    driverPath: () => resolveCuaDriverPath({ appPath: process.cwd(), resourcesPath: process.resourcesPath,
      isPackaged: false, platform: process.platform, arch: process.arch }),
    reportStopError: error => { throw error; }
  });
  try {
    await target.loadURL('data:text/html,' + encodeURIComponent(
      '<title>' + title + '</title><button id="go" aria-label="' + labels[0] +
      '" data-step="0" onclick="' + clickHandler + '">' + labels[0] + '</button>'
    ));
    target.showInactive();
    target.webContents.debugger.attach();
    await target.webContents.debugger.sendCommand('Accessibility.enable');
    await target.webContents.debugger.sendCommand('Accessibility.getFullAXTree');
    await cover.loadURL('data:text/html,<title>Muster test cover</title>');
    cover.showInactive();
    await delay(200);
    const user32 = koffi.load('user32.dll');
    const foreground = user32.func('__stdcall', 'GetForegroundWindow', 'uintptr_t', []);
    const hwnd = target.getNativeWindowHandle().readBigUInt64LE();
    const inForeground = () => BigInt(foreground()) === hwnd;
    assert.equal(inForeground(), false, 'The covered fixture starts in the background');
    let raised = false;
    target.on('focus', () => { raised ||= inForeground(); });
    const owner = 'fixture', turnId = 'turn';
    const isCurrent = () => !target.isDestroyed();
    activity.turns.noteUserInstruction(owner, 'fixture-message');
    activity.turns.begin(owner, turnId, isCurrent, true, 'fixture-message');
    const result = await activity.turns.use(owner, turnId, title, async (signal, lease) => {
      const actor = { sessionId: owner, taskId: 'fixture', turnId, lifetimeSignal: lease.signal, isCurrent };
      let selected: string | undefined, offset: number | null = 0;
      do {
        const page = await backend.windows.list(actor, offset, 10, signal);
        selected = page.windows.find(item => item.title === title)?.windowId;
        offset = page.nextOffset;
      } while (!selected && offset !== null);
      assert.ok(selected, 'The fixture window must be selectable');
      const bridge = backend.semanticControl();
      let initial = await bridge.observe(actor, lease, undefined, selected, signal);
      for (let attempt = 0; attempt < 4 && !initial.elements.some(element => element.label === labels[0]); attempt++) {
        await delay(150, undefined, { signal });
        initial = await bridge.observe(actor, lease, undefined, selected, signal);
      }
      assert.ok(initial.elements.some(element => element.label === labels[0]), 'The fixture button must be accessible before dispatch');
      return bridge.act(actor, lease, undefined, selected, {
        action: 'sequence', snapshotId: initial.snapshotId, requestId: 'native-sequence', steps
      }, signal);
    });
    assert.ok(result.outcome === 'dispatched' && result.ok && 'sequence' in result && result.sequence?.verifiedSteps === steps.length,
      JSON.stringify(result));
    assert.equal(raised || inForeground(), false, 'The sequence must leave the system foreground with another window');
    assert.equal(await target.webContents.executeJavaScript('document.getElementById("go").textContent'), 'Changes saved');
    console.log('CUA_SEQUENCE_ELECTRON_OK verified=' + steps.length + ' raised=false');
  } finally {
    await activity.dispose();
    await backend.close();
    await composition.close();
    cover.destroy();
    target.destroy();
  }
}

void main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
