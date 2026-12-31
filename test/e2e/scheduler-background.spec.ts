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

test('scheduler chat shows waiting in the reply bubble and reveals background activity on demand', async ({}, info) => {
  const ws = 'background-test';
  const project = path.resolve(__dirname, '../..');
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  let backgroundRequests = 0;
  let foregroundRequests = 0;
  let release!: () => void;
  let releaseMailRead!: () => void;
  let releaseForeground!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const mailReadGate = new Promise<void>(resolve => { releaseMailRead = resolve; });
  const foregroundGate = new Promise<void>(resolve => { releaseForeground = resolve; });
  const privateText = '内部收信记录 581';
  const announcement = 'Worker 已交付检验结果。';
  const original = '这是你正在阅读的答案。';
  const backgroundTools = [
    { name: 'host_ask', args: { kind: 'choice', questions: [
      { id: 'scope', question: '检查哪个范围？', options: [{ label: '本次交付' }, { label: '全部' }] }
    ] } },
    { name: 'host_mail_read', args: {}, wait: gate },
    { name: 'scheduler_publish', args: { text: announcement }, wait: mailReadGate }
  ];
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
      const tool = backgroundTools[step - 1];
      if (tool) {
        await tool.wait;
        delta = { tool_calls: [{ index: 0, id: 'bg-' + step, type: 'function',
          function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] };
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
    const workspaceRow = page.locator('.agent-ws-stack-item.is-active');
    const chat = workspaceRow.locator('.agent-notify-chat');
    await chat.click();
    const panel = page.locator('.agent-float-anchor > .agent-float-panel');
    const editor = panel.getByRole('textbox');
    await editor.fill('给我一个回答。');
    await editor.press('Enter');
    await expect.poll(() => foregroundRequests, { timeout: 30_000 }).toBe(2);
    const pending = panel.locator('.is-scheduler-reply .chat-text').filter({ hasText: '处理中…' });
    await expect(pending).toBeVisible();
    const pendingBubble = await pending.elementHandle();
    await expect(panel.locator('.tool-call-group, .turn-fold, .thinking-indicator')).toHaveCount(0);
    await panel.screenshot({ path: info.outputPath('scheduler-waiting.png') });
    releaseForeground();
    await expect(panel.getByText(original, { exact: true })).toBeVisible();
    await expect(panel.locator('.is-scheduler-reply .chat-text', { hasText: original })).toHaveCount(1);
    expect(await pendingBubble!.evaluate(node => node.isConnected && node.textContent?.includes('正在阅读的答案'))).toBe(true);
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
      body: JSON.stringify({ name: 'host.mail.send', arguments: { to: 'scheduler', subject: '交付检查', text: privateText } }) });
    expect((await receipt.json()).ok).toBe(true);
    await expect.poll(() => backgroundRequests, { timeout: 35_000 }).toBe(1);
    await expect(panel.getByText(original, { exact: true })).toBeVisible();
    expect(await reading!.evaluate(node => node.isConnected)).toBe(true);
    const question = panel.locator('.agent-chat-composer-wrap .ac-uq');
    await expect(question.getByText('检查哪个范围？', { exact: true })).toBeVisible();
    await chat.click();
    await page.mouse.move(0, 0); // 悬停会把状态文案临时切成「对话」。
    await expect(chat).toHaveText('等你回答');
    await workspaceRow.screenshot({ path: info.outputPath('workspace-question.png'), animations: 'disabled' });
    await chat.click();
    await question.getByRole('button', { name: '本次交付', exact: true }).click();
    await question.getByRole('button', { name: '提交回答', exact: true }).click();
    await expect.poll(() => backgroundRequests).toBe(2);
    await expect(panel.locator('.ac-uq-settled-a')).toHaveText('本次交付');
    await chat.click();
    await page.mouse.move(0, 0);
    await expect(chat).toHaveAttribute('aria-expanded', 'false');
    await workspaceRow.screenshot({ path: info.outputPath('workspace-answered.png'), animations: 'disabled' });
    await expect(chat).toHaveText('对话');
    await expect(chat.locator('.st-needsyou')).toHaveCount(0);
    await chat.click();
    const stop = panel.getByRole('button', { name: '停止后台处理', exact: true });
    const activity = panel.locator('.chat-list .scheduler-background-turn');
    await expect(stop).toBeVisible();
    await expect(stop).toHaveAttribute('title', /排队.*Enter 加入自动队列/);
    await expect(activity.getByText('调度正在后台处理')).toBeVisible();
    await expect(activity.getByText('新消息会排队')).toBeVisible();
    await expect(panel.locator('.agent-composer .scheduler-background-turn')).toHaveCount(0);
    await expect(activity).not.toHaveAttribute('open');
    const state = await page.evaluate(ws => window.api.chat.state(ws), ws);
    expect(state.busy).toBe(true);
    expect(state.backgroundMessage).toBeUndefined();
    expect(state.schedulerBackgroundTurnId).toBeTruthy();
    await expect(panel.getByText(privateText, { exact: true })).toHaveCount(0);
    await editor.fill('换个问题。');
    await expect(editor).toHaveText('换个问题。');
    await expect(editor).toHaveAttribute('data-empty', 'false');
    await expect(activity.getByText('新消息会排队')).toBeVisible();
    await panel.screenshot({ path: info.outputPath('reading-during-worker-mail.png') });
    await activity.locator(':scope > summary').press('Enter');
    await expect(activity).toHaveAttribute('open', '');
    await editor.press('Enter');
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.historyRange(ws)).messages
      .some(m => m.queued && m.content === '换个问题。'), ws)).toBe(true);
    await panel.getByRole('button', { name: '收起排队面板' }).click();
    release();
    await expect.poll(() => backgroundRequests).toBe(3);
    await expect(activity.locator('.tool-call-group')).toBeVisible();
    const letter = activity.locator('[data-mail-read]').filter({ hasText: '验收 Worker' });
    const openLetter = async () => {
      await expect(letter.locator('summary')).toHaveText(/验收 Worker\s*来信/);
      await expect(letter.getByText(privateText, { exact: true })).toBeHidden();
      await letter.locator('summary').click();
      await expect(letter.getByRole('heading', { name: '交付检查' })).toBeVisible();
    };
    await openLetter();
    await expect(activity.getByText(privateText, { exact: true })).toBeVisible();
    await expect(panel.locator('.chat-list [data-mid]').getByText(privateText, { exact: true })).toHaveCount(0);
    await panel.screenshot({ path: info.outputPath('scheduler-activity-dark.png') });
    expect((await page.evaluate(() => window.api.themes.activate('light'))).ok).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(480, 750));
    await expect(activity.getByText(privateText, { exact: true })).toBeVisible();
    expect(await activity.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: info.outputPath('scheduler-activity-light-narrow.png'), animations: 'disabled' });
    await activity.locator(':scope > summary').press('Space');
    await expect(activity).not.toHaveAttribute('open');
    await expect(panel.getByText(privateText, { exact: true })).toHaveCount(0);
    await activity.locator(':scope > summary').click();
    await openLetter();
    await expect(activity.getByText(privateText, { exact: true })).toBeVisible();
    releaseMailRead();
    await expect(panel.getByText(announcement, { exact: true })).toHaveCount(1, { timeout: 30_000 });
    await expect(panel.getByText('已回答新的问题。', { exact: true })).toBeVisible();
    await expect(stop).toHaveCount(0);
    await expect(activity).toHaveCount(0);
    const terminalState = await page.evaluate(({ ws, turnId }) => window.api.chat.state(ws, turnId),
      { ws, turnId: state.schedulerBackgroundTurnId });
    expect(terminalState.backgroundMessage).toBeUndefined();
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
    const table = panel.locator('.is-scheduler-reply table');
    await expect(table).toBeVisible();
    const followUp = panel.locator('.chat-msg.user', { hasText: '换个问题。' });
    const narrowReply = panel.locator('.is-scheduler-reply', { hasText: '已回答新的问题。' });
    expect(await messageLayout(followUp, 'right')).toEqual(await messageLayout(narrowReply, 'left'));
    await panel.screenshot({ path: info.outputPath('scheduler-light-narrow.png'), animations: 'disabled' });
  } finally {
    release();
    releaseMailRead();
    releaseForeground();
    if (app) {
      await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
      await app.close();
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
