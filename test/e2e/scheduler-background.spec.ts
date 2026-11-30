import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

test('Worker mail stays off the scheduler transcript until the scheduler publishes', async ({}, info) => {
  const ws = 'background-test';
  const project = path.resolve(__dirname, '../..');
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  let backgroundRequests = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const privateText = '内部收信记录 581';
  const announcement = 'Worker 已交付检验结果。';
  const original = '这是你正在阅读的答案。';
  const server = http.createServer(async (req, res) => {
    if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    const system = messages.filter((m: { role: string }) => m.role === 'system');
    const background = JSON.stringify(system).includes('ordinary reply, reasoning and tool activity stay out');
    const answer = JSON.stringify(messages.at(-1)).includes('换个问题') ? '已回答新的问题。' : original;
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
      workspaces: [{ id: ws, name: '后台收信验收', path: workspace }], workspace,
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
    await expect(panel.getByText(original, { exact: true })).toBeVisible();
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
  } finally {
    release();
    if (app) {
      await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
      await app.close();
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
