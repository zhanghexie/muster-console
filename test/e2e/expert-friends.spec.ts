import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

test('expert friends coordinate Workers and reply to the scheduler through the shared mailbox', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const workspaceId = 'expert-test';
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  let calls = 0;
  let creation = 0;
  const schedulerRequests = ['请安排普通 Worker 检查菜单。', '另请验证一次定时 Worker。'];
  const directWorkerReport = '普通 Worker 已核对菜单。';
  const timerWorkerReport = '定时 Worker 已完成验证。';
  const finalReport = '已收到普通 Worker 和定时 Worker 的回信。';
  let requestsSent = 0;
  let mailboxTurnHadRole = false;
  let expertRoleInUserInput = false;
  let expertReceivedWorkerIdentity = false;
  let startedDirectWorker = false;
  let createdTimer = false;
  let ranTimer = false;
  let expertReplied = false;
  let schedulerReading = false;
  let schedulerReadReply = false;
  let expertId = '';
  let otherExpertId = '';
  const initialInstructions = '检查菜单和快捷键。\n把证据和结果一起回报。';
  const updatedInstructions = '检查交互回归。\n把未解决的问题列出来。';
  const settingsQuestion = '现在按什么设定工作？';
  const directQuestions = new Map([
    ['菜单按钮怎么分组？', { name: '界面专家', reply: '建议把相关的菜单操作放在同一组。' }],
    ['验收时先检查什么？', { name: '验收专家', reply: '建议先检查键盘和鼠标的基本操作。' }],
    [settingsQuestion, { name: '界面专家', reply: '我会检查交互回归，并列出未解决的问题。' }],
    ['现在怎么称呼你？', { name: '界面与交互专家', reply: '我叫界面与交互专家。' }]
  ]);
  const expertSystems = new Map<string, string>();
  const workerReplies = new Set<string>();
  let workerSessionIdFromRunNow: string | undefined;
  let takeoverRequested = false;
  let pauseRequested = false;
  let disposableId = '';
  const deletionRequests = new Set<string>();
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
    const latestResult = JSON.stringify(reversed.find(message => message.role === 'tool')?.content ?? '');
    const toolResults = JSON.stringify(body.messages.filter(message => message.role === 'tool').map(message => message.content));
    let tool: { name: string; args: unknown } | undefined;
    let reply = '已处理。';
    if (tools.includes('host_experts_run')) {
      flavor.scheduler = tools;
      if (toolResults.includes(finalReport)) schedulerReadReply = true;
      if (latest.includes('CREATE_EXPERTS') && creation < 2) {
        const first = creation++ === 0;
        const params = first ? { name: '界面专家', instructions: initialInstructions } : { name: '验收专家' };
        tool = { name: 'host_experts_run', args: { action: 'create', params } };
      } else if (latest.includes('SEND_EXPERT_MAIL') && requestsSent < schedulerRequests.length) {
        tool = { name: 'host_mail_send', args: { to: expertId, text: schedulerRequests[requestsSent++] } };
      } else if (expertReplied && !schedulerReading) {
        schedulerReading = true;
        tool = { name: 'host_mail_read', args: {} };
      } else if (latest.includes('TAKE_OVER_EXPERT_WORKER') && workerSessionIdFromRunNow && !takeoverRequested) {
        takeoverRequested = true;
        tool = { name: 'host_experts_run', args: { action: 'takeOver', params: {
          expertId, target: 'worker', id: workerSessionIdFromRunNow
        } } };
      } else if (latest.includes('PAUSE_SECOND_EXPERT') && otherExpertId && !pauseRequested) {
        pauseRequested = true;
        tool = { name: 'host_experts_run', args: { action: 'setState', params: { expertId: otherExpertId, state: 'paused' } } };
      } else {
        const request = latest.match(/DELETE_DISPOSABLE_[12]/)?.[0];
        if (request && disposableId && !deletionRequests.has(request)) {
          deletionRequests.add(request);
          tool = { name: 'host_experts_run', args: { action: 'delete', params: { expertId: disposableId } } };
        }
      }
    } else if (tools.includes('host_experts_workers')) {
      flavor.expert = tools;
      const system = body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
      const roleInSystem = system.includes('Coordinate execution through Workers.') &&
        system.includes('Answer questions directly.') &&
        system.includes('Default to isolation=isolated for edits alongside other work') &&
        system.includes('Verify results against the latest brief, artifacts, tests and repository rules.');
      expertRoleInUserInput ||= latest.includes('Coordinate execution through Workers.') || latest.includes('## Expert instructions');
      expertReceivedWorkerIdentity ||= `${system}\n${latest}`.includes('You are the Worker for this chat.');
      const directQuestion = [...directQuestions].find(([text]) => latest.includes(text));
      if (directQuestion) {
        const [question, chat] = directQuestion;
        if (roleInSystem && system.includes(`You are "${chat.name}", an expert friend`)) expertSystems.set(question, system);
        reply = chat.reply;
      } else if (reversed[0]?.role === 'user') {
        mailboxTurnHadRole ||= roleInSystem;
        tool = { name: 'host_mail_read', args: {} };
      } else if (!startedDirectWorker && toolResults.includes(schedulerRequests[0])) {
        startedDirectWorker = true;
        tool = { name: 'host_sessions_create', args: { name: '检查菜单', task: 'DIRECT_EXPERT_WORKER_FIXTURE',
          asSubagent: true, inherit: true, isolation: 'shared' } };
      } else if (!createdTimer && toolResults.includes(schedulerRequests[1])) {
        createdTimer = true;
        tool = { name: 'host_automations_run', args: { action: 'create', params: {
          name: '专家定时验证', prompt: 'TIMER_WORKER_FIXTURE', runtime: 'pi', delayMinutes: 90, maxRuns: 1
        } } };
      } else if (createdTimer && !ranTimer) {
        const taskId = latestResult.match(/\\?"id\\?"\s*:\s*\\?"([a-f0-9-]{12})\\?"/)?.[1];
        if (taskId) {
          ranTimer = true;
          tool = { name: 'host_automations_run', args: { action: 'runNow', params: { automationId: taskId } } };
        }
      } else if (!expertReplied && toolResults.includes(directWorkerReport) && toolResults.includes(timerWorkerReport)) {
        expertReplied = true;
        tool = { name: 'host_mail_send', args: { to: 'scheduler', subject: '专家验收回信', text: finalReport } };
      } else if (expertReplied) {
        reply = '已向调度回信，可以查看两封 Worker 来信。';
      }
      workerSessionIdFromRunNow ??= latestResult.match(/\\?"workerSessionId\\?"\s*:\s*\\?"([a-f0-9-]{36})\\?"/)?.[1];
    } else {
      const report = latest.includes('DIRECT_EXPERT_WORKER_FIXTURE') ? directWorkerReport :
        latest.includes('TIMER_WORKER_FIXTURE') ? timerWorkerReport : undefined;
      if (report && !workerReplies.has(report)) {
        flavor.worker = tools;
        workerReplies.add(report);
        tool = { name: 'host_mail_send', args: { to: 'parent', text: report } };
      }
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
    otherExpertId = experts[1].id;
    expect(experts[1].avatarId).not.toBe(experts[0].avatarId);
    expect(experts[0].instructions).toBe(initialInstructions);
    await page.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const trigger = page.getByRole('button', { name: '专家朋友' });
    const requestsBeforeViewing = calls;
    await trigger.hover();
    const list = page.getByRole('toolbar', { name: '切换专家朋友' });
    const first = list.getByRole('button', { name: '界面专家', exact: true });
    const second = list.getByRole('button', { name: /^验收专家/ });
    await expect(first).toHaveText('界面专家');
    await expect(second).toHaveText('验收专家');
    expect((await first.boundingBox())!.y).toBeLessThan((await second.boundingBox())!.y);
    await second.click();
    const qa = page.getByRole('dialog', { name: '验收专家' });
    await expect(qa.getByRole('textbox')).toBeEditable();
    await trigger.press('ArrowDown');
    await expect(second).toBeFocused();
    await page.locator('.agent-float-panel').filter({ has: trigger }).screenshot({ path: info.outputPath('expert-roster-dark.png') });
    await first.click();
    const ui = page.getByRole('dialog', { name: '界面专家' });
    const editor = ui.getByRole('textbox');
    const edit = page.getByRole('dialog', { name: '编辑专家资料' });
    await expect(editor).toBeEditable();
    await expect(ui.getByText('会话还没有消息，直接发消息即可')).toBeVisible();
    await ui.getByRole('button', { name: '编辑专家资料' }).click();
    await expect(edit.getByRole('textbox', { name: '专家设定' })).toHaveValue(initialInstructions);
    await page.keyboard.press('Tab');
    await expect(edit.getByRole('textbox', { name: '专家设定' })).toBeFocused();
    await edit.screenshot({ path: info.outputPath('expert-editor-dark.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(edit).toBeHidden();
    expect(calls).toBe(requestsBeforeViewing);
    await editor.fill('菜单按钮怎么分组？');
    await editor.press('Enter');
    await expect(ui.locator('.chat-list').getByText('菜单按钮怎么分组？', { exact: true })).toBeVisible();
    await expect(editor).toHaveText('');
    await expect(ui.getByText('建议把相关的菜单操作放在同一组。', { exact: true })).toBeVisible();
    await expect(ui.getByText(/Coordinate execution through Workers/)).toHaveCount(0);
    await page.locator('.agent-float-panel').filter({ has: trigger }).screenshot({
      path: info.outputPath('expert-chat-dark.png'), animations: 'disabled'
    });
    await ui.getByRole('button', { name: '关闭专家详情' }).click();
    await trigger.hover();
    await second.click();
    await expect(qa.getByText('菜单按钮怎么分组？', { exact: true })).toHaveCount(0);
    const qaEditor = qa.getByRole('textbox');
    await qaEditor.fill('验收时先检查什么？');
    await qaEditor.press('Enter');
    await expect(qa.getByText('建议先检查键盘和鼠标的基本操作。', { exact: true })).toBeVisible();
    expect(expertSystems.get('菜单按钮怎么分组？')).toContain(`## Expert instructions\n${initialInstructions}`);
    expect(expertSystems.get('验收时先检查什么？')).toBeDefined();
    expect(expertSystems.get('验收时先检查什么？')).not.toContain('## Expert instructions');

    await page.evaluate(ws => window.api.chat.send('PAUSE_SECOND_EXPERT', ws), workspaceId);
    await expect(qaEditor).toBeDisabled();
    await expect(qa.getByText('建议先检查键盘和鼠标的基本操作。', { exact: true })).toBeVisible();
    const refused = await page.evaluate(id => window.api.agentSession.send(id, '应该保留这个草稿'), otherExpertId);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('已暂停') });
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.state(ws)).busy, workspaceId)).toBe(false);
    await trigger.hover();
    await first.click();
    await expect(ui.getByText('建议把相关的菜单操作放在同一组。', { exact: true })).toBeVisible();
    await expect(ui.getByText('验收时先检查什么？', { exact: true })).toHaveCount(0);
    await page.evaluate(ws => window.api.chat.send('SEND_EXPERT_MAIL', ws), workspaceId);
    await expect.poll(() => schedulerReadReply, { timeout: 45_000 }).toBe(true);
    const details = await page.evaluate(({ ws, id }) => window.api.expertFriends.detail(ws, id), { ws: workspaceId, id: expertId });
    expect(mailboxTurnHadRole).toBe(true);
    expect(details.workers).toHaveLength(2);
    expect(details.workers.find(worker => worker.id === workerSessionIdFromRunNow)?.name).toContain('专家定时验证');
    const directWorker = details.workers.find(worker => worker.name.endsWith('检查菜单'));
    expect(directWorker?.id).toBeTruthy();
    expect(details.automations).toEqual([expect.objectContaining({ name: '专家定时验证', enabled: false })]);
    expect(flavor.expert).toContain('host_automations_run');
    expect(flavor.expert).not.toContain('host_experts_run');
    expect(flavor.expert).not.toContain('host_experts_status');
    expect(flavor.worker).not.toContain('host_automations_run');
    expect(details.expert).not.toHaveProperty('assignment');
    const outcome = '已向调度回信，可以查看两封 Worker 来信。';
    await expect(ui.locator('.chat-list').getByText(outcome, { exact: true })).toBeVisible();
    await expect(ui.locator('.expert-friend-summary')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(680, 640);
      window.setSize(680, 760);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(680);
    await page.evaluate(() => window.api.themes.activate('light'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await editor.fill('继续帮我看看这个对话。');
    await expect(editor).toBeInViewport();
    await page.screenshot({ path: info.outputPath('expert-chat-light-narrow.png'), animations: 'disabled' });
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.state(ws)).busy, workspaceId)).toBe(false);
    await page.evaluate(ws => window.api.chat.send('TAKE_OVER_EXPERT_WORKER', ws), workspaceId);
    await expect.poll(() => page.evaluate(async id => {
      const { sessions } = await window.api.sessions.list();
      return sessions.find(session => session.id === id);
    }, workerSessionIdFromRunNow)).toMatchObject({ expertTakenOverFrom: expertId, orchestrated: true });
    const transferred = await page.evaluate(({ ws, id }) => window.api.expertFriends.detail(ws, id), { ws: workspaceId, id: expertId });
    expect(transferred.workers.map(worker => worker.id)).toEqual([directWorker!.id]);
    expect(transferred.automations[0].runs[0].sessionId).toBe(workerSessionIdFromRunNow);

    await ui.getByRole('button', { name: '编辑专家资料' }).click();
    await expect(edit.getByRole('textbox', { name: '名称' })).toBeFocused();
    const setting = edit.getByRole('textbox', { name: '专家设定' });
    await expect(setting).toHaveValue(initialInstructions);
    await page.screenshot({ path: info.outputPath('expert-editor-light-narrow.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(edit).toBeHidden();
    await expect(ui.getByRole('button', { name: '编辑专家资料' })).toBeFocused();
    await ui.getByRole('button', { name: '编辑专家资料' }).click();
    await setting.fill('检查交互回归。');
    await setting.press('Enter');
    await page.keyboard.insertText('把未解决的问题列出来。');
    await expect(setting).toHaveValue(updatedInstructions);
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await expect(edit).toBeHidden();
    expect((await roster())[0]).toMatchObject({ id: expertId, name: '界面专家', instructions: updatedInstructions });
    await editor.fill(settingsQuestion);
    await editor.press('Enter');
    await expect(ui.getByText('我会检查交互回归，并列出未解决的问题。', { exact: true })).toBeVisible();
    expect(expertSystems.get(settingsQuestion)).toContain(`## Expert instructions\n${updatedInstructions}`);
    expect(expertSystems.get(settingsQuestion)).not.toContain(initialInstructions);
    await expect(ui.locator('.chat-list').getByText(outcome)).toBeVisible();

    await ui.getByRole('button', { name: '编辑专家资料' }).click();
    await expect(setting).toHaveValue(updatedInstructions);
    await setting.clear();
    await edit.getByRole('textbox', { name: '名称' }).fill('界面与交互专家');
    await edit.getByRole('option', { name: '罗盘' }).click();
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await expect(edit).toBeHidden();
    const renamed = page.getByRole('dialog', { name: '界面与交互专家' });
    await expect(renamed.locator('.chat-list').getByText(outcome)).toBeVisible();
    expect((await roster())[0]).toMatchObject({ id: expertId, name: '界面与交互专家', avatarId: 'compass' });
    const renamedEditor = renamed.getByRole('textbox');
    await renamedEditor.fill('现在怎么称呼你？');
    await renamedEditor.press('Enter');
    await expect(renamed.getByText('我叫界面与交互专家。', { exact: true })).toBeVisible();
    expect(expertSystems.get('现在怎么称呼你？')).toBeDefined();
    expect(expertSystems.get('现在怎么称呼你？')).not.toContain('## Expert instructions');
    expect(expertRoleInUserInput).toBe(false);
    expect(expertReceivedWorkerIdentity).toBe(false);

    await trigger.click();
    await list.getByRole('button', { name: '新建专家' }).click();
    const create = page.getByRole('dialog', { name: '新建专家' });
    const noModelCalls = calls;
    await create.getByRole('textbox', { name: '名称' }).fill('手工创建验收专家');
    await create.getByRole('option', { name: '榫卯' }).click();
    await create.getByRole('button', { name: '创建', exact: true }).click();
    const disposable = page.getByRole('dialog', { name: '手工创建验收专家' });
    await expect(disposable.getByRole('textbox')).toBeEditable();
    const created = (await roster()).find(expert => expert.name === '手工创建验收专家');
    expect(created?.avatarId).toBe('joinery');
    disposableId = created!.id;
    expect(calls).toBe(noModelCalls);

    const confirm = page.getByRole('dialog', { name: '永久删除会话' });
    await page.evaluate(ws => window.api.chat.send('DELETE_DISPOSABLE_1', ws), workspaceId);
    await expect(confirm.getByText(`手工创建验收专家 (${disposableId})`)).toBeVisible();
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    await expect(confirm).toBeHidden();
    await expect.poll(() => page.evaluate(async ws => (await window.api.chat.state(ws)).busy, workspaceId)).toBe(false);
    expect((await roster()).map(expert => expert.id)).toContain(disposableId);
    await expect(disposable.getByRole('textbox')).toBeEditable();

    await page.evaluate(ws => window.api.chat.send('DELETE_DISPOSABLE_2', ws), workspaceId);
    await expect(confirm.getByText(`手工创建验收专家 (${disposableId})`)).toBeVisible();
    await confirm.getByRole('button', { name: '确认执行' }).click();
    await expect.poll(async () => (await roster()).map(expert => expert.id)).toEqual([expertId, otherExpertId]);
    await expect(disposable).toBeHidden();

    await trigger.click();
    await list.getByRole('button', { name: '新建专家' }).click();
    await create.getByRole('textbox', { name: '名称' }).fill('编辑页删除验收');
    await create.getByRole('button', { name: '创建', exact: true }).click();
    const manual = page.getByRole('dialog', { name: '编辑页删除验收' });
    await manual.getByRole('button', { name: '编辑专家资料' }).click();
    await setting.fill('取消删除时保留这段修改');
    const remove = edit.getByRole('button', { name: '删除专家' });
    await remove.click();
    await expect(confirm.getByText(/编辑页删除验收/)).toBeVisible();
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    await expect(setting).toHaveValue('取消删除时保留这段修改');
    await remove.click();
    await confirm.getByRole('button', { name: '确认执行' }).click();
    await expect.poll(async () => (await roster()).map(expert => expert.id)).toEqual([expertId, otherExpertId]);
    await expect(manual).toBeHidden();
    await expect(edit).toBeHidden();
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
