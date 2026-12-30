import { expect, test as base, _electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const test = base.extend<{ mailApp: { app: ElectronApplication; workspace: string; userData: string } }>({
  mailApp: async ({}, use, info) => {
    const project = path.resolve(__dirname, '../..');
    const sandbox = info.outputPath('app-data');
    const workspace = path.join(sandbox, 'workspace');
    const userData = path.join(sandbox, '.dev-sandbox/userData');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: 'envelope',
      workspaces: [{ id: 'envelope', name: '信封验收', path: workspace }],
      openai: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture', model: 'mock' },
      mcp: { enabled: false, servers: [] }, webAccess: { enabled: false }
    }));
    const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `envelope-${process.pid}` } as Record<string, string>;
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
    const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: sandbox, env });
    try { await use({ app, workspace, userData }); }
    finally {
      await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
      await app.close();
    }
  }
});

test('分屏寄信在上飞起点写入邮箱，切到后台直接寄信', async ({ mailApp: { app, workspace, userData } }, info) => {
  const page = await app.firstWindow();
  await page.locator('.app-shell').waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1600, 900));
  await page.bringToFront();
  const { sender, receiver } = await page.evaluate(async cwd => {
    const options = { cwd, workspaceId: 'envelope', runtime: 'pi', force: true };
    const sender = await window.api.sessions.create({ ...options, name: '寄件代理' });
    const receiver = await window.api.sessions.create({ ...options, name: '收件代理' });
    await window.api.sessions.select(sender.id);
    return { sender, receiver };
  }, workspace);
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  await page.getByTestId('center-pane-handle-0').focus();
  await page.keyboard.press('Control+\\');
  await expect(page.getByTestId('center-split-root')).toHaveAttribute('data-pane-count', '2');
  await page.locator('.session-item').filter({ hasText: '收件代理' }).click();
  await expect(page.locator('.agent-chat-view.is-shown')).toHaveCount(2);
  await page.bringToFront();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFocused())).toBe(true);
  await expect.poll(() => page.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true);

  const shell = JSON.parse(fs.readFileSync(path.join(userData, 'shell-api.json'), 'utf8')).baseUrl as string;
  expect(sender.statusToken).toBeTruthy();
  const send = async (subject: string) => {
    const response = await fetch(`${shell}/v1/tool`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sender.statusToken}` },
      body: JSON.stringify({ name: 'host.mail.send', arguments: { to: receiver.id, subject, text: '界面核对已完成。' } }) });
    const result = await response.json();
    expect(result.ok, JSON.stringify(result)).toBe(true);
  };
  const subjects = () => {
    const directory = path.join(userData, 'agent-messages');
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory).filter(name => name.endsWith('.sqlite')).flatMap(name => {
      const db = new DatabaseSync(path.join(directory, name), { readOnly: true });
      try { return db.prepare('SELECT entry_json FROM mailbox_message').all().map(row => JSON.parse(String(row.entry_json)).subject); }
      finally { db.close(); }
    });
  };
  const outgoing = page.locator(`[data-mailbox-id="${sender.id}"] .mail-envelope-scene`);
  const incoming = page.locator(`[data-mailbox-id="${receiver.id}"] .mail-envelope-scene`);
  const senderChat = page.locator(`.agent-chat-view[data-session-id="${sender.id}"]`);
  const savedMail = senderChat.locator('[data-mail-sent]').filter({ hasText: '已发给 收件代理' });
  const pending = send('分屏真实寄信');
  void pending.catch(() => {});
  await expect(outgoing).toHaveAttribute('data-phase', 'preview');
  await expect(outgoing).toHaveText('寄件代理→收件代理');
  expect(subjects()).not.toContain('分屏真实寄信');
  await expect(incoming).toHaveCount(0);
  await expect(savedMail).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('split-send-preview.png') });
  await pending;
  expect(subjects()).toContain('分屏真实寄信');
  await expect(savedMail).toBeVisible();
  await expect(savedMail).toHaveText('已发给 收件代理');
  await expect(savedMail.locator('.read-mail-letter')).toHaveCount(0);
  await savedMail.locator('summary').click();
  await expect(savedMail.getByText('分屏真实寄信', { exact: true })).toBeVisible();
  await expect(savedMail.getByText('界面核对已完成。', { exact: true })).toBeVisible();

  const receiverChat = page.locator(`.agent-chat-view[data-session-id="${receiver.id}"]`);
  await expect(receiverChat.locator('[data-mail-sent]')).toHaveCount(0);
  await expect(incoming).toHaveAttribute('data-phase', 'preview');
  await expect(incoming).toHaveText('寄件代理→收件代理');
  await page.screenshot({ path: info.outputPath('split-receive-preview.png') });
  await expect(incoming).toHaveCount(0);

  const fallback = send('隐藏窗口时立即寄信');
  void fallback.catch(() => {});
  await expect(outgoing).toHaveAttribute('data-phase', 'preview');
  expect(subjects()).not.toContain('隐藏窗口时立即寄信');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
  await fallback;
  await send('后台新信');
  expect(subjects()).toEqual(expect.arrayContaining(['隐藏窗口时立即寄信', '后台新信']));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
  await page.bringToFront();
  await expect(page.locator('.mail-envelope-scene')).toHaveCount(0);
  await expect(senderChat.locator('[data-mail-sent]')).toHaveCount(1);

  await page.reload();
  await page.locator('.app-shell').waitFor();
  await page.evaluate(id => window.api.sessions.select(id), sender.id);
  await expect(savedMail).toBeVisible();
  await expect(savedMail).toHaveText('已发给 收件代理');
  await expect(savedMail.locator('.read-mail-letter')).toHaveCount(0);
  await savedMail.locator('summary').click();
  await expect(savedMail.getByText('分屏真实寄信', { exact: true })).toBeVisible();
  await expect(savedMail.getByText('界面核对已完成。', { exact: true })).toBeVisible();
});

test('会话收发信按需展开完整正文，重载后回到收起状态', async ({ mailApp: { app, workspace } }, info) => {
  const page = await app.firstWindow();
  await page.locator('.app-shell').waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { sender, receiver } = await page.evaluate(async cwd => {
    const options = { cwd, workspaceId: 'envelope', runtime: 'pi', force: true };
    const sender = await window.api.sessions.create({ ...options, name: '寄件代理' });
    const receiver = await window.api.sessions.create({ ...options, name: '收件代理' });
    await window.api.sessions.select(sender.id);
    return { sender, receiver };
  }, workspace);
  const senderChat = page.locator(`.agent-chat-view[data-session-id="${sender.id}"]`);

  // Drive the in-turn send through the real Worker tool gateway. Only the model is simulated.
  const marker = '测试会话内寄信位置';
  const readMarker = '测试 Agent 只读信件首页';
  const before = '正在整理这封信。';
  const after = '信件已写入邮箱。';
  const tail = '这是完整信件的最后一段。';
  const longBody = `${'这是固定验证正文。'.repeat(200)}\n\n${tail}`;
  const readRequests: string[] = [];
  const model = http.createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    const last = JSON.parse(data).messages?.at(-1);
    const userText = last?.role === 'user' ? JSON.stringify(last.content) : '';
    const sendTool = userText.includes(marker);
    const readTool = userText.includes(readMarker);
    if (readTool) readRequests.push('requested');
    if (last?.role === 'tool' && last.tool_call_id === 'read-call') {
      readRequests.push(String(last.content).slice(0, 300));
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (delta: unknown, finish: string | null = null) => response.write(`data: ${JSON.stringify({
      id: 'mail-transcript', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }]
    })}\n\n`);
    emit({ content: sendTool ? before : after });
    if (sendTool) emit({ tool_calls: [{ index: 0, id: 'mail-call', type: 'function',
      function: { name: 'host_mail_send', arguments: JSON.stringify({
        to: receiver.id, subject: '会话内发信', text: longBody, idempotencyKey: 'inline-mail'
      }) } }] });
    if (readTool) emit({ tool_calls: [{ index: 0, id: 'read-call', type: 'function',
      function: { name: 'host_mail_read', arguments: JSON.stringify({ limit: 1, length: 512 }) } }] });
    emit({}, sendTool || readTool ? 'tool_calls' : 'stop');
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
    const result = await page.evaluate(async ({ id, marker, baseUrl }) => {
      await window.api.config.update({
        openai: { baseUrl, apiKey: 'fixture', model: 'mock' },
        llm: { activeProviderId: 'mail-fixture', activeModelId: 'mock', providers: [{
          id: 'mail-fixture', name: 'Mail fixture', enabled: true, api: 'openai-completions', baseUrl, apiKey: 'fixture',
          models: [{ id: 'mock', name: 'Mock' }]
        }] }
      });
      await window.api.agentSession.setMode(id, 'auto');
      return window.api.agentSession.send(id, marker);
    }, { id: sender.id, marker, baseUrl });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const letter = senderChat.locator('[data-mail-sent]');
    await expect(letter).toHaveText('已发给 收件代理', { timeout: 20_000 });
    await expect(senderChat.getByText(after, { exact: true })).toBeVisible();
    await expect(letter.locator('.read-mail-letter')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('transcript-folded.png') });
    await letter.locator('summary').click();
    await expect(letter).toContainText(tail, { timeout: 20_000 });
    await expect(letter).not.toContainText('信件节选');
    await expect(letter).toHaveClass(/is-left-aligned/);
    await expect(letter.locator('.chat-msg-avatar')).toHaveCount(0);
    await expect(letter.locator('.read-mail-subject')).toHaveText('会话内发信');
    await expect(page.locator(`[data-mailbox-id="${sender.id}"]`)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('transcript-unfolded.png') });
    expect(await letter.evaluate((card, { before, after }) => {
      const row = card.closest('[data-mid]');
      const bubbles = [...(row?.querySelectorAll('.chat-text') ?? [])];
      const cardIndex = bubbles.indexOf(card.querySelector('.chat-text')!);
      const beforeIndex = bubbles.findIndex(node => node.textContent?.trim() === before);
      return beforeIndex >= 0 && beforeIndex < cardIndex &&
        cardIndex < bubbles.findIndex(node => node.textContent?.trim() === after);
    }, { before, after })).toBe(true);
    const history = await page.evaluate(id => window.api.agentSession.historyRange(id), sender.id);
    const sent = history?.messages.flatMap(message => message.displayItems ?? []).find(
      item => item.kind === 'sent-mail' && item.letter.subject === '会话内发信');
    if (sent?.kind !== 'sent-mail') throw new Error('Missing anchored outgoing card');
    expect(sent.letter.text.length).toBe(1400);

    const receiverChat = page.locator(`.agent-chat-view[data-session-id="${receiver.id}"]`);
    await expect.poll(async () => (await page.evaluate(id => window.api.agentSession.historyRange(id), receiver.id))?.busy ?? false)
      .toBe(false);
    const readSubmission = await page.evaluate(async ({ id, readMarker }) => {
      await window.api.sessions.select(id);
      await window.api.agentSession.setMode(id, 'auto');
      return window.api.agentSession.send(id, readMarker);
    }, { id: receiver.id, readMarker });
    expect(readSubmission.ok, JSON.stringify(readSubmission)).toBe(true);
    await expect.poll(() => readRequests[0], { timeout: 20_000 }).toBe('requested');
    const getFirstPage = async () => (await page.evaluate(id => window.api.agentSession.historyRange(id), receiver.id))
      ?.messages.flatMap(message => (message.displayItems ?? []).flatMap(item => item.kind === 'mail' ? item.pages : []))
      .find(mail => mail.subject === '会话内发信');
    await expect.poll(async () => ({ nextOffset: (await getFirstPage())?.nextOffset, calls: readRequests }), { timeout: 10_000 })
      .toMatchObject({ nextOffset: expect.any(Number) });
    const received = receiverChat.locator('[data-mail-read]');
    await expect(received).toHaveCount(1, { timeout: 20_000 });
    await expect(received).toHaveText('寄件代理 来信');
    await expect(received.locator('.read-mail-letter')).toHaveCount(0);
    await received.locator('summary').press('Enter');
    await expect(received).toContainText(tail);
    await expect(received.locator('.read-mail-subject')).toHaveText('会话内发信');
    await expect(received).not.toContainText('已读取正文片段');
    const firstPage = await getFirstPage();
    expect(firstPage?.nextOffset).toBeGreaterThan(0);
    expect(firstPage?.text).not.toContain(tail);
    await page.reload();
    await page.locator('.app-shell').waitFor();
    await page.evaluate(id => window.api.sessions.select(id), sender.id);
    await expect(letter).toHaveCount(1);
    await expect(letter).toHaveText('已发给 收件代理');
    await letter.locator('summary').press('Space');
    await expect(letter).toContainText(tail);
    await letter.locator('summary').press('Escape');
    await expect(letter.locator('summary')).toBeFocused();
    await expect(letter).toHaveText('已发给 收件代理');
  } finally {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});
