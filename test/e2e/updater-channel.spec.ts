import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

test('About switches GitHub update channels without downgrading and remembers the choice', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const fixture = info.outputPath('update-channel-app');
  const userData = path.join(fixture, '.dev-sandbox', 'userData');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'light', mcp: { enabled: false, servers: [] }
  }));
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({
    name: 'muster-console', version: '1.0.0', main: path.join(project, 'out', 'main', 'index.js')
  }));

  const betaTag = 'v1.0.0-beta.1';
  const manifestSuffix = process.platform === 'darwin' ? '-mac' : process.platform === 'linux' ? '-linux' : '';
  const manifest = `/muster/channel-test/releases/download/${betaTag}/latest${manifestSuffix}.yml`;
  let metadataRequests = 0;
  let manifestAvailable = true;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/muster/channel-test/releases.atom') {
      response.end(`<feed><entry><title>Beta</title><link href="/muster/channel-test/releases/tag/${betaTag}"/></entry></feed>`);
    } else if (url.pathname === '/api/v3/repos/muster/channel-test/releases/latest') {
      response.end('{}');
    } else if (url.pathname === manifest && manifestAvailable) {
      metadataRequests++;
      response.end('version: 1.0.0-beta.1\nfiles: []\n');
    } else {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  let app: ElectronApplication | undefined;
  try {
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    fs.writeFileSync(path.join(fixture, 'dev-app-update.yml'),
      `provider: github\nowner: muster\nrepo: channel-test\nprotocol: http\nhost: 127.0.0.1:${port}\n`);
    const env = Object.fromEntries(Object.entries(process.env)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
    env.MUSTER_SANDBOX = '1';
    env.MUSTER_UPDATER_DEV = '1';
    env.MUSTER_INSTANCE_ID = `update-channel-${process.pid}`;
    if (process.platform === 'linux') env.APPIMAGE = path.join(fixture, 'channel-test.AppImage');

    const launch = async () => {
      app = await _electron.launch({ executablePath: require('electron'), args: [fixture, '--disable-gpu'], cwd: fixture, env });
      const win = await app.firstWindow();
      await win.getByRole('button', { name: '设置', exact: true }).click({ timeout: 30_000 });
      await win.locator('.settings-nav-item').filter({ hasText: /^关于$/ }).click();
      return win;
    };

    let win = await launch();
    const emptyStable = '还没有发布稳定版。可切换到预览版检查更新。';
    const channel = () => win.getByRole('combobox', { name: '更新渠道' });
    await expect(win.getByText('v1.0.0', { exact: true })).toBeVisible();
    await expect(win.getByText(emptyStable)).toBeVisible({ timeout: 10_000 });
    await expect(channel()).toHaveValue('stable');
    expect(metadataRequests).toBe(0);
    await win.mouse.move(400, 60);
    await win.screenshot({ path: info.outputPath('stable-light.png'), animations: 'disabled' });

    await channel().click();
    await win.getByRole('option', { name: '预览版', exact: true }).click();
    await expect(channel()).toHaveValue('preview');
    await expect(win.getByText(/已是最新版本/)).toBeVisible();
    expect(metadataRequests).toBeGreaterThan(0);

    manifestAvailable = false;
    await win.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(win.getByText(/^检查更新失败/)).toBeVisible();

    await app!.close();
    app = undefined;
    manifestAvailable = true;
    win = await launch();
    await expect(channel()).toHaveValue('preview');
    await expect(win.getByText(/已是最新版本/)).toBeVisible({ timeout: 10_000 });
    expect((await win.evaluate(() => window.api.themes.activate('dark', { scope: 'global' }))).ok).toBe(true);
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
    await win.setViewportSize({ width: 820, height: 660 });
    await channel().focus();
    await channel().press('Space');
    await expect.poll(() => channel().evaluate(element => element.matches(':open'))).toBe(true);
    await win.screenshot({ path: info.outputPath('preview-dark-narrow.png') });
    await win.keyboard.press('ArrowUp');
    await win.keyboard.press('Enter');
    await expect(channel()).toHaveValue('stable');
    await expect(win.getByText(emptyStable)).toBeVisible();
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
