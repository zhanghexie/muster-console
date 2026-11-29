import { _electron, expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('桌面工作区默认开启自动合入，关闭后重启仍保持关闭', async ({}, info) => {
  test.setTimeout(120_000);
  const project = path.resolve(__dirname, '../..');
  const cwd = info.outputPath('isolated-profile');
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const workspaces = ['auto-merge-ws', 'other-ws'].map(id => ({ id, name: id, path: path.join(cwd, id) }));
  for (const workspace of workspaces) fs.mkdirSync(workspace.path, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', themeId: 'dark',
    workspace: workspaces[0].path, workspaces, activeWorkspaceId: workspaces[0].id,
    mcp: { enabled: false, servers: [] } }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
  const env = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => typeof item[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
  env.MUSTER_SANDBOX = '1';
  env.MUSTER_INSTANCE_ID = `auto-merge-e2e-${process.pid}`;
  const launch = () => _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd, env });
  const edit = async (page: Page) => {
    await page.locator('.app-shell').waitFor({ timeout: 60_000 });
    await page.evaluate(() => window.api.app.bootWait());
    await page.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active .agent-float-avatar').click({ button: 'right' });
    await page.locator('#ctx-item-workspace-edit').click();
    const dialog = page.getByRole('dialog', { name: '编辑工作区' });
    await dialog.getByRole('button', { name: '更多设置' }).click();
    return dialog;
  };
  let app = await launch();
  try {
    let page = await app.firstWindow();
    let dialog = await edit(page);
    let toggle = dialog.getByRole('checkbox', { name: '自动合入' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeChecked();
    await dialog.screenshot({ path: info.outputPath('automatic-integration-on-dark.png'), animations: 'disabled' });
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    expect((await page.evaluate(() => window.api.workspaces.getAutoMerge('other-ws'))).policy.enabled).toBe(true);

    await page.evaluate(() => { void window.api.app.quit(); }).catch(() => {});
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    dialog = await edit(page);
    toggle = dialog.getByRole('checkbox', { name: '自动合入' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    expect((await page.evaluate(() => window.api.workspaces.getAutoMerge('auto-merge-ws'))).policy).toMatchObject({ enabled: false, revision: 1 });
    await page.evaluate(() => window.api.themes.activate('light'));
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(790, 630); });
    await dialog.screenshot({ path: info.outputPath('automatic-integration-off-light.png'), animations: 'disabled' });
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect((await page.evaluate(() => window.api.workspaces.getAutoMerge('auto-merge-ws'))).policy.revision).toBe(2);
  } finally {
    await app.close().catch(() => {});
  }
});
