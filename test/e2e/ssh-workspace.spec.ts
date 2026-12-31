import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { runDeviceTasks } from './fixtures/device-dispatch';
import { sshWorkspaceServer } from '../helpers/ssh-workspace-server';
import { PRODUCT_SSH_HOME_DIR } from '../../src/shared/productIdentity';

// Both ends are real, independent desktop hosts. Do not reset the shared dev sandbox.
async function desktop(root: string, role: 'host' | 'client') {
  const cwd = path.join(root, role);
  const home = path.join(cwd, 'home');
  const data = path.join(cwd, '.dev-sandbox', 'userData');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: 'demo-playground', workspaces: [],
    mcp: { enabled: false, servers: [] }
  }));
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'),
    LOCALAPPDATA: path.join(home, 'Local'), XDG_CONFIG_HOME: path.join(home, 'config'),
    MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(root) + '-' + role,
    MUSTER_WEB: role === 'host' ? '1' : '0', MUSTER_WEB_HOST: '127.0.0.1', MUSTER_WEB_PORT: '0'
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX',
    'MUSTER_DEV_MOBILE_WS', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_SSH_DISCOVERY']) delete env[key];
  const app = await _electron.launch({
    executablePath: require('electron'), args: [path.resolve(__dirname, '../..'), '--disable-gpu'], cwd, env
  });
  return { app, data, home };
}

async function stop(app?: ElectronApplication) {
  if (!app) return;
  await app.evaluate(({ app }) => app.exit()).catch(() => {});
  await app.close().catch(() => {});
}

async function state(page: Page) {
  return page.evaluate(async () => {
    const result = await window.api.sshWorkspace.list();
    if (!result.ok) throw new Error(result.error);
    return result.profiles.map(profile => profile.state);
  });
}

async function openCreateWorkspace(page: Page) {
  const header = page.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-header').first();
  await expect(header).toBeVisible();
  await expect(header).not.toContainText('SSH');
  // A second Electron instance can reclaim the pointer during native window startup.
  // Use the header's keyboard focus path to keep the revealed controls available.
  await header.locator('.agent-ws-stack-label').hover();
  await header.locator('.agent-ws-overview-btn').focus();
  await expect(header.getByRole('button', { name: /SSH/ })).toHaveCount(0);
  await header.getByRole('button', { name: '新建工作区', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建工作区', exact: true });
  await expect(create).toBeVisible();
  return create;
}

async function openSshWorkspace(page: Page) {
  const create = await openCreateWorkspace(page);
  await create.getByRole('button', { name: '打开远程工作区', exact: true }).click();
}

test.use({ trace: 'off' });
test('SSH opens a running host, preserves a draft across reconnect and leaves host sessions and tasks intact', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-ssh-e2e-'));
  let server: Awaited<ReturnType<typeof sshWorkspaceServer>> | undefined;
  let peer: ElectronApplication | undefined;
  let local: ElectronApplication | undefined;
  try {
    ({ app: peer } = await desktop(root, 'host'));
    const host = await peer.firstWindow();
    await expect(host.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => host.evaluate(async () => (await window.api.webAccess.status()).running)).toBe(true);
    const gateway = await host.evaluate(() => window.api.webAccess.status());
    const sessionId = await host.evaluate(async () => {
      const { activeWorkspaceId } = await window.api.workspaces.list();
      const updated = await window.api.workspaces.update(activeWorkspaceId, { name: 'SSH 远端项目' });
      if (!updated.ok) throw new Error('Could not prepare the remote fixture workspace');
      const session = await window.api.sessions.create({ name: 'SSH 远端会话', runtime: 'pi', guiMode: 'ask', force: true });
      await window.api.sessions.select(session.id);
      await window.api.boardTodos.save({ name: 'SSH 远端任务', task: '保留在远端', runtime: 'pi',
        surface: 'chat', advanced: {}, isolate: false });
      return session.id;
    });
    server = await sshWorkspaceServer(gateway.port);
    const client = await desktop(root, 'client');
    local = client.app;
    const win = await local.firstWindow();
    await expect(win.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    await openSshWorkspace(win);
    const dialog = win.locator('dialog.ssh-ws-dialog[open]');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const credentials = async (link = gateway.urls[0]) => {
      await dialog.getByLabel('SSH 登录密码').fill(server!.facts.password);
      await dialog.getByLabel('远端集序网址').fill(link);
    };
    await dialog.getByLabel('SSH 主机', { exact: true }).fill('127.0.0.1');
    await dialog.getByLabel('SSH 端口').fill(String(server.port));
    await dialog.getByLabel('SSH 用户名').fill('demo');
    await button('手动输入网址').click();
    await credentials();
    await button('连接').click();
    await expect(dialog.locator('.ssh-ws-check code')).toHaveText(server.fingerprint);
    expect(server.facts.attempts).toBe(0);
    const windowPromise = local.waitForEvent('window', { timeout: 20_000 });
    await button('已核对，信任并连接').click();
    const remote = await windowPromise;
    const handshakePorts: string[] = [];
    remote.on('websocket', socket => handshakePorts.push(new URL(socket.url()).port));
    await expect.poll(async () => {
      const error = await dialog.locator('.ssh-ws-error').allTextContents();
      return error.length ? error : state(win);
    }, { timeout: 46_000 }).toEqual(['connected']);
    await expect(dialog).toHaveCount(0);
    await expect(win.getByRole('dialog', { name: '新建工作区' })).toHaveCount(0);
    await expect(remote.locator('.app-shell')).toBeVisible({ timeout: 20_000 });
    const remoteCreate = await openCreateWorkspace(remote);
    await expect(remoteCreate.getByRole('button', { name: /SSH|打开远程工作区/ })).toHaveCount(0);
    await remoteCreate.getByRole('button', { name: '取消', exact: true }).click();
    await expect(remoteCreate).toHaveCount(0);
    const activeWorkspace = '.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active';
    await expect(remote.locator(activeWorkspace).first()).toContainText('SSH 远端项目');
    await expect(host.locator(activeWorkspace).first()).toContainText('SSH 远端项目');
    await expect(win.locator(activeWorkspace).first()).not.toContainText('SSH 远端项目');
    const remoteWindow = await local.browserWindow(remote);
    expect(await remoteWindow.evaluate(win => win.getTitle())).toContain('SSH · demo@127.0.0.1:' + server.port);
    expect(await remoteWindow.evaluate(win => win.getTitle())).toContain('网页端口 ' + gateway.port);
    expect(await remoteWindow.evaluate(win => win.webContents.session.isPersistent())).toBe(false);
    expect(remote.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(new URL(remote.url()).port).not.toBe(String(gateway.port));
    expect((await fetch(remote.url())).status).toBe(403);
    expect(await remote.evaluate(() => window.open(location.href, '_blank') === null)).toBe(true);
    expect(await remote.evaluate(token => ({
      credentials: document.cookie.includes(token) || localStorage.getItem('muster.web.token') !== null,
      native: 'require' in window || 'process' in window
    }), gateway.token)).toEqual({ credentials: false, native: false });
    expect(await remote.evaluate(async () => {
      try { return (await window.api.sshWorkspace.list()).ok; }
      catch { return false; }
    })).toBe(false);
    expect(await remote.evaluate(async () => (await window.api.boardTodos.list()).some(task => task.name === 'SSH 远端任务'))).toBe(true);
    expect(await win.evaluate(async () => (await window.api.boardTodos.list()).some(task => task.name === 'SSH 远端任务'))).toBe(false);
    expect(await win.evaluate(async id => (await window.api.sessions.list()).sessions.some(item => item.id === id), sessionId)).toBe(false);
    const row = remote.locator('[data-session-row="' + sessionId + '"]');
    await expect(row).toContainText('SSH 远端会话');
    await remote.evaluate(id => window.api.sessions.rename(id, 'SSH 已接手'), sessionId);
    await expect(host.locator('[data-session-row="' + sessionId + '"]')).toContainText('SSH 已接手');
    const editor = remote.locator('.agent-chat-view[data-session-id="' + sessionId + '"].is-shown .composer-editable').first();
    await editor.fill('未发送的本地草稿');
    const record = fs.readFileSync(path.join(client.data, 'ssh-workspaces.json'), 'utf8');
    expect([gateway.token, server.facts.password].some(secret => record.includes(secret))).toBe(false);

    server.drop();
    await expect.poll(() => state(win)).toEqual(['interrupted']);
    await openSshWorkspace(win);
    await button('重新连接').click();
    await credentials();
    await button('重新连接').click();
    await expect.poll(() => state(win), { timeout: 45_000 }).toEqual(['connected']);
    await expect(dialog).toHaveCount(0);
    await expect(editor).toContainText('未发送的本地草稿');
    expect(await remote.evaluate(async id => (await window.api.sessions.list()).sessions.some(item => item.id === id), sessionId)).toBe(true);
    // The host can revoke a browser credential without rotating its SSH host key.
    const rotated = await host.evaluate(() => window.api.webAccess.rotate());
    if (!rotated.ok || !rotated.status) throw new Error('Could not rotate the fixture gateway credential');
    await expect.poll(() => state(win)).toEqual(['interrupted']);
    await openSshWorkspace(win);
    await button('重新连接').click();
    await credentials();
    await button('重新连接').click();
    await expect(dialog.locator('form [role=alert]')).toContainText('拒绝了网址', { timeout: 30_000 });
    await credentials(rotated.status.urls[0]);
    await button('重新连接').click();
    await expect.poll(() => state(win), { timeout: 45_000 }).toEqual(['connected']);
    expect(handshakePorts.length).toBeGreaterThanOrEqual(3);
    expect([...new Set(handshakePorts)]).toEqual([new URL(remote.url()).port]);
    await expect(dialog).toHaveCount(0);
    await expect(editor).toContainText('未发送的本地草稿');
    await openSshWorkspace(win);
    await button('断开').click();
    await button('断开连接').click();
    await expect.poll(() => state(win)).toEqual(['offline']);
    expect(remote.isClosed()).toBe(true);
    expect(await host.evaluate(async id => (await window.api.sessions.list()).sessions.some(item => item.id === id), sessionId)).toBe(true);
    expect(await host.evaluate(async () => (await window.api.boardTodos.list()).some(task => task.name === 'SSH 远端任务'))).toBe(true);
    await button('忘记').click();
    await button('忘记连接').click();
    await expect.poll(() => state(win)).toEqual([]);
  } finally {
    await stop(local);
    await server?.close();
    await stop(peer);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

test('SSH discovers live workspaces without a URL, switches only on choice and respects host revocation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-ssh-auto-'));
  let server: Awaited<ReturnType<typeof sshWorkspaceServer>> | undefined;
  let peer: ElectronApplication | undefined;
  let local: ElectronApplication | undefined;
  try {
    const publishing = await desktop(root, 'host');
    peer = publishing.app;
    const host = await peer.firstWindow();
    await expect(host.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    const hosting = (enabled?: boolean) => host.evaluate(async value => {
      const result = await window.api.sshWorkspace.hosting(value);
      return result.ok && result.status.available ? result.status.enabled : null;
    }, enabled);
    await expect.poll(() => hosting()).toBe(false);
    const project = path.join(root, 'second project');
    fs.mkdirSync(project);
    const sessionId = await host.evaluate(async projectPath => {
      const { activeWorkspaceId } = await window.api.workspaces.list();
      const renamed = await window.api.workspaces.update(activeWorkspaceId, { name: 'SSH 远端当前' });
      const opened = await window.api.workspaces.open({ path: projectPath, name: 'SSH 第二项目' });
      if (!renamed.ok || !opened.ok || opened.activeWorkspaceId === activeWorkspaceId) {
        throw new Error('Could not set up remote fixture workspaces');
      }
      const session = await window.api.sessions.create({ name: 'SSH 已有会话', runtime: 'pi', guiMode: 'ask', force: true });
      await window.api.sessions.select(session.id);
      await window.api.boardTodos.save({ name: 'SSH 已有任务', task: '保留在第二项目', runtime: 'pi',
        surface: 'chat', advanced: {}, isolate: false });
      if (!(await window.api.workspaces.switch(activeWorkspaceId)).ok) throw new Error('Could not restore the initial project');
      return session.id;
    }, project);
    await host.getByRole('button', { name: '设置', exact: true }).click();
    const settings = host.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: '设备与连接', exact: true }).click();
    const toggle = settings.getByRole('checkbox', { name: '允许通过 SSH 自动发现本机' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    // The controlled checkbox changes only after the main process persists its response.
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect(await hosting()).toBe(true);
    await settings.locator('.settings-back').click();
    await expect(settings).toHaveCount(0);
    const dir = path.join(publishing.home, PRODUCT_SSH_HOME_DIR);
    const files = () => new Map(fs.readdirSync(dir).filter(name => /^[a-f0-9]{32}\.json$/.test(name))
      .map(name => [name, fs.readFileSync(path.join(dir, name))] as const));
    expect(files().size).toBe(1);
    const registration = JSON.parse([...files().values()][0].toString('utf8'));
    server = await sshWorkspaceServer(registration.port, undefined, files);
    const client = await desktop(root, 'client');
    local = client.app;
    const win = await local.firstWindow();
    await expect(win.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    const localWorkspace = () => win.evaluate(async () => (await window.api.workspaces.list()).activeWorkspaceId);
    const initial = await localWorkspace();
    await openSshWorkspace(win);
    const dialog = win.locator('dialog.ssh-ws-dialog[open]');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const password = () => dialog.getByLabel('SSH 登录密码').fill(server!.facts.password);
    await expect(dialog.locator('.ssh-ws-manual')).toHaveAttribute('aria-hidden', 'true');
    await expect(dialog.locator('input[id$="-link"]')).toBeDisabled();
    await dialog.getByLabel('SSH 主机', { exact: true }).fill('127.0.0.1');
    await dialog.getByLabel('SSH 端口').fill(String(server.port));
    await dialog.getByLabel('SSH 用户名').fill('demo');
    await password();
    await button('查找工作区').click();
    await expect(dialog.locator('.ssh-ws-check code')).toHaveText(server.fingerprint);
    expect(server.facts.attempts).toBe(0);
    expect(server.facts.sftp).toBe(0);
    await button('已核对，信任并连接').click();
    const choice = dialog.locator('.ssh-ws-choice');
    await expect(choice.filter({ hasText: 'SSH 远端当前' })).toContainText('远端当前');
    const second = choice.filter({ hasText: 'SSH 第二项目' });
    await expect(second).toContainText('second project');
    const active = '.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active';
    await expect(host.locator(active).first()).toContainText('SSH 远端当前');
    expect(server.facts.authenticated).toBe(1);
    expect(server.facts.sftp).toBe(1);
    expect(await state(win)).toEqual([]);
    const windowPromise = local.waitForEvent('window', { timeout: 20_000 });
    await second.click();
    const remote = await windowPromise;
    await expect.poll(() => state(win), { timeout: 45_000 }).toEqual(['connected']);
    await expect(dialog).toHaveCount(0);
    await expect(remote.locator(active).first()).toContainText('SSH 第二项目');
    await expect(host.locator(active).first()).toContainText('SSH 第二项目');
    await expect(remote.locator('[data-session-row="' + sessionId + '"]')).toContainText('SSH 已有会话');
    expect(await remote.evaluate(async () => (await window.api.boardTodos.list()).some(task => task.name === 'SSH 已有任务'))).toBe(true);
    expect(await localWorkspace()).toBe(initial);
    expect(server.facts.authenticated).toBe(1);
    expect(await remote.evaluate(async () => {
      try { return !!(await window.api.webAccess.status()).token; } catch { return false; }
    })).toBe(false);
    expect(await remote.evaluate(async () => {
      try { return (await window.api.sshWorkspace.hosting(false)).ok; } catch { return false; }
    })).toBe(false);
    const record = fs.readFileSync(path.join(client.data, 'ssh-workspaces.json'), 'utf8');
    expect([registration.ticket, server.facts.password, 'SSH 第二项目', 'second project'].some(secret => record.includes(secret))).toBe(false);
    const editor = remote.locator('.agent-chat-view[data-session-id="' + sessionId + '"].is-shown .composer-editable').first();
    await editor.fill('切换工作区后草稿仍在');
    expect(await hosting(false)).toBe(false);
    expect(files().size).toBe(0);
    await expect.poll(() => state(win)).toEqual(['interrupted']);
    await openSshWorkspace(win);
    await button('重新连接').click();
    await password();
    await button('重新连接').click();
    await expect(dialog.locator('form [role=alert]')).toContainText('未找到运行中的集序');
    expect(await hosting(true)).toBe(true);
    expect(JSON.parse([...files().values()][0].toString('utf8')).ticket === registration.ticket).toBe(false);
    await password();
    await button('重新连接').click();
    await expect.poll(() => state(win), { timeout: 45_000 }).toEqual(['connected']);
    await expect(dialog).toHaveCount(0);
    await expect(editor).toContainText('切换工作区后草稿仍在');
    expect(await localWorkspace()).toBe(initial);
    expect(await hosting(false)).toBe(false);
  } finally {
    await stop(local);
    await server?.close();
    await stop(peer);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

function matchingProjects(root: string) {
  const a = path.join(root, 'project A');
  const b = path.join(root, '项目 B');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
      GIT_CONFIG_GLOBAL: path.join(root, 'empty'), GIT_TERMINAL_PROMPT: '0' }
  });
  git(root, 'init', '-q', '-b', 'main', a);
  fs.writeFileSync(path.join(a, 'fixture.txt'), 'base\n');
  git(a, 'add', 'fixture.txt');
  git(a, '-c', 'user.name=Fixture', '-c', 'user.email=dev@example.org', 'commit', '-qm', 'init');
  git(root, 'clone', '-q', '--no-local', a, b);
  git(a, 'remote', 'add', 'origin', 'git@example.org:team/app.git');
  git(b, 'remote', 'set-url', 'origin', 'https://example.org/team/app.git');
  return { a, b };
}

async function openProject(page: Page, project: string, name: string) {
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
  const ids = await page.evaluate(async ({ path, name }) => {
    const previous = (await window.api.workspaces.list()).activeWorkspaceId;
    const opened = await window.api.workspaces.open({ path, name });
    if (!opened.ok || !opened.activeWorkspaceId || opened.activeWorkspaceId === previous) throw new Error('Opening project failed');
    return { previous, current: opened.activeWorkspaceId };
  }, { path: project, name });
  await expect(page.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active').first()).toContainText(name);
  return ids;
}
async function connections(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.getByRole('button', { name: '设备与连接', exact: true }).click();
  return settings;
}
test('one SSH login supports separate workspace selection and per-repository dispatch grants', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-device-grants-'));
  let server: Awaited<ReturnType<typeof sshWorkspaceServer>> | undefined;
  let peer: ElectronApplication | undefined;
  let local: ElectronApplication | undefined;
  try {
    const { a, b } = matchingProjects(root);
    const publishing = await desktop(root, 'host');
    peer = publishing.app;
    const host = await peer.firstWindow();
    const target = await openProject(host, b, '执行设备的项目');
    const settings = await connections(host);
    const discover = settings.getByRole('checkbox', { name: '允许通过 SSH 自动发现本机' });
    await expect(discover).toBeEnabled();
    await discover.click();
    await expect(discover).toBeChecked();
    const receive = settings.getByRole('switch', { name: '允许接收任务' });
    await expect(receive).toBeEnabled();
    await expect(receive).not.toBeChecked();
    await receive.click();
    await settings.getByRole('button', { name: '允许接收', exact: true }).click();
    await expect(receive).toBeChecked();
    await settings.locator('.settings-back').click();
    await expect(settings).toHaveCount(0);
    expect(await host.evaluate(async id => (await window.api.workspaces.switch(id!)).ok, target.previous)).toBe(true);
    const dir = path.join(publishing.home, PRODUCT_SSH_HOME_DIR);
    const registrations = () => new Map(fs.readdirSync(dir).filter(name => /^[a-f0-9]{32}\.json$/.test(name))
      .map(name => [name, fs.readFileSync(path.join(dir, name))] as const));
    const registration = JSON.parse([...registrations().values()][0].toString('utf8'));
    server = await sshWorkspaceServer(registration.port, undefined, registrations);
    const client = await desktop(root, 'client');
    local = client.app;
    const win = await local.firstWindow();
    const source = await openProject(win, a, '调度端项目');
    const limits = await connections(win);
    const cap = limits.getByRole('combobox', { name: '本机并发上限' });
    await cap.click();
    await limits.getByRole('option', { name: '1 项', exact: true }).click();
    await expect(cap).toHaveValue('1');
    await limits.locator('.settings-back').click();
    await expect(limits).toHaveCount(0);
    const active = (page: Page) => page.evaluate(async () => (await window.api.workspaces.list()).activeWorkspaceId);
    await win.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active .agent-notify-chat').first().click();
    await win.getByRole('button', { name: '执行设备', exact: true }).first().click();
    const dialog = win.getByRole('dialog', { name: '执行设备', exact: true });
    await dialog.getByLabel('SSH 主机', { exact: true }).fill('127.0.0.1');
    await dialog.getByLabel('SSH 端口').fill(String(server.port));
    await dialog.getByLabel('SSH 用户名').fill('demo');
    await dialog.getByLabel('SSH 登录密码').fill(server.facts.password);
    await dialog.getByRole('button', { name: '连接设备', exact: true }).click();
    await expect(dialog.locator('.ssh-ws-check code')).toHaveText(server.fingerprint);
    await dialog.getByRole('button', { name: '已核对，信任并连接' }).click();
    const sharing = dialog.getByRole('switch', { name: '让 127.0.0.1:' + server!.port + ' 分担本机任务' });
    await expect(sharing).toBeEnabled({ timeout: 15_000 });
    await expect(sharing).not.toBeChecked();
    expect(await active(host)).toBe(target.previous);
    expect(local.windows()).toHaveLength(1);
    await sharing.click();
    await expect(dialog.locator('.device-path')).toContainText('项目 B');
    await dialog.getByRole('button', { name: '减少并发数' }).click();
    await dialog.getByRole('button', { name: '开启分担', exact: true }).click();
    await expect(sharing).toBeChecked();
    await expect(dialog.getByText('最多同时执行 1 项')).toBeVisible();
    expect(await active(host)).toBe(target.previous);
    expect(local.windows()).toHaveLength(1);
    const saved = win.getByRole('dialog', { name: '设置', exact: true });
    const job = await runDeviceTasks(win, host, source.current, { a, b }, async finishRemote => {
      expect(await active(host)).toBe(target.previous);
      await dialog.getByRole('button', { name: '选择工作区…' }).click();
      const next = local!.waitForEvent('window', { timeout: 20_000 });
      await dialog.locator('.ssh-ws-choice').filter({ hasText: '执行设备的项目' }).click();
      const remote = await next;
      await expect(remote.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => active(host)).toBe(target.current);
      await expect(dialog).toHaveCount(0);
      await remote.close();
      await expect.poll(() => state(win)).toEqual(['connected']);
      expect(await active(win)).toBe(source.current);
      await connections(win);
      const toggle = saved.getByRole('switch', { name: '让 127.0.0.1:' + server!.port + ' 分担本机任务' });
      await expect(toggle).toBeChecked();
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      expect(await state(win)).toEqual(['connected']);
      expect(server!.facts.authenticated).toBe(1);
      // Lose SSH while the third model request is live. Its original response is
      // ready before reauthentication. A must read that turn, never launch it again.
      server!.drop();
      await expect.poll(() => state(win)).toEqual(['offline']);
      finishRemote();
      await saved.getByRole('button', { name: '连接', exact: true }).click();
      await saved.getByLabel('SSH 登录密码').fill(server!.facts.password);
      await saved.getByRole('button', { name: '连接设备', exact: true }).click();
      await expect.poll(() => state(win)).toEqual(['connected']);
      await expect(toggle).not.toBeChecked();
      expect(server!.facts.authenticated).toBe(2);
    });
    await saved.getByRole('button', { name: '断开', exact: true }).click();
    await saved.getByRole('button', { name: '断开连接', exact: true }).click();
    await expect.poll(() => state(win)).toEqual(['offline']);
    await saved.locator('.settings-back').click();
    await expect(saved).toHaveCount(0);
    const scheduler = win.locator('.agent-float-anchor > .agent-float-panel');
    if (await scheduler.isVisible()) await scheduler.getByRole('button', { name: '收起', exact: true }).click();
    await expect(scheduler).not.toBeVisible();
    await win.evaluate(id => window.api.sessions.select(id), job);
    const composer = win.locator('.agent-chat-view[data-session-id="' + job + '"] .agent-composer');
    await expect(composer.locator('.composer-execution-device')).toContainText('127.0.0.1:' + server.port);
    await expect(composer.locator('.agent-composer-model-trigger, .agent-mode-chip')).toHaveCount(0);
    await expect(composer.locator('.composer-send-actions')).toBeVisible();
    await composer.locator('[contenteditable="true"]').first().click();
    await composer.screenshot({ path: test.info().outputPath('device-task-composer.png'), animations: 'disabled' });
    expect(await active(host)).toBe(target.current);
  } finally {
    await stop(local);
    await server?.close();
    await stop(peer);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
