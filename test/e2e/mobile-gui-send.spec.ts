import { _electron, devices, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { guiMessageText } from '../../src/shared/guiWorker';

function complete(response: ServerResponse): void {
  const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
    id: 'mobile-send-model', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
  })}\n\n`;
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(chunk({ content: '本轮处理完成。' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
}

function observeSendChannels(page: Page): string[] {
  const channels: string[] = [];
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const frame = JSON.parse(payload);
    if (frame.t === 'invoke' && (frame.channel === 'agentSession:send' || frame.channel === 'sessions:sendMessage')) {
      channels.push(frame.channel);
    }
  }));
  return channels;
}

test('手机 Web Access 的 GUI 回复是用户消息，忙时与桌面共用自动队列', async ({ browser }, info) => {
  test.setTimeout(75_000);
  const root = path.resolve(__dirname, '../..');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mobile-gui-send-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const profile = path.join(cwd, 'profile');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  const first = '手机回复需要你状态的会话';
  const mobileFollowUp = '手机忙时追加';
  const desktopFollowUp = '桌面网页忙时追加';
  const nativeFollowUp = 'Electron 桌面继续';
  const inputs = [first, mobileFollowUp, desktopFollowUp, nativeFollowUp];
  const pending: Array<{ text: string; response: ServerResponse }> = [];
  const model = createServer((request, response) => {
    const body: Buffer[] = [];
    request.on('data', chunk => body.push(chunk));
    request.on('end', () => {
      if (request.method !== 'POST') {
        response.end('{}');
        return;
      }
      const input = JSON.parse(Buffer.concat(body).toString('utf8'));
      const lastUser = input.messages?.findLast((item: { role: string }) => item.role === 'user');
      const content = JSON.stringify(lastUser?.content ?? '');
      const text = inputs.find(candidate => content.includes(candidate));
      // The dispatcher can also call the local model during boot.
      if (text) pending.push({ text, response });
      else complete(response);
    });
    request.resume();
  });
  let app: ElectronApplication | undefined;
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: 'demo-playground', workspaces: [],
      webAccess: { enabled: true }, mcp: { enabled: false, servers: [] },
      llm: { activeProviderId: 'mobile-fixture', activeModelId: 'mock', providers: [{
        id: 'mobile-fixture', name: 'Mobile fixture', enabled: true, api: 'openai-completions',
        baseUrl, apiKey: 'local-fixture', models: [{ id: 'mock', name: 'Mock' }]
      }] }
    }));
    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      HOME: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'Roaming'),
      LOCALAPPDATA: path.join(profile, 'Local'), XDG_CONFIG_HOME: path.join(profile, 'config'),
      MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd),
      MUSTER_WEB: '1', MUSTER_WEB_HOST: '127.0.0.1', MUSTER_WEB_PORT: '0'
    };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX',
      'MUSTER_DEV_MOBILE_WS', 'MUSTER_DEVTOOLS_PORT']) delete env[key];
    app = await _electron.launch({ executablePath: require('electron'), args: [root, '--disable-gpu'], cwd, env });
    const win = await app.firstWindow();
    await expect(win.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => win.evaluate(() => window.api.webAccess.status().then(status => status.running))).toBe(true);
    const name = '手机发送验收';
    const sessionId = await win.evaluate(async name => {
      const session = await window.api.sessions.create({ name, runtime: 'pi', guiMode: 'ask', force: true });
      await window.api.sessions.setPhase(session.id, { value: 'needs_you' });
      await window.api.sessions.select(session.id);
      return session.id;
    }, name);
    const gateway = await win.evaluate(() => window.api.webAccess.status());
    const url = `http://127.0.0.1:${gateway.port}/?token=${encodeURIComponent(gateway.token)}`;
    const mobile = await browser.newPage({ ...devices['iPhone 13'], reducedMotion: 'reduce' });
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const mobileChannels = observeSendChannels(mobile);
    const desktopChannels = observeSendChannels(desktop);
    await mobile.goto(url);
    await mobile.locator('.ma-ws-card').filter({ hasText: '演示-游乐场' }).tap();
    const mobileRow = mobile.locator('.ma-session-row').filter({ hasText: name });
    const rail = win.locator(`[data-session-row="${sessionId}"] .session-state`);
    await expect(mobileRow.locator('.session-capsule-label')).toHaveText('待验收');
    await expect(rail).toHaveAttribute('aria-label', '待验收');
    await mobileRow.tap();
    await desktop.goto(url);

    const mobileChat = mobile.locator('.ma-chat-page');
    const desktopChat = desktop.locator(`.agent-chat-view[data-session-id="${sessionId}"].is-shown`);
    const nativeChat = win.locator(`.agent-chat-view[data-session-id="${sessionId}"].is-shown`);
    const editor = mobileChat.locator('.composer-editable');
    const requested = (count: number) => expect.poll(() => pending.map(turn => turn.text), { timeout: 12_000 })
      .toEqual(inputs.slice(0, count));
    const history = async () => (await win.evaluate(id => window.api.agentSession.historyRange(id), sessionId))?.messages ?? [];
    const automaticQueue = mobileChat.getByRole('list', { name: '自动发送', exact: true });
    const visibleUsers = mobileChat.locator('.chat-msg.user');

    const status = mobileChat.locator('.ma-mini-capsule');
    await expect(status).toHaveText('待验收');
    await editor.fill(first);
    await mobileChat.getByRole('button', { name: '发送', exact: true }).tap();
    await expect.poll(() => mobileChannels).toEqual(['agentSession:send']);
    await requested(1);
    await expect(status).toHaveText('执行中');
    await expect(rail).toHaveAttribute('aria-label', '执行中');
    await expect(visibleUsers.getByText(first, { exact: true })).toBeVisible();

    await expect(editor).toHaveAttribute('aria-placeholder', 'Agent 正在工作，输入内容发送后将排队…');
    await editor.fill(mobileFollowUp);
    await editor.press('Enter');
    await expect(automaticQueue.getByRole('listitem')).toContainText(mobileFollowUp);
    await expect(visibleUsers.getByText(mobileFollowUp, { exact: true })).toHaveCount(0);
    const desktopEditor = desktopChat.locator('.composer-editable');
    await expect(desktopEditor).toHaveAttribute('aria-placeholder', 'Agent 正在工作，Enter 插话…');
    await desktopEditor.fill(desktopFollowUp);
    await desktopEditor.press('ControlOrMeta+Enter');
    await expect(automaticQueue.getByRole('listitem')).toHaveText([new RegExp(mobileFollowUp), new RegExp(desktopFollowUp)]);
    expect(pending).toHaveLength(1);
    await mobile.screenshot({ path: info.outputPath('mobile-queue-dark.png') });

    complete(pending[0].response);
    await requested(2);
    await expect(visibleUsers.getByText(mobileFollowUp, { exact: true })).toBeVisible();
    await expect(automaticQueue.getByRole('listitem')).toContainText(desktopFollowUp);
    complete(pending[1].response);
    await requested(3);
    await expect(visibleUsers.getByText(desktopFollowUp, { exact: true })).toBeVisible();
    await expect(automaticQueue).toHaveCount(0);
    complete(pending[2].response);

    await expect(nativeChat.getByRole('button', { name: '发送', exact: true })).toBeVisible();
    await nativeChat.locator('.composer-editable').fill(nativeFollowUp);
    await nativeChat.getByRole('button', { name: '发送', exact: true }).click();
    await requested(4);
    expect(mobileChannels).toEqual(['agentSession:send', 'agentSession:send']);
    expect(desktopChannels).toEqual(['agentSession:send']);
    const userRows = (await history()).filter(message => message.role === 'user');
    expect(userRows.map(guiMessageText)).toEqual(inputs);
    expect(userRows.every(message => !message.host && !message.queued)).toBe(true);
    complete(pending[3].response);
    // This fixture began with an explicit user mark. A reply cannot accept it on the user's behalf.
    await expect(status).toHaveText('待验收');
    await expect(rail).toHaveAttribute('aria-label', '待验收');
    await win.evaluate(id => window.api.sessions.setPhase(id, { value: 'idle' }), sessionId);
    await expect(status).toHaveText('已回复');
    await expect(rail).toHaveAttribute('aria-label', '已回复');
    await expect(mobileChat.getByRole('button', { name: '发送', exact: true })).toBeVisible();
    expect((await mobile.evaluate(() => window.api.themes.activate('light'))).ok).toBe(true);
    await expect.poll(() => mobile.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await mobile.screenshot({ path: info.outputPath('mobile-user-messages-light.png') });
  } finally {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    await app?.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
    await app?.close().catch(() => undefined);
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
