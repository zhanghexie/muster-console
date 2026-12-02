import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('GUI 忙时 Enter 使用不支持插话的 ACP 兜底弹窗，取消保留草稿和队列', async ({}, info) => {
  test.setTimeout(75_000);
  const project = path.resolve(__dirname, '../..');
  // cmd.exe decodes .cmd files using its active codepage. Keep executable/script
  // paths ASCII instead of embedding the Unicode Playwright test title in them.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-enter-fallback-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const workspace = path.join(cwd, 'workspace');
  const bin = path.join(cwd, 'bin');
  for (const dir of [userData, workspace, bin]) fs.mkdirSync(dir, { recursive: true });
  const sessionId = '7e5642ab-2be5-4d0b-9ebc-6923858c2f17';
  const workspaceId = 'enter-fallback-fixture';
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: workspace,
    workspaces: [{ id: workspaceId, name: 'Enter fallback fixture', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), JSON.stringify([{
    id: sessionId, type: 'terminal', launchKind: 'agent', runtime: 'acp', piModeId: 'qwen',
    name: 'Enter fallback fixture', workspaceId, cwd: workspace, createdAt: Date.now(), lifecycle: 'idle'
  }]));
  const ledger = path.join(cwd, 'protocol.jsonl');
  const script = path.join(cwd, 'qwen-fixture.cjs');
  fs.writeFileSync(script, `
const fs = require('node:fs');
const lines = require('node:readline').createInterface({ input: process.stdin });
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const sessionId = 'held-enter-fallback';
lines.on('line', line => {
  const { id, method } = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(ledger)}, JSON.stringify({ method }) + '\\n');
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
  else if (method === 'session/new') reply({ sessionId });
  // Keep the real driver and host busy until teardown by leaving the prompt open.
  else if (method !== 'session/prompt' && id != null) reply({});
});
`);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'qwen.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    fs.writeFileSync(path.join(bin, 'qwen'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ''}`;
  env.MUSTER_SANDBOX = '1';
  env.MUSTER_WEB = '0';
  env.MUSTER_INSTANCE_ID = `enter-fallback-${process.pid}`;
  const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd, env });
  try {
    const win = await app.firstWindow();
    await expect(win.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    await win.evaluate(id => window.api.sessions.select(id), sessionId);
    const chat = win.locator(`.agent-chat-view[data-session-id="${sessionId}"]`);
    const editor = chat.locator('.composer-editable');
    const stop = chat.getByRole('button', { name: '停止', exact: true });
    await editor.fill('启动保持运行的 ACP 回合');
    await editor.press('Enter');
    await expect.poll(async () => {
      const history = await win.evaluate(id => window.api.agentSession.historyRange(id), sessionId);
      const error = history?.messages.find(message => message.role === 'assistant' && message.error)?.error;
      if (error) return `ACP fixture failed before prompt: ${error}`;
      return fs.existsSync(ledger) && fs.readFileSync(ledger, 'utf8').includes('session/prompt') ? 'prompt-held' : 'starting';
    }, { timeout: 20_000 }).toBe('prompt-held');
    await expect(stop).toBeVisible();
    await expect(editor).toHaveAttribute('data-empty', 'true');

    const queued = '保留已有的自动排队消息';
    await editor.fill(queued);
    await editor.press('Control+Enter');
    const rows = chat.getByRole('list', { name: '自动发送', exact: true }).getByRole('listitem');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(queued);
    await expect(editor).toHaveAttribute('data-empty', 'true');

    const draft = '回车尝试插话，取消后继续编辑';
    await editor.fill(draft);
    await editor.press('Enter');
    const dialog = win.getByRole('dialog', { name: '当前引擎不支持立即插话' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '发到 AI 邮箱' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '中断后发送' })).toBeVisible();
    await dialog.screenshot({ path: info.outputPath('gui-enter-fallback.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(editor).toHaveText(draft);
    await expect(stop).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(queued);
    const history = await win.evaluate(id => window.api.agentSession.historyRange(id), sessionId);
    expect(history?.busy).toBe(true);
    expect(history?.messages.filter(message => message.role === 'user').map(message => [
      message.parts.flatMap(part => part.kind === 'text' ? [part.text] : []).join(''), !!message.queued
    ]))
      .toEqual([['启动保持运行的 ACP 回合', false], [queued, true]]);
    const methods = fs.readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line).method);
    expect(methods.filter(method => method === 'session/prompt')).toHaveLength(1);
    expect(methods).not.toContain('session/cancel');
    await chat.screenshot({ path: info.outputPath('gui-enter-fallback-cancelled.png'), animations: 'disabled' });
  } finally {
    await app.evaluate(({ app }) => app.exit()).catch(() => {});
    await app.close().catch(() => {});
    if (fs.existsSync(ledger)) fs.copyFileSync(ledger, info.outputPath('protocol.jsonl'));
    if (path.dirname(cwd) !== os.tmpdir() || !path.basename(cwd).startsWith('muster-enter-fallback-')) throw new Error('Invalid fixture cleanup path');
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
