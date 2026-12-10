import { test, expect, _electron } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

test('workbench shortcuts open the scoped split picker, fill a slot and close the active view', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const root = info.outputPath('workspace');
  const otherRoot = info.outputPath('other-workspace');
  const userData = info.outputPath('.dev-sandbox/userData');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(otherRoot, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(root, 'notes.txt'), 'Keyboard test file\n');
  fs.writeFileSync(path.join(root, 'preview.html'), '<!doctype html><title>Keyboard frame</title><button>Focus HTML preview</button>');
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', themeId: 'dark',
    activeWorkspaceId: 'shortcut', workspaces: [
      { id: 'shortcut', name: '快捷键验收', path: root, accentOff: true },
      { id: 'other', name: '另一工作区', path: otherRoot }
    ],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] } }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `view-shortcuts-${process.pid}` } as Record<string, string>;
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
  const server = http.createServer((_req, res) => res.end('<!doctype html><title>Keyboard guest</title><input aria-label="Guest editor">'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env }).catch(error => {
    server.close();
    throw error;
  });
  try {
    const page = await app.firstWindow();
    const resize = (width: number) => app.evaluate(({ BrowserWindow }, next) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(500, 600);
      window.setSize(next, 820);
      window.show();
      window.focus();
    }, width);
    await resize(1450);
    await page.locator('.app-shell').waitFor();
    const { ids, foreignId } = await page.evaluate(async ({ cwd, otherCwd }) => {
      const options = { cwd, workspaceId: 'shortcut', runtime: 'pi', force: true };
      const a = await window.api.sessions.create({ ...options, name: '快捷会话甲' });
      const b = await window.api.sessions.create({ ...options, name: '快捷会话乙' });
      const foreign = await window.api.sessions.create({
        ...options, cwd: otherCwd, workspaceId: 'other', name: '快捷会话外区', activate: false
      });
      await window.api.sessions.select(a.id);
      return { ids: [a.id, b.id], foreignId: foreign.id };
    }, { cwd: root, otherCwd: otherRoot });
    const handle = (slot: number) => page.getByTestId(`center-pane-handle-${slot}`);
    const center = page.getByTestId('center-panel');
    const picker = center.getByRole('searchbox', { name: '搜索会话、终端或工具' });
    const close = () => page.keyboard.press('Control+Shift+w');
    await expect(handle(0)).toHaveAttribute('aria-label', '快捷会话甲：分屏操作');
    await handle(0).press('Control+\\');
    await expect(picker).toBeFocused();
    await expect(page.getByTestId(`center-snap-fill-1-${ids[1]}`)).toBeVisible();
    await expect(page.getByTestId(`center-snap-fill-1-${foreignId}`)).toHaveCount(0);
    await page.keyboard.type('zzz');
    await expect(picker).toHaveValue('zzz');
    await page.screenshot({ path: info.outputPath('dark-split-input.png'), animations: 'disabled' });
    await picker.fill('快捷会话乙');
    await page.getByTestId(`center-snap-fill-1-${ids[1]}`).click({ timeout: 5000 });
    await handle(1).press('Control+Shift+w');
    await expect(center).not.toHaveClass(/is-split/);
    await expect(handle(0)).toHaveAttribute('aria-label', '快捷会话甲：分屏操作');

    await test.step('create a terminal in the empty slot without selecting it as the primary session', async () => {
      await handle(0).press('Control+\\');
      await expect(picker).toBeFocused();
      await center.getByRole('button', { name: '新建终端', exact: true }).click();
      await page.getByRole('dialog', { name: '选择 Shell' }).locator('.split-shell-list button').first().click();
      await expect(picker).toHaveCount(0);
      const state = await page.evaluate(() => window.api.sessions.list());
      const created = state.sessions.filter(session => ![...ids, foreignId].includes(session.id));
      expect(state.activeId).toBe(ids[0]);
      expect(created).toHaveLength(1);
      expect(created[0].workspaceId).toBe('shortcut');
      await expect(handle(1)).toHaveAttribute('aria-label', `${created[0].name}：分屏操作`);
      await handle(1).press('Control+Shift+w');
      await expect(center).not.toHaveClass(/is-split/);
    });

    await resize(540);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(560);
    await page.evaluate(() => window.api.themes.activate('light'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await handle(0).press('Control+\\');
    await expect(center).toHaveClass(/is-split-narrow/);
    await expect(picker).toBeFocused();
    await page.screenshot({ path: info.outputPath('light-narrow-split-input.png'), animations: 'disabled' });
    await close();
    await expect(center).not.toHaveClass(/is-split/);
    await handle(0).press('Control+Shift+w');
    await expect(center.getByText('还没有选中会话')).toBeVisible();
    expect(await page.evaluate(async created => {
      const { activeId, sessions } = await window.api.sessions.list();
      return { activeId, retained: sessions.filter(session => created.includes(session.id) && !session.archived).length };
    }, ids)).toEqual({ activeId: null, retained: 2 });

    await resize(1450);
    await page.locator('.app-key-sink').press('ArrowRight');
    await expect(page.locator('.main-view')).toHaveClass(/\bh-git\b/);
    const pane = page.locator('.right-workspace');
    const tabs = pane.getByRole('tablist', { name: '内容标签页' });
    const files = pane.getByRole('tablist', { name: '资源面板' }).getByRole('tab', { name: '文件', exact: true });
    const file = (name: string) => pane.locator(`.right-resource-page.is-shown .file-tree-row[title="${name}"]`);
    await files.click();
    await file('notes.txt').dblclick();
    const fileTab = tabs.getByRole('tab', { name: /notes\.txt/ });
    await expect(fileTab).toHaveAttribute('aria-selected', 'true');
    await fileTab.press('Control+Shift+w');
    await expect(fileTab).toHaveCount(0);
    await files.click();
    await file('preview.html').click();
    const iframeButton = page.frameLocator('iframe.file-editor-preview-html:visible').getByRole('button', { name: 'Focus HTML preview' });
    await iframeButton.focus();
    await expect(iframeButton).toBeFocused();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control', 'shift'] });
    });
    await expect(tabs.getByRole('tab', { name: /preview\.html/ })).toHaveCount(0);

    const browser = await page.evaluate(url => window.api.browser.open({ url, workspaceId: 'shortcut', scope: 'workspace' }), url);
    const guest = pane.locator(`webview[data-tab-id="${browser.id}"]`);
    await expect(guest).toHaveAttribute('data-browser-presentation', 'foreground');
    const readGuestId = () => guest.evaluate(element => (element as Electron.WebviewTag).getWebContentsId());
    await expect.poll(async () => { try { return await readGuestId(); } catch { return 0; } }).toBeGreaterThan(0);
    await expect.poll(() => guest.evaluate(element => (element as Electron.WebviewTag).getURL())).toBe(url);
    await guest.evaluate(element => (element as Electron.WebviewTag).focus());
    await expect(guest).toBeFocused();
    await app.evaluate(({ webContents }, guestId) => {
      const tab = webContents.fromId(guestId);
      if (!tab) throw new Error('Browser guest disappeared before keyboard input');
      tab.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control', 'shift'] });
    }, await readGuestId());
    await expect(guest).toHaveCount(0);
  } finally {
    try { await app.close(); } finally { server.close(); }
  }
});
