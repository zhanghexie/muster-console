import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { installCodexAppServer } from './fixtures/codex-app-server';

test('Codex GUI groups native image views alongside command execution', async ({}, info) => {
  const cwd = info.outputDir;
  const workspace = path.join(cwd, 'workspace');
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const { env } = installCodexAppServer(cwd, workspace, userData);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: 'codex-test', defaultCwd: workspace,
    workspaces: [{ id: 'codex-test', name: 'Image review', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
  const temp = path.join(cwd, 'screenshots');
  fs.mkdirSync(temp);
  const files = ['far.jpg', 'near.jpg', 'mega-z7-01-far.png', 'mega-z6-01-far.png', 'mega-z5-01-near.png', 'mega-z7-01-near.png'];
  for (const [i, name] of [...files, 'control.png'].entries()) {
    await sharp({ create: { width: 160, height: 100, channels: 3, background: ['#975c3a', '#607d6d', '#537a9b'][i % 3]! } })
      .toFile(path.join(i === files.length ? workspace : temp, name));
  }
  env.TEST_CODEX_TURN_ITEMS = JSON.stringify([
    { type: 'imageView', id: 'control', path: path.toNamespacedPath(path.join(workspace, 'control.png')) },
    { type: 'agentMessage', id: 'check', text: '检查远景与近景。' },
    { type: 'commandExecution', id: 'setup', command: 'node capture.js', status: 'completed', exitCode: 0 },
    ...files.map(name => ({ type: 'imageView', id: name, path: path.join(temp, name) })),
    { type: 'commandExecution', id: 'check-2', command: 'node verify.js', status: 'failed', exitCode: 1 }
  ]);
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.resolve(__dirname, '../..')], cwd, env });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor({ timeout: 30_000 });
    const id = await win.evaluate(async () => {
      const session = await window.api.sessions.create({ runtime: 'codex-gui', name: 'Codex' });
      await window.api.sessions.select(session.id);
      return session.id;
    });
    const sent = await win.evaluate(id => window.api.agentSession.send(id, '查看截图。'), id);
    expect(sent.ok, sent.error).toBe(true);
    const chat = win.locator(`.agent-chat-view[data-session-id="${id}"]`);
    await expect(chat.getByText('model:cli-default')).toBeVisible({ timeout: 15_000 });
    const control = chat.locator('.viewed-images').filter({ hasText: '已查看 1 张图片' });
    await expect(control.getByAltText('control.png')).toBeVisible();
    const gallery = chat.locator('.viewed-images').filter({ hasText: '已查看 6 张图片' });
    const load = gallery.getByRole('button', { name: '加载工作区外的 6 张图片' });
    await expect(load).toBeVisible();
    await expect(gallery.locator('img')).toHaveCount(0);
    await chat.locator('.turn-fold').click();
    await chat.locator('.tool-call-group-details > summary').last().click();
    await expect(chat.getByText('far.jpg', { exact: true }).first()).toBeVisible();
    await chat.screenshot({ path: info.outputPath('viewed-images-pending.png'), animations: 'disabled' });
    await load.press('Enter');
    await expect.poll(() => gallery.locator('img').evaluateAll((images: HTMLImageElement[]) =>
      images.map(image => image.naturalWidth === 160 && image.clientHeight === 80 ? image.alt : null)
    )).toEqual(files);
    await chat.screenshot({ path: info.outputPath('viewed-images.png'), animations: 'disabled' });
    await gallery.getByRole('button', { name: /near\.jpg/ }).click();
    const viewer = win.getByRole('dialog', { name: '图片查看' });
    await expect(viewer.getByAltText('near.jpg')).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await win.reload();
    await expect(load).toBeVisible();
    await expect(gallery.locator('img')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
