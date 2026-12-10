import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, repoRoot, test } from './fixtures/electron';

test.use({ isolatedSandbox: true });

test('扩展草稿按作用域确认发布，一键打包从项目顶栏在绑定终端运行 npm', async ({ appCtx }, info) => {
  const platform = {
    darwin: { label: 'macOS', script: 'build:mac', shellProfileId: 'zsh' },
    win32: { label: 'Windows', script: 'build:win', shellProfileId: 'powershell' },
    linux: { label: 'Linux', script: 'build:linux', shellProfileId: 'bash' }
  }[process.platform as 'darwin' | 'win32' | 'linux'];
  test.skip(!platform, '打包终端支持 macOS、Windows 和 Linux');

  const { app, win } = appCtx;
  // The isolated app fixture removes this directory after the terminal exits.
  const sandbox = await app.evaluate(() => process.cwd());
  const project = await realpath(await mkdtemp(path.join(sandbox, '打包项目 ')));
  const packagePath = path.join(project, 'package.json');
  const marker = path.join(project, 'built.json');
  await mkdir(path.join(project, 'node_modules', 'electron-builder'), { recursive: true });
  await writeFile(packagePath, JSON.stringify({
    name: 'build-package-e2e', version: '1.2.3', scripts: { [platform.script]: 'node build.cjs' }
  }));
  await writeFile(path.join(project, 'build.cjs'), `require('node:fs').writeFileSync('built.json', JSON.stringify({
    cwd: process.cwd(), version: require('./package.json').version
  }));`);

  const directory = path.join(repoRoot, 'resources', 'extensions', 'build-package');
  const token = await win.evaluate(async projectRoot => {
    const { ok, activeWorkspaceId: workspaceId, message } = await window.api.workspaces.open(projectRoot);
    if (!ok || !workspaceId) throw new Error(message || '未能打开打包测试项目');
    const worker = await window.api.sessions.create({ cwd: projectRoot, workspaceId, runtime: 'pi', force: true, name: '扩展创作回归' });
    if (!worker.statusToken) throw new Error('扩展创作会话缺少宿主工具凭据');
    return worker.statusToken;
  }, project);
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const discovery = path.join(userData, 'shell-api.json');
  await expect.poll(() => existsSync(discovery)).toBe(true);
  const { toolUrl } = JSON.parse(await readFile(discovery, 'utf8')) as { toolUrl: string };
  const author = async (action: string, params: Record<string, unknown>) => {
    const response = await fetch(toolUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'host.extensions.run', arguments: { action, params } }), signal: AbortSignal.timeout(15_000) });
    const receipt = await response.json() as { ok: boolean; result?: Record<string, unknown>; error?: string };
    if (!response.ok || !receipt.ok || !receipt.result) throw new Error(receipt.error || `Extension action failed (${response.status})`);
    return receipt.result;
  };
  const draft = await author('create', { id: 'build-package', scope: 'project' });
  expect(draft.draftId).toEqual(expect.any(String));
  for (const file of ['extension.json', 'command.mjs', 'README.md']) {
    await author('write', { draftId: draft.draftId, path: file, text: await readFile(path.join(directory, file), 'utf8') });
  }
  expect(await author('submit', { draftId: draft.draftId })).toMatchObject({ status: 'published', fingerprint: expect.any(String) });
  await expect(win.getByTestId('confirm-mask')).toHaveCount(0);
  await win.evaluate(async () => {
    await window.api.config.update({ locale: 'zh-CN' });
    await window.api.themes.activate('dark');
  });
  await win.getByRole('listitem').filter({ hasText: '扩展管理' }).click();
  await win.getByRole('tab', { name: /^项目扩展/ }).click();
  const manager = win.locator('.ext-extension-manager');
  const row = manager.getByRole('article').filter({ hasText: '一键打包' });
  const activation = row.getByRole('switch', { name: '启用 一键打包' });
  await expect(row.getByText('已禁用', { exact: true })).toBeVisible();
  await expect(activation).not.toBeChecked();
  await expect(row.getByText(/待审核|审核中|审核未通过/)).toHaveCount(0);
  await manager.screenshot({ path: info.outputPath('local-extension-disabled-dark.png'), animations: 'disabled' });
  await activation.click();
  await expect(activation).toBeChecked();
  await expect(win.getByTestId('confirm-mask')).toHaveCount(0);

  const toolbar = win.getByRole('button', { name: '一键打包', exact: true });
  const trustDialog = win.getByRole('dialog', { name: '允许运行「一键打包」？' });
  const dialog = win.getByRole('dialog', { name: '一键打包 · Agent 提问' });
  const next = dialog.getByRole('button', { name: '确定', exact: true });
  const openPlatform = async (): Promise<void> => {
    await expect(dialog.getByRole('textbox')).toHaveValue('1.2.4');
    await next.click();
    await expect(dialog.getByText('选择目标平台', { exact: true })).toBeVisible();
  };

  await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
  const before = await win.evaluate(() => window.api.sessions.list());
  await toolbar.click();
  await expect(trustDialog).toHaveCount(0);
  await openPlatform();
  await win.screenshot({ path: info.outputPath('toolbar-build-dark.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(toolbar).toBeEnabled();
  await expect(win.getByText(/Question was aborted before the user answered/)).toHaveCount(0);
  expect((await win.evaluate(() => window.api.sessions.list())).sessions.map(session => session.id))
    .toEqual(before.sessions.map(session => session.id));
  expect(JSON.parse(await readFile(packagePath, 'utf8')).version).toBe('1.2.3');

  await win.evaluate(() => window.api.themes.activate('light'));
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1100, 720));
  await expect(row.getByText('已启用', { exact: true })).toBeVisible();
  await manager.screenshot({ path: info.outputPath('local-extension-enabled-light.png'), animations: 'disabled' });
  await toolbar.click();
  await openPlatform();
  await expect(trustDialog).toHaveCount(0);
  await win.screenshot({ path: info.outputPath('toolbar-build-light.png'), animations: 'disabled' });
  await expect(dialog.getByRole('radio').first()).toHaveText(`${platform.label}当前平台（默认）`);
  await dialog.getByRole('radio').first().click();
  await next.click();
  await expect(dialog.getByText(`确认执行打包命令？ npm version 1.2.4 --no-git-tag-version && npm run ${platform.script}`, { exact: true })).toBeVisible();
  await dialog.getByRole('radio', { name: '确认', exact: true }).click();
  await next.click();

  await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true);
  expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual({ cwd: project, version: '1.2.4' });
  const state = await win.evaluate(() => window.api.sessions.list());
  expect(state.sessions.find(session => session.id === state.activeId)).toMatchObject({
    name: '一键打包 v1.2.4', cwd: project, shellProfileId: platform.shellProfileId
  });

  await test.step('取消全局发布后草稿仍可编辑', async () => {
    const id = 'e2e-publish-confirmation';
    const { draftId } = await author('create', { id, scope: 'global' });
    const manifest = { id, name: '发布确认测试', scope: 'global', surface: { kind: 'sidebar', entry: 'panel.html' },
      domain: { entry: 'domain.mjs', queries: [], commands: [], events: [] }, permissions: [] };
    await author('write', { draftId, path: 'extension.json', text: JSON.stringify(manifest) });
    await author('write', { draftId, path: 'panel.html', text: '<p>Publish confirmation fixture</p>' });
    await author('write', { draftId, path: 'domain.mjs', text: 'export function createDomainRuntime() { return { getSnapshot: async () => ({ version: 1, state: {}, availableCommands: [], capturedAt: new Date().toISOString() }) }; }' });
    const installed = path.join(userData, 'extensions', 'global', id);

    let settled = false;
    const submission = author('submit', { draftId }).finally(() => { settled = true; });
    void submission.catch(() => {});
    const confirmation = win.getByRole('dialog', { name: '发布全局扩展', exact: true });
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(id);
    await expect(confirmation).toContainText(/package-extension:[a-f0-9]{64}/);
    const fingerprint = (await confirmation.innerText()).match(/package-extension:[a-f0-9]{64}/)?.[0];
    expect(settled).toBe(false);
    expect(existsSync(installed)).toBe(false);
    await win.screenshot({ path: info.outputPath('global-extension-confirmation.png'), animations: 'disabled' });
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    expect(await submission).toMatchObject({ status: 'cancelled', fingerprint });
    await expect(confirmation).toBeHidden();
    expect(existsSync(installed)).toBe(false);
    expect(await author('list', { scope: 'global', id })).toMatchObject({ total: 0, global: [] });
    expect(await author('write', { draftId, path: 'panel.html', text: '<p>Edited after refusing publication</p>' }))
      .toMatchObject({ draftId, path: 'panel.html' });
  });

  const otherProject = await realpath(await mkdtemp(path.join(sandbox, '另一项目 ')));
  await win.evaluate(async projectRoot => {
    const result = await window.api.workspaces.open(projectRoot);
    if (!result.ok) throw new Error(result.message || '未能打开另一项目');
  }, otherProject);
  await expect(toolbar).toHaveCount(0);
});
