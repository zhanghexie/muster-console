import { test, expect, _electron } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('publishes an untracked branch through the selected remote', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  const origin = path.join(info.outputDir, 'origin.git'), fork = path.join(info.outputDir, 'fork.git');
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(userData, { recursive: true });
  const config = path.join(info.outputDir, 'empty.gitconfig'); fs.writeFileSync(config, '');
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && !entry[0].startsWith('GIT_')));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  Object.assign(env, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `git-publish-${process.pid}` });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
  git(info.outputDir, 'init', '-q', '--bare', origin);
  git(info.outputDir, 'init', '-q', '--bare', fork);
  git(root, 'init', '-q', '-b', 'topic');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Publish this commit', '--allow-empty');
  git(root, 'remote', 'add', 'origin', origin); git(root, 'remote', 'add', 'fork', fork);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: 'publish',
    workspaces: [{ id: 'publish', name: 'Publish fixture', path: root }], mcp: { enabled: false }, webAccess: { enabled: false } }));
  const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env });
  try {
    const win = await app.firstWindow();
    await win.emulateMedia({ reducedMotion: 'reduce' });
    const pageErrors: string[] = [];
    win.on('pageerror', error => pageErrors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1450, 900));
    await win.locator('.app-shell').waitFor();
    await win.getByRole('button', { name: '展开右侧栏', exact: true }).click();
    const pane = win.locator('.right-workspace');
    await pane.getByRole('tab', { name: 'Git', exact: true }).click();
    await pane.getByRole('tree', { name: '仓库' }).getByRole('treeitem', { name: /^workspace\b/ }).click();
    await pane.getByRole('button', { name: 'Push', exact: true }).click();
    await pane.getByRole('button', { name: '发布分支', exact: true }).click();
    const dialog = win.getByRole('dialog', { name: '发布分支', exact: true });
    const confirm = dialog.getByRole('button', { name: '发布分支', exact: true });
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await dialog.getByRole('combobox', { name: '选择远端' }).click();
    await win.getByRole('option', { name: 'fork', exact: true }).click();
    await expect(dialog).toContainText('将 topic 发布到 fork');
    expect(git(fork, 'for-each-ref')).toBe('');
    await win.screenshot({ path: info.outputPath('publish-dark.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850, 690));
    const publish = pane.getByRole('button', { name: '发布分支', exact: true });
    await expect(publish).toBeInViewport({ ratio: 1 });
    await publish.click();
    await dialog.getByRole('combobox', { name: '选择远端' }).click();
    await win.getByRole('option', { name: 'fork', exact: true }).click();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await win.screenshot({ path: info.outputPath('publish-light-narrow.png'), animations: 'disabled' });
    await confirm.click();
    await expect(pane.getByRole('button', { name: 'Git 操作详情', exact: true })).toHaveAccessibleDescription(/推送成功/);
    expect(git(fork, 'rev-parse', 'refs/heads/topic')).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(git(origin, 'for-each-ref')).toBe('');
    expect(git(root, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('fork/topic');
    expect(pageErrors).toEqual([]);
  } finally { await app.close(); }
});
