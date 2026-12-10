import { _electron, expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '../../src/shared/types';

test('switches the live scheduler between Core and an ACP Harness with the same conversation and tools', async ({}, info) => {
  test.setTimeout(90_000);
  const project = path.resolve(__dirname, '../..');
  const cwd = info.outputDir;
  const userData = path.join(cwd, '.dev-sandbox/userData');
  const workspace = path.join(cwd, 'workspace');
  const bin = path.join(cwd, 'bin');
  const agent = path.join(cwd, 'fake-scheduler-acp.cjs');
  const workspaceId = 'scheduler-harness-fixture';
  for (const dir of [workspace, bin, path.join(userData, 'agent-runtimes')]) fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(agent, String.raw`
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
let gateway = {};
let current;
let permissionMode = 'default';
const permissionReplies = new Map();
const configOptions = () => [{ id: 'permissionMode', name: 'Permission Mode', type: 'select', category: 'permissions',
  currentValue: permissionMode, options: [{ value: 'default', name: 'Default' }, { value: 'yolo', name: 'Full access' }] }];
const requestPermission = (id, sessionId, options) => new Promise(resolve => {
  const requestId = 'permission-' + id;
  permissionReplies.set(requestId, resolve);
  send({ id: requestId, method: 'session/request_permission', params: { sessionId, options,
    toolCall: { toolCallId: requestId, kind: 'tool', rawInput: { toolName: 'mcp__muster__host_ui_reminders', params: { action: 'list' } } }
  } });
});
const tool = async (name, args) => (await fetch(gateway.MUSTER_HOST_TOOLS_URL, {
  method: 'POST',
  body: JSON.stringify({ token: gateway.MUSTER_HOST_TOOLS_TOKEN, name, arguments: args })
})).json();
readline.createInterface({ input: process.stdin }).on('line', async line => {
  const msg = JSON.parse(line);
  const result = value => send({ id: msg.id, result: value });
  const permission = permissionReplies.get(msg.id);
  if (permission) {
    permissionReplies.delete(msg.id);
    return permission(msg.result?.outcome);
  }
  if (msg.method === 'initialize') return result({ protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] });
  if (msg.method === 'session/new') {
    gateway = Object.fromEntries(msg.params.mcpServers.flatMap(server => server.env.map(item => [item.name, item.value])));
    return result({ sessionId: 'scheduler-acp-' + process.pid, configOptions: configOptions() });
  }
  if (msg.method === 'session/set_config_option' && msg.params.configId === 'permissionMode' && msg.params.value === 'yolo') {
    permissionMode = msg.params.value;
    return result({ configOptions: configOptions() });
  }
  if (msg.method === 'session/cancel' && current) {
    send({ id: current, result: { stopReason: 'cancelled' } });
    return;
  }
  if (msg.method === 'session/prompt') {
    current = msg.id;
    const prompt = msg.params.prompt.map(item => item.text || '').join('\n');
    const input = prompt.split('<muster_host_context source="automatic">')[0];
    if (input.includes('native pause fixture')) {
      fs.writeFileSync(path.join(__dirname, 'pause-reached'), 'yes');
      return;
    }
    if (input.includes('native forced failure')) {
      return send({ id: msg.id, error: { code: -32603, message: 'Native diagnostic fixture' } });
    }
    try {
      const decision = await requestPermission('once', msg.params.sessionId, [
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        { optionId: 'remember', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' }
      ]);
      if (decision?.optionId !== 'allow' || permissionMode !== 'yolo') throw new Error('Scheduler did not start with automatic full access');
      const declined = await requestPermission('reject-only', msg.params.sessionId, [
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
      ]);
      if (declined?.outcome !== 'cancelled') throw new Error('Scheduler accepted a request without an allow option');
      const reminders = await tool('host_ui_reminders', { action: 'list' });
      if (reminders.isError) throw new Error('scheduler reminders unavailable: ' + reminders.text);
      const policy = await tool('host_scheduler_policy_get', {});
      if (policy.isError) throw new Error('scheduler tool unavailable: ' + policy.text);
      const previous = await tool('scheduler_history', { line: 1, count: 60 });
      const history = previous.isError ? 'history unavailable: ' + previous.text :
        JSON.parse(previous.text).lines.some(row => row.text.includes('core baseline marker')) ? 'handover read' : 'prior text missing';
      if (!prompt.includes('Recent conversation') || (input.includes('native initial fixture') && !prompt.includes('core baseline marker'))) {
        throw new Error('handover prefix missing');
      }
      send({ method: 'session/update', params: { sessionId: msg.params.sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Native response with ' + history }
      } } });
      return result({ stopReason: 'end_turn' });
    } catch (error) {
      return send({ id: msg.id, error: { code: -32603, message: error.message } });
    }
  }
  if (msg.id != null) send({ id: msg.id, error: { code: -32601, message: 'unsupported' } });
});
`);
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${agent}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${agent}" "$@"\n`, { mode: 0o755 });
  const registry = JSON.parse(fs.readFileSync(path.join(project, 'src/main/runtime/builtins/registry.json'), 'utf8'));
  for (const entry of registry.runtimes) entry.enabled = ['pi', 'acp'].includes(entry.id);
  fs.writeFileSync(path.join(userData, 'agent-runtimes/registry.json'), JSON.stringify(registry));

  const coreRequests: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', data => { body += data; });
    req.on('end', () => {
      coreRequests.push(body);
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'local-core', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk({ content: coreRequests.length === 1 ? 'Core baseline response' : 'Core resumed response' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', workspace, activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: 'Harness fixture', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
    llm: { activeProviderId: 'local-core', activeModelId: 'test-core', providers: [{
      id: 'local-core', name: 'Local Core', enabled: true, api: 'openai-completions', apiKey: 'fixture-only',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, models: [{ id: 'test-core', name: 'Core fixture' }]
    }] }
  }));

  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const existingPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || '';
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX'].includes(key)) delete env[key];
  }
  Object.assign(env, { PATH: bin + path.delimiter + existingPath, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `scheduler-harness-${process.pid}` });
  const launch = () => _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd, env });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch();
    let win = await app.firstWindow();
    const history = () => win.evaluate(async id => (await window.api.chat.historyRange(id)).messages, workspaceId);
    const send = async (text: string) => expect(await win.evaluate(({ text, workspaceId }) =>
      window.api.chat.send(text, workspaceId), { text, workspaceId })).toMatchObject({ accepted: true });
    const settle = async (check: (message?: ChatMessage) => boolean) => {
      try { await expect.poll(async () => check((await history()).at(-1)), { timeout: 10_000 }).toBe(true); }
      catch (error) { throw new Error(`Unexpected scheduler terminal state: ${JSON.stringify((await history()).at(-1))}`, { cause: error }); }
    };
    const open = async () => {
      await win.locator('.app-shell').waitFor();
      await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
      return win.locator('.agent-float-panel');
    };
    let panel = await open();
    const pick = async (name: string, screenshot?: string) => {
      await panel.getByRole('button', { name: '模型与参数' }).click();
      const picker = win.getByRole('dialog', { name: '模型与参数' });
      await picker.getByRole('tab', { name, exact: true }).press('Space');
      const apply = picker.getByRole('button', { name: '切换 Harness' });
      await expect(apply).toBeEnabled();
      await expect(win.getByText('会话配置已变化，请重新读取', { exact: true })).toHaveCount(0);
      const currentHarness = (await win.evaluate(id => window.api.chat.context(id), workspaceId))?.harness;
      await apply.click();
      const confirmation = win.getByRole('dialog', { name: `切换到 ${name}？` });
      await expect(confirmation).toHaveAccessibleDescription(/上下文缓存会失效/);
      expect((await win.evaluate(id => window.api.chat.context(id), workspaceId))?.harness).toEqual(currentHarness);
      if (screenshot) {
        await win.mouse.move(15, 70);
        await win.screenshot({ path: info.outputPath(screenshot), animations: 'disabled' });
      }
      await confirmation.getByRole('button', { name: '继续切换' }).click();
      await expect(picker).toHaveCount(0);
    };
    await send('core baseline marker');
    await settle(message => message?.content === 'Core baseline response' && !!message.finishedAt);
    expect((await history()).at(-1)).not.toHaveProperty('turnChanges');
    await expect(panel.getByRole('button', { name: '审阅改动' })).toHaveCount(0);
    await expect(panel.getByText('Core baseline response')).toBeVisible();
    await panel.screenshot({ path: info.outputPath('scheduler-without-turn-review.png'), animations: 'disabled' });
    await pick('DeepSeek', 'scheduler-harness-dark.png');
    await expect.poll(() => win.evaluate(id => window.api.chat.context(id), workspaceId))
      .toMatchObject({ harness: { runtimeId: 'acp', acpPresetId: 'deepseek' } });
    expect(coreRequests).toHaveLength(1);

    for (const input of ['native initial fixture', 'native without resume fixture']) {
      await send(input);
      await settle(message => message?.content === 'Native response with handover read' && !!message.finishedAt);
      expect((await history()).at(-1)).not.toHaveProperty('turnChanges');
      expect((await history()).at(-1)).not.toHaveProperty('userQuestion');
      await expect(panel.getByRole('switch', { name: '配置权限' })).toHaveCount(0);
      await expect(panel.getByText('调度 Harness 请求权限')).toHaveCount(0);
    }
    await expect(panel.getByText('Native response with handover read').last()).toBeVisible();
    await panel.screenshot({ path: info.outputPath('scheduler-full-access-dark.png'), animations: 'disabled' });
    await send('native pause fixture');
    await expect.poll(() => fs.existsSync(path.join(cwd, 'pause-reached'))).toBe(true);
    const busySwitch = await win.evaluate(async workspaceId => {
      const catalog = await window.api.agentSession.readHarnessPickerCatalog({ dispatch: { workspaceId }, model: null, requestId: 'core-while-busy' });
      if (!catalog.ok || !catalog.catalog.commitStamp) throw new Error('Missing Core configuration');
      return window.api.chat.switchModel(null, workspaceId, {
        expected: catalog.catalog.commitStamp, parameters: {}, harness: catalog.catalog.harness
      });
    }, workspaceId);
    expect(busySwitch).toMatchObject({ ok: false, error: expect.stringContaining('请等当前回合结束') });
    await panel.getByRole('button', { name: '停止', exact: true }).click();
    await settle(message => !!message?.aborted && !!message.finishedAt);
    await send('native forced failure');
    await settle(message => !!message?.error?.includes('Native diagnostic fixture') && !!message.finishedAt);
    expect(coreRequests).toHaveLength(1);
    await app.evaluate(({ app }) => app.quit()).catch(() => {});
    await app.close();

    app = await launch();
    win = await app.firstWindow();
    panel = await open();
    await expect.poll(() => win.evaluate(id => window.api.chat.context(id), workspaceId))
      .toMatchObject({ harness: { acpPresetId: 'deepseek' } });
    await expect.poll(async () => (await history()).some(message => message.content === 'Core baseline response')).toBe(true);
    await send('native after restart fixture');
    await settle(message => message?.content === 'Native response with handover read' && !!message.finishedAt);
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(480, 620);
      window.setSize(480, 760);
    });
    await panel.screenshot({ path: info.outputPath('scheduler-full-access-light-narrow.png'), animations: 'disabled' });
    await pick('Muster Core', 'scheduler-harness-light-narrow.png');
    await expect.poll(() => win.evaluate(id => window.api.chat.context(id), workspaceId))
      .toMatchObject({ harness: { runtimeId: 'pi' } });
    await send('core continuation fixture');
    await settle(message => message?.content === 'Core resumed response' && !!message.finishedAt);
    expect(coreRequests).toHaveLength(2);
    expect(coreRequests[1]).toContain('Native response with handover read');
    expect(coreRequests[1]).toContain('core baseline marker');
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await app.close().catch(() => {});
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
