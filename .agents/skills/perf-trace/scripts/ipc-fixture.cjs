// Isolated Electron main + sandboxed preload. No workbench APIs or remote content.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const [configPath, bundlePath, dir] = process.argv.slice(-4);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const { schedulerForegroundHistoryPage } = require(bundlePath);
app.setPath('userData', dir);
app.whenReady().then(async () => {
  const history = Array.from({ length: config.rows }, (_, i) => ({
    id: 'm' + i, role: 'assistant', content: i + 'a'.repeat(config.textBytes), createdAt: i
  }));
  const page = schedulerForegroundHistoryPage(history);
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, 'ipc-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false
  } });
  ipcMain.handle('perf-config', () => ({ iterations: config.iterations, rows: config.rows }));
  ipcMain.handle('perf-page', () => page);
  ipcMain.once('perf-complete', (_, metrics) => {
    if (!metrics) return app.exit(1);
    const witness = createHash('sha256').update(JSON.stringify(page)).digest('hex');
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ metrics, witness, electron: process.versions.electron }), { flag: 'wx' });
    app.exit(0);
  });
  win.webContents.on('preload-error', () => app.exit(1));
  win.webContents.on('render-process-gone', () => app.exit(1));
  await win.loadURL('data:text/html,<title>IPC fixture</title>');
}).catch(error => { console.error(error); app.exit(1); });
