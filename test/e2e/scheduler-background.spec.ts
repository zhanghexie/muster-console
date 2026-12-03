import { _electron, expect, test, type Locator } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

function messageLayout(message: Locator, side: 'left' | 'right') {
  return message.evaluate((row, side) => {
    const avatar = row.querySelector('.chat-msg-avatar')!.getBoundingClientRect();
    const bubble = row.querySelector('.chat-text')!;
    const bounds = bubble.getBoundingClientRect();
    const style = getComputedStyle(bubble);
    return {
      gap: Math.round(side === 'right' ? avatar.left - bounds.right : bounds.left - avatar.right),
      avatarSize: [avatar.width, avatar.height],
      bubble: [style.backgroundColor, style.color, style.borderRadius, style.outline, style.padding, style.fontSize]
    };
  }, side);
}

test('scheduler chat shows replies without persisting execution traces and keeps Worker mail private until publication', async ({}, info) => {
  const ws = 'background-test';
  const project = path.resolve(__dirname, '../..');
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  let backgroundRequests = 0;
  let foregroundRequests = 0;
  let release!: () => void;
  let releaseForeground!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const foregroundGate = new Promise<void>(resolve => { releaseForeground = resolve; });
  const privateText = '内部收信记录 581';
  const announcement = 'Worker 已交付检验结果。';
  const original = '这是你正在阅读的答案。';
  const server = http.createServer(async (req, res) => {
    if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    const latestUser = messages.findLast((message: { role: string }) => message.role === 'user');
    const background = JSON.stringify(latestUser ?? '').includes('ordinary reply, reasoning and tool activity stay out');
    const followUp = JSON.stringify(latestUser ?? '').includes('换个问题');
    const answer = followUp ? '已回答新的问题。\n\n| 工作项 | 结果 |\n| --- | --- |\n| 调度对话与交付检查 | 已完成验证 |' : original;
    let delta: object = { content: answer };
    let reason = 'stop';
    if (background) {
      const step = ++backgroundRequests;
      if (step === 1) await gate;
      const tool = step === 1 ? ['host_mail_read', {}] : step === 2 ? ['scheduler_publish', { text: announcement }] : undefined;
      if (tool) {
        delta = { tool_calls: [{ index: 0, id: 'bg-' + step, type: 'function',
          function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] };
        reason = 'tool_calls';
      } else delta = { content: privateText };
    } else if (answer === original) {
      const step = ++foregroundRequests;
      if (step === 1) {
        delta = { tool_calls: [{ index: 0, id: 'foreground-tool-fixture', type: 'function',
          function: { name: 'host_mail_read', arguments: '{}' } }] };
        reason = 'tool_calls';
      } else if (step === 2) await foregroundGate;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: reason }]) {
      res.write('data: ' + JSON.stringify({ id: 'background', choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', activeWorkspaceId: ws,
      workspaces: [{ id: ws, name: '后台收信验收', path: workspace, avatar: 'builtin-workspace:development' }], workspace,
      llm: { activeProviderId: 'fixture', activeModelId: 'mock', providers: [{ id: 'fixture', name: 'Fixture', enabled: true,
        api: 'openai-completions', baseUrl, apiKey: 'fixture', models: [{ id: 'mock', name: 'Mock' }] }] },
      mcp: { enabled: false, servers: [] }, webAccess: { enabled: false } }));
    const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: ws + process.pid } as Record<string, string>;
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_WEB_PORT']) delete env[key];
    app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env });
    const page = await app.firstWindow();
    await page.locator('.app-shell').waitFor();
    const sender = await page.evaluate(({ ws, workspace }) => window.api.sessions.create({
      cwd: workspace, workspaceId: ws, runtime: 'pi', name: '验收 Worker', force: true
    }), { ws, workspace });
    await page.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const panel = page.locator('.agent-float-anchor > .agent-float-panel');
    expect((await page.evaluate(ws => window.api.chat.send('给我一个回答。', ws), ws)).accepted).toBe(true);
    await expect.poll(() => foregroundRequests, { timeout: 30_000 }).toBe(2);
    await expect(panel.locator('.chat-list').getByText('处理中…', { exact: true })).toBeVisible();
    await expect(panel.locator('.tool-call-group, .turn-fold, .thinking-indicator')).toHaveCount(0);
    await panel.screenshot({ path: info.outputPath('scheduler-waiting.png') });
    releaseForeground();
    await expect(panel.getByText(original, { exact: true })).toBeVisible();
    await expect(panel.locator('.is-scheduler-reply .chat-text', { hasText: original })).toHaveCount(1);
    const reply = panel.locator('.chat-msg.is-scheduler-reply', { hasText: original });
    const avatar = reply.locator('.chat-msg-avatar[data-avatar-sender="scheduler"]');
    await expect(avatar).toHaveAttribute('title', '调度 Agent');
    await expect(avatar.locator('img')).toBeVisible();
    expect(await avatar.evaluate(node => node.getBoundingClientRect().right)).toBeLessThan(
      await reply.locator('.chat-text').evaluate(node => node.getBoundingClientRect().left));
    const user = panel.locator('.chat-msg.user', { hasText: '给我一个回答。' });
    await expect(user.locator('.chat-msg-avatar[data-avatar-sender="user"]')).toBeVisible();
    const replyLayout = await messageLayout(reply, 'left');
    expect(replyLayout.gap).toBeGreaterThan(0);
    expect(await messageLayout(user, 'right')).toEqual(replyLayout);
    const reading = await panel.getByText(original, { exact: true }).elementHandle();
    const shell = JSON.parse(fs.readFileSync(path.join(userData, 'shell-api.json'), 'utf8')).baseUrl;
    const receipt = await fetch(shell + '/v1/tool', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sender.statusToken },
      body: JSON.stringify({ name: 'host.mail.send', arguments: { to: 'scheduler', text: privateText } }) });
    expect((await receipt.json()).ok).toBe(true);
    await expect.poll(() => backgroundRequests, { timeout: 35_000 }).toBe(1);
    await expect(panel.getByText(original, { exact: true })).toBeVisible();
    expect(await reading!.evaluate(node => node.isConnected)).toBe(true);
    const stop = panel.getByRole('button', { name: '停止后台处理', exact: true });
    const editor = panel.getByRole('textbox');
    await expect(stop).toBeVisible();
    await expect(stop).toHaveAttribute('title', /排队.*Enter 加入自动队列/);
    await expect(panel.locator('.composer-scheduler-activity')).toHaveCount(0);
    await expect(editor).toHaveAttribute('data-placeholder', /后台.*排队/);
    expect((await page.evaluate(ws => window.api.chat.state(ws), ws)).busy).toBe(true);
    await expect(panel.getByText(privateText, { exact: true })).toHaveCount(0);
    await panel.screenshot({ path: info.outputPath('reading-during-worker-mail.png') });
    await editor.fill('换个问题。');
    await expect(editor).toHaveText('换个问题。');
    await expect(editor).toHaveAttribute('data-empty', 'false');
    await editor.press('Enter');
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.historyRange(ws)).messages
      .some(m => m.queued && m.content === '换个问题。'), ws)).toBe(true);
    release();
    await expect(panel.getByText(announcement, { exact: true })).toHaveCount(1, { timeout: 30_000 });
    await expect(panel.getByText('已回答新的问题。', { exact: true })).toBeVisible();
    await expect(stop).toHaveCount(0);
    await expect(editor).not.toHaveAttribute('data-placeholder', /后台/);
    const history = await page.evaluate(ws => window.api.chat.historyRange(ws), ws);
    expect(history.messages.map(m => m.content)).toContain(announcement);
    expect(JSON.stringify(history.messages)).not.toContain(privateText);
    expect(history.messages.flatMap(m => m.parts ?? []).every(part => part.kind === 'text')).toBe(true);
    const native = fs.readdirSync(userData, { recursive: true, encoding: 'utf8' })
      .filter(file => file.startsWith(`pi-sessions${path.sep}`) && file.endsWith('.jsonl'))
      .map(file => fs.readFileSync(path.join(userData, file), 'utf8')).find(contents => contents.includes(original));
    expect(native).toContain(announcement);
    expect(native).not.toMatch(/foreground-tool-fixture|"type":"toolCall"|"role":"toolResult"/);
    expect((await page.evaluate(() => window.api.themes.activate('light'))).ok).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(480, 750));
    const table = panel.locator('.is-scheduler-reply table');
    await expect(table).toBeVisible();
    const followUp = panel.locator('.chat-msg.user', { hasText: '换个问题。' });
    const narrowReply = panel.locator('.is-scheduler-reply', { hasText: '已回答新的问题。' });
    expect(await messageLayout(followUp, 'right')).toEqual(await messageLayout(narrowReply, 'left'));
    await panel.screenshot({ path: info.outputPath('scheduler-light-narrow.png'), animations: 'disabled' });
  } finally {
    release();
    releaseForeground();
    if (app) {
      await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
      await app.close();
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
