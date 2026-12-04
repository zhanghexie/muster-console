import { _electron, expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('工作区设置移除自动合入与旧IPC，隔离准备命令仍可编辑', async ({}, info) => {
  test.setTimeout(120_000);
  const project = path.resolve(__dirname, '../..');
  const cwd = info.outputPath('isolated-profile');
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const workspaces = ['settings-ws', 'other-ws'].map(id => ({ id, name: id, path: path.join(cwd, id) }));
  for (const workspace of workspaces) fs.mkdirSync(workspace.path, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', themeId: 'dark',
    workspace: workspaces[0].path, workspaces, activeWorkspaceId: workspaces[0].id,
    mcp: { enabled: false, servers: [] } }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
  const env = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => typeof item[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
  env.MUSTER_SANDBOX = '1';
  env.MUSTER_INSTANCE_ID = `workspace-settings-e2e-${process.pid}`;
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
  const app = await launch();
  try {
    const page = await app.firstWindow();
    const dialog = await edit(page);
    await expect(dialog.getByRole('checkbox', { name: '自动合入' })).toHaveCount(0);
    await expect(dialog.getByRole('list', { name: '最近合入记录' })).toHaveCount(0);
    expect(await page.evaluate(() => ({
      read: 'getAutoMerge' in window.api.workspaces,
      write: 'setAutoMerge' in window.api.workspaces
    }))).toEqual({ read: false, write: false });
    await dialog.getByRole('button', { name: '隔离准备命令', exact: true }).click();
    await dialog.getByRole('button', { name: '为 工作区 添加命令', exact: true }).click();
    const command = dialog.getByRole('textbox', { name: '工作区：命令 1' });
    await command.fill('echo workspace-settings-regression');
    await dialog.getByRole('button', { name: '保存准备命令', exact: true }).click();
    await expect(dialog.getByText('准备命令已保存，创建隔离任务时执行。')).toBeVisible();
    expect((await page.evaluate(() => window.api.workspaces.getWorktreePreparation('settings-ws'))).commands)
      .toEqual(['echo workspace-settings-regression']);
    await dialog.screenshot({ path: info.outputPath('workspace-settings-dark.png'), animations: 'disabled' });
    await page.evaluate(() => window.api.themes.activate('light'));
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(790, 630); });
    await expect(command).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: '自动合入' })).toHaveCount(0);
    await dialog.screenshot({ path: info.outputPath('workspace-settings-light.png'), animations: 'disabled' });
  } finally {
    await app.close().catch(() => {});
  }
});
