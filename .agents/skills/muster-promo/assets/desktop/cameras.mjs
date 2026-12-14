import { spawn } from 'node:child_process';
let rig = null;
global.setup = async (width, height) => {
  rig = await app.evaluate(
    async ({ BrowserWindow, app }, [width, height]) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'));
      w.setContentSize(width, height);
      w.center();
      await new Promise((r) => setTimeout(r, 550));
      const bounds = w.getBounds();
      const stage = new BrowserWindow({
        x: bounds.x - 28,
        y: bounds.y - 28,
        width: bounds.width + 56,
        height: bounds.height + 56,
        frame: false,
        show: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      const wallpaper =
        '<html><style>html {background:radial-gradient(ellipse 44% 40% at 0% 63%,#36c8b2,transparent 76%),radial-gradient(ellipse 48% 49% at 23% -4%,#9281fa,transparent 78%),radial-gradient(ellipse 59% 49% at 84% 6%,#3a98da,transparent 74%),linear-gradient(150deg,#394786 0%,#193267 34%,#24316c 46%,#725199 62%,#304286 80%);}</style></html>';
      await stage.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(wallpaper));
      stage.setIgnoreMouseEvents(true);
      stage.showInactive();
      app.focus({ steal: true });
      w.show();
      w.moveTop();
      w.focus();
      w.webContents.focus();
      return { width: bounds.width, height: bounds.height, pid: process.pid, stageId: stage.id };
    },
    [width, height]
  );
  await page.bringToFront();
  await sleep(850);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.nativeMaterial), 'vibrancy');
  assert.equal(await page.evaluate(() => document.hasFocus()), true);
  console.log('Set ready', rig);
};
global.finish = async () => {
  if (!rig) return;
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), rig.stageId);
  rig = null;
};
async function shoot(file, duration, fn) {
  await guard();
  if (!(await page.evaluate(() => document.hasFocus()))) await lift();
  await app.evaluate(({ BrowserWindow }, id) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'));
    const { x, y } = w.getBounds();
    BrowserWindow.fromId(id).setPosition(x - 28, y - 28);
  }, rig.stageId);
  await sleep(160);
  const p = spawn(
    studio + '/capture',
    [String(rig.pid), String(rig.width), String(rig.height), file, duration ? String(duration) : 'still'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const done = events.once(p, 'exit');
  const result = await Promise.race([
    events.once(p.stdout, 'data').then((d) => {
      console.log('Frame', d[0].toString());
      return d[0].toString();
    }),
    done.then(() => null),
  ]);
  assert.ok(result?.startsWith('READY'), 'No composited frame');
  if (fn) await fn();
  const [code] = await done;
  assert.equal(code, 0);
}
global.native = async (label) => {
  await shoot(studio + '/' + lang + '-' + label + '.png');
};
global.record = async (label, fn, duration) => {
  const dir = studio + '/' + lang + '-' + label;
  if (fs.existsSync(dir)) fs.renameSync(dir, dir + '-retry-' + Date.now());
  fs.mkdirSync(dir);
  await shoot(dir, duration, async () => {
    await sleep(240);
    await fn();
  });
  console.log('Video', label, fs.readdirSync(dir).length);
};
