import fs from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { SchedulerSessionAdapter } from '../../src/main/runtimeKernel/schedulerSession';
import { CHAT_HISTORY_PAGE_SIZE } from '../../src/shared/chatHistory';

function finish(response: ServerResponse, content: string): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: 'queue-test', object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.end(chunk({ content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
}

test('长对话里自动续发和立即插话都出列，失败时保留等待发送的消息', async ({}, info) => {
  test.setTimeout(75_000);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-scheduler-queue-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  fs.mkdirSync(userData, { recursive: true });
  const wsId = 'demo-playground';
  const adapter = new SchedulerSessionAdapter(userData, wsId, {
    display: Array.from({ length: CHAT_HISTORY_PAGE_SIZE + 2 }, (_, index) => ({
      id: `past-${index}`, role: 'assistant', content: `历史消息 ${index + 1}`, createdAt: Date.now() - 60_000 + index
    })),
    api: []
  });
  adapter.close();
  let app: ElectronApplication | undefined;
  const held: ServerResponse[] = [];
  const requests: Array<{
    messages: Array<{ role: string; content: unknown }>;
    tools: Array<{ function: { name: string; parameters: unknown } }>;
  }> = [];
  const model = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      held.push(res);
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: wsId, workspaces: [],
      webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
      llm: { activeProviderId: 'queue-fixture', activeModelId: 'mock', providers: [{
        id: 'queue-fixture', name: 'Queue fixture', enabled: true, api: 'openai-completions',
        baseUrl, apiKey: 'local-test', models: [{ id: 'mock', name: 'Mock' }]
      }] }
    }));
    const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd) } as Record<string, string>;
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX',
      'MUSTER_DEV_MOBILE_WS', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT']) delete env[key];
    app = await _electron.launch({ executablePath: require('electron'), args: [path.resolve(__dirname, '../..')], cwd, env });
    const win = await app.firstWindow();
    await expect(win.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    expect(await win.evaluate(id => window.api.chat.historyRange(id).then(page => page.before), wsId)).toBeGreaterThan(0);
    await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const panel = win.locator('.agent-float-anchor > .agent-float-panel');
    const editor = panel.locator('.composer-editable');
    const rows = panel.getByRole('list', { name: '自动发送', exact: true }).getByRole('listitem');
    const count = panel.locator('.agent-composer-qslane-head.is-auto b');
    const transcript = (text: string) => panel.locator('[data-mid]').getByText(text, { exact: true });
    const submit = async (text: string, key = 'Enter') => {
      await editor.fill(text);
      await editor.press(key);
      await expect(editor).toHaveAttribute('data-empty', 'true');
    };
    const requested = (n: number) => expect.poll(() => held.length).toBe(n);
    const first = '第一条自动发送';
    const second = '第二条自动发送';
    await submit('先占住当前回合');
    await requested(1);
    // The SDK can keep running after an extension failed to register its tools.
    for (const name of ['host_scheduler_policy_get', 'host_config_get', 'host_instances_list']) {
      const tool = requests[0]!.tools.find(item => item.function.name === name);
      expect(tool?.function.parameters, name).toMatchObject({
        type: 'object', properties: { arguments_json: { type: 'string' } }
      });
    }
    await submit(first, 'Control+Enter');
    await submit(second, 'Control+Enter');
    await expect(count).toHaveText('2');
    await expect(rows.nth(0)).toContainText(first);
    await expect(rows.nth(1)).toContainText(second);
    await expect(transcript(first)).toHaveCount(0);
    await expect(transcript(second)).toHaveCount(0);

    finish(held[0]!, '当前回合完成。');
    await requested(2);
    await expect(transcript(first)).toHaveCount(1);
    await expect(count).toHaveText('1');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(second);
    await expect(transcript(second)).toHaveCount(0);

    finish(held[1]!, '第一条处理完成。');
    await requested(3);
    await expect(transcript(second)).toHaveCount(1);
    await expect(rows).toHaveCount(0);
    await expect(panel.locator('.agent-composer-qspanel')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '停止', exact: true })).toBeVisible();
    const users = await win.evaluate(async id => (await window.api.chat.historyRange(id)).messages
      .filter(message => message.role === 'user').map(message => [message.content, !!message.queued]), wsId);
    expect(users).toEqual([['先占住当前回合', false], [first, false], [second, false]]);

    await submit('当前回合失败时继续保留这条', 'Control+Enter');
    await expect(count).toHaveText('1');
    held[2]!.writeHead(401, { 'content-type': 'application/json' });
    held[2]!.end(JSON.stringify({ error: { message: 'Queue fixture rejected the request' } }));
    await expect(panel.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
    await expect(count).toHaveText('1');
    await expect(rows.first()).toContainText('当前回合失败时继续保留这条');
    await expect(transcript('当前回合失败时继续保留这条')).toHaveCount(0);
    await requested(3);

    await submit('开启新的当前回合');
    await requested(4);
    const correction = '不对，按新要求继续';
    await submit(correction, 'Control+Enter');
    const correctionRow = rows.filter({ hasText: correction });
    await expect(count).toHaveText('2');
    await correctionRow.hover();
    await correctionRow.getByRole('button', { name: '立即发送', exact: true }).click();
    await expect(transcript(correction)).toHaveCount(1);
    // 转写里已有插话新 ID，主进程也已删掉旧队列 ID。等待期间模型请求仍悬挂。
    await expect.poll(() => win.evaluate(async ({ wsId, correction }) => (await window.api.chat.historyRange(wsId))
      .messages.filter(message => message.content === correction).map(message => [message.steering, !!message.queued]),
    { wsId, correction })).toEqual([['send', false]]);
    await expect(correctionRow).toHaveCount(0);
    await expect(count).toHaveText('1');
    await expect(rows.first()).toContainText('当前回合失败时继续保留这条');
    await transcript(correction).scrollIntoViewIfNeeded();
    await panel.screenshot({ path: info.outputPath('steered-queue.png'), animations: 'disabled' });

    const directCorrection = '直接回车插话，保留原排队消息';
    await submit(directCorrection);
    await expect(transcript(directCorrection)).toHaveCount(1);
    await expect.poll(() => win.evaluate(async ({ wsId, directCorrection }) => (await window.api.chat.historyRange(wsId))
      .messages.filter(message => message.content === directCorrection).map(message => [message.steering, !!message.queued]),
    { wsId, directCorrection })).toEqual([['send', false]]);
    await expect(count).toHaveText('1');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('当前回合失败时继续保留这条');
    await requested(4);
    expect(held[3]!.destroyed, 'plain Enter must steer without aborting the in-flight model request').toBe(false);
    await transcript(directCorrection).scrollIntoViewIfNeeded();
    await panel.screenshot({ path: info.outputPath('enter-steered-queue.png'), animations: 'disabled' });
    finish(held[3]!, '新的当前回合完成。');
    await requested(5);
    const userInputs = requests[4]!.messages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content));
    expect(userInputs.filter(text => text.includes(correction) || text.includes(directCorrection))).toEqual([
      expect.stringContaining(correction), expect.stringContaining(directCorrection)
    ]);
    expect(userInputs.join('')).not.toContain('当前回合失败时继续保留这条');
    finish(held[4]!, '已按两条补充要求完成。');
    await requested(6);
    expect(JSON.stringify(requests[5]!.messages.at(-1)?.content)).toContain('当前回合失败时继续保留这条');
    finish(held[5]!, '排队任务已处理。');
    await expect(panel.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(6);
  } finally {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    await app?.evaluate(({ app }) => app.exit()).catch(() => undefined);
    await app?.close().catch(() => undefined);
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
