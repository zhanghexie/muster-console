import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

test('a scheduler delegates to an expert, switches read-only views, and takes over an expert timer Worker', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const workspaceId = 'expert-test';
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  let calls = 0;
  let creation = 0;
  let delegated = false;
  let expertStep = 0;
  let expertId = '';
  let workerAskedToReply = false;
  let workerSessionIdFromRunNow: string | undefined;
  let takeoverRequested = false;
  const flavor: Record<string, string[]> = {};
  const server = http.createServer(async (req, res) => {
    if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      tools: { function: { name: string } }[];
      messages: { role: string; content?: unknown }[];
    };
    const tools = body.tools?.map(tool => tool.function.name) ?? [];
    const reversed = [...body.messages].reverse();
    const latest = JSON.stringify(reversed.find(message => message.role === 'user')?.content ?? '');
    let tool: { name: string; args: unknown } | undefined;
    let reply = '已处理。';
    if (tools.includes('host_experts_run')) {
      flavor.scheduler = tools;
      if (latest.includes('CREATE_EXPERTS') && creation < 2) {
        const first = creation++ === 0;
        tool = { name: 'host_experts_run', args: { action: 'create', params: {
          name: first ? '界面专家' : '验收专家', specialty: first ? '菜单和表头' : '兼容性验收',
          functions: first ? ['菜单', '头像'] : ['验收']
        } } };
      } else if (latest.includes('DELEGATE_EXPERT') && !delegated) {
        delegated = true;
        tool = { name: 'host_experts_run', args: { action: 'assign', params: {
          expertId, goal: '检查专家名下定时任务', acceptance: '收到 Worker 的完成回信',
          instructions: '用定时任务验证归属。'
        } } };
      } else if (latest.includes('TAKE_OVER_EXPERT_WORKER') && workerSessionIdFromRunNow && !takeoverRequested) {
        takeoverRequested = true;
        tool = { name: 'host_experts_run', args: { action: 'takeOver', params: {
          expertId, target: 'worker', id: workerSessionIdFromRunNow
        } } };
      }
    } else if (tools.includes('host_experts_status')) {
      flavor.expert = tools;
      switch (++expertStep) {
        case 1: case 5: tool = { name: 'host_mail_read', args: {} }; break;
        case 2:
          tool = { name: 'host_automations_run', args: { action: 'create', params: {
            name: '专家定时验证', prompt: 'TIMER_WORKER_FIXTURE', runtime: 'pi', delayMinutes: 90, maxRuns: 1
          } } };
          break;
        case 3: {
          const result = JSON.stringify(reversed.find(message => message.role === 'tool')?.content ?? '');
          const taskId = result.match(/\\?"id\\?"\s*:\s*\\?"([a-f0-9-]{12})\\?"/)?.[1];
          if (taskId) tool = { name: 'host_automations_run', args: { action: 'runNow', params: { automationId: taskId } } };
          else reply = '定时任务没有返回 ID。';
          break;
        }
        case 4: {
          const result = JSON.stringify(reversed.find(message => message.role === 'tool')?.content ?? '');
          workerSessionIdFromRunNow = result.match(/\\?"workerSessionId\\?"\s*:\s*\\?"([a-f0-9-]{36})\\?"/)?.[1];
          reply = '等待 Worker 回信。';
          break;
        }
        case 6: tool = { name: 'host_experts_status', args: { phase: 'completed', text: '定时 Worker 已向专家回信。' } }; break;
      }
    } else if (latest.includes('TIMER_WORKER_FIXTURE') && !workerAskedToReply) {
      flavor.worker = tools;
      workerAskedToReply = true;
      tool = { name: 'host_mail_send', args: { to: 'parent', text: '定时任务已完成验证。' } };
    }
    const requestId = 'expert-e2e-' + ++calls;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = tool
      ? { tool_calls: [{ index: 0, id: requestId, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }
      : { content: reply };
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: requestId, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', themeId: 'dark', uiFont: 'system', activeWorkspaceId: workspaceId, workspace,
      workspaces: [{ id: workspaceId, name: '专家验收', path: workspace, avatar: 'builtin-workspace:development' }],
      llm: { activeProviderId: 'fixture', activeModelId: 'mock', providers: [{ id: 'fixture', name: 'Fixture', enabled: true,
        api: 'openai-completions', baseUrl, apiKey: 'fixture', models: [{ id: 'mock', name: 'Mock' }] }] },
      mcp: { enabled: false, servers: [] }, webAccess: { enabled: false }
    }));
    const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: workspaceId + process.pid } as Record<string, string>;
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_WEB_PORT']) delete env[key];
    app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env });
    const page = await app.firstWindow();
    await page.locator('.app-shell').waitFor();
    const roster = () => page.evaluate(ws => window.api.expertFriends.list(ws), workspaceId);
    await page.evaluate(ws => window.api.chat.send('CREATE_EXPERTS', ws), workspaceId);
    await expect.poll(async () => (await roster()).map(expert => expert.name)).toEqual(['界面专家', '验收专家']);
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.state(ws)).busy, workspaceId)).toBe(false);
    const experts = await roster();
    expertId = experts[0].id;
    expect(experts[1].avatarId).not.toBe(experts[0].avatarId);
    await page.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const trigger = page.getByRole('button', { name: '专家朋友' });
    const requestsBeforeViewing = calls;
    await trigger.hover();
    await page.getByRole('button', { name: /验收专家 · 兼容性验收/ }).click();
    await expect(page.getByRole('dialog', { name: '验收专家' })).toBeVisible();
    await page.getByRole('button', { name: /界面专家 · 菜单和表头/ }).click();
    await expect(page.getByRole('dialog', { name: '界面专家' })).toBeVisible();
    await page.locator('.agent-float-panel').filter({ has: trigger }).screenshot({
      path: info.outputPath('expert-friends-dark.png'), animations: 'disabled'
    });
    await expect(page.locator('[data-expert-friend-sheet] [contenteditable=true]')).toHaveCount(0);
    expect(calls).toBe(requestsBeforeViewing);
    await page.evaluate(ws => window.api.chat.send('DELEGATE_EXPERT', ws), workspaceId);
    await expect.poll(async () => (await roster())[0]?.assignment?.phase, { timeout: 45_000 }).toBe('completed');
    const details = await page.evaluate(({ ws, id }) => window.api.expertFriends.detail(ws, id), { ws: workspaceId, id: expertId });
    expect(details.workers).toHaveLength(1);
    expect(workerSessionIdFromRunNow).toBe(details.workers[0].id);
    expect(details.automations).toEqual([expect.objectContaining({ name: '专家定时验证', enabled: false })]);
    expect(flavor.expert).toContain('host_automations_run');
    expect(flavor.expert).not.toContain('host_experts_run');
    expect(flavor.worker).not.toContain('host_automations_run');
    await expect(page.getByRole('dialog', { name: '界面专家' }).getByText('定时 Worker 已向专家回信。', { exact: true })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(680, 640);
      window.setSize(680, 760);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(680);
    await page.evaluate(() => window.api.themes.activate('light'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await trigger.hover();
    await expect(page.getByRole('toolbar', { name: '切换专家朋友' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('expert-friends-light-narrow.png'), animations: 'disabled' });
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.state(ws)).busy, workspaceId)).toBe(false);
    await page.evaluate(ws => window.api.chat.send('TAKE_OVER_EXPERT_WORKER', ws), workspaceId);
    await expect.poll(() => page.evaluate(async id => {
      const { sessions } = await window.api.sessions.list();
      return sessions.find(session => session.id === id);
    }, details.workers[0].id)).toMatchObject({ expertTakenOverFrom: expertId, orchestrated: true });
    const transferred = await page.evaluate(({ ws, id }) => window.api.expertFriends.detail(ws, id), { ws: workspaceId, id: expertId });
    expect(transferred.workers).toEqual([]);
    expect(transferred.automations[0].runs[0].sessionId).toBe(details.workers[0].id);
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
