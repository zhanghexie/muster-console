import { test as base, expect, _electron } from '@playwright/test';
import type { AppContext } from './fixtures/electron';
import { WORKSPACE_ACCENTS, NEUTRAL_ACCENT } from '../../src/shared/workspaceAccent';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// 只测试外观配置，不重置共享开发沙盒，也不继承个人配置。
const repoRoot = path.resolve(__dirname, '../..');
const test = base.extend<{}, { appCtx: AppContext }>({
  appCtx: [async ({}, use) => {
    fs.mkdirSync(path.join(repoRoot, '.tmp'), { recursive: true });
    const cwd = fs.mkdtempSync(path.join(repoRoot, '.tmp/e2e-accent-'));
    const userData = path.join(cwd, '.dev-sandbox/userData');
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', themeId: 'dark', uiFont: 'oppo', activeWorkspaceId: 'demo-playground',
      workspaces: [], mcp: { enabled: false, servers: [] }
    }));
    fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    env.MUSTER_SANDBOX = '1';
    env.MUSTER_INSTANCE_ID = path.basename(cwd);
    for (const key of ['MUSTER_NO_SANDBOX', 'MUSTER_DEV_MOBILE_WS', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
    const app = await _electron.launch({ executablePath: createRequire(__filename)('electron'), args: [repoRoot], cwd, env, timeout: 60_000 });
    try {
      const win = await app.firstWindow();
      const consoleErrors: string[] = [];
      win.on('pageerror', e => consoleErrors.push(e.message));
      await win.waitForSelector('.app-shell', { timeout: 60_000 });
      await use({ app, win, consoleErrors });
    } finally {
      await app.evaluate(({ app }) => app.exit()).catch(() => {});
      await app.close().catch(() => {});
    }
  }, { scope: 'worker' }]
});

test('主题色设置：全局/工作区作用域、恢复继承与重载后渲染', async ({ appCtx }, testInfo) => {
  const page = appCtx.win;
  const globalAccent = WORKSPACE_ACCENTS[0];
  const workspaceAccent = WORKSPACE_ACCENTS[4];
  const currentAccent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ws-accent').trim());
  const openAppearance = async () => {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
  };
  const ids = await page.evaluate(async () => {
    const cfg = await window.api.config.get();
    const active = cfg.activeWorkspaceId;
    const other = cfg.workspaces.find(w => w.id !== active)!.id;
    await window.api.config.update({ locale: 'zh-CN', workspaceAccentDefault: { accent: '#8b7bff', enabled: true } });
    await window.api.workspaces.update(active, { accent: null, accentOff: false });
    await window.api.workspaces.update(other, { accent: '#f06a8a', accentOff: false });
    return { active, other };
  });
  await openAppearance();
  const section = page.locator('[data-settings-item="appearance-accent"]');
  await expect(section).toBeVisible();
  await section.getByRole('button', { name: globalAccent, exact: true }).click();
  await expect.poll(currentAccent).toBe(globalAccent);
  const otherAccent = await page.evaluate(async id => (await window.api.config.get()).workspaces.find(w => w.id === id)?.accent, ids.other);
  expect(otherAccent).toBe('#f06a8a');
  await section.getByRole('button', { name: '仅当前工作区', exact: true }).click();
  await section.getByRole('button', { name: workspaceAccent, exact: true }).click();
  await expect.poll(currentAccent).toBe(workspaceAccent);
  // 控件等待主进程保存成功后才提交 checked；click + 自动重试断言覆盖完整 IPC 往返。
  await section.getByRole('checkbox', { name: '启用主题色' }).click();
  await expect(section.getByRole('checkbox', { name: '启用主题色' })).not.toBeChecked();
  await expect.poll(currentAccent).toBe(NEUTRAL_ACCENT);
  const frame = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const value = (key: string) => css.getPropertyValue(key).trim().toLowerCase();
    return { actual: value('--workspace-frame-color'), base: value('--bg-frame'), tint: value('--workspace-native-tint') };
  });
  expect(frame.base).not.toBe('');
  expect(frame.actual).toBe(frame.base);
  expect(frame.tint).toBe('transparent');
  await section.getByRole('checkbox', { name: '启用主题色' }).click();
  await expect(section.getByRole('checkbox', { name: '启用主题色' })).toBeChecked();
  await expect.poll(currentAccent).toBe(workspaceAccent);
  await page.screenshot({ path: testInfo.outputPath('accent-workspace.png') });
  await section.getByRole('button', { name: '恢复跟随全局', exact: true }).click();
  await expect.poll(currentAccent).toBe(globalAccent);
  await page.reload();
  await expect(page.locator('.app-shell')).toBeVisible();
  await expect.poll(currentAccent).toBe(globalAccent);
  const cfg = await page.evaluate(() => window.api.config.get());
  expect(cfg.workspaceAccentDefault).toEqual({ accent: globalAccent, enabled: true });
  expect(cfg.workspaces.find(w => w.id === ids.active)?.accent).toBeUndefined();
  await openAppearance();
  await section.scrollIntoViewIfNeeded();
  await page.mouse.move(1200, 18);
  await page.screenshot({ path: testInfo.outputPath('accent-global.png') });
  await page.evaluate(() => window.api.themes.activate('light', { scope: 'workspace' }));
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: testInfo.outputPath('accent-light.png') });
  const customLayout = await section.locator('.workspace-accent-custom').evaluate(el => {
    const label = el.getBoundingClientRect();
    const input = el.querySelector('input')!.getBoundingClientRect();
    return { direction: getComputedStyle(el).flexDirection, height: label.height, inputCenter: input.y + input.height / 2, center: label.y + label.height / 2 };
  });
  expect(customLayout.direction).toBe('row');
  expect(Math.abs(customLayout.inputCenter - customLayout.center)).toBeLessThan(2);
  expect(appCtx.consoleErrors).toEqual([]);
});
