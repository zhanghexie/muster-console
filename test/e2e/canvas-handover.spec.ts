/** Real Electron/preload/IPC; only the ACP engine is a synthetic local process. */
import { test, expect, _electron, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '../..');
const requireNode = createRequire(__filename);

async function bounded(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([promise.catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

async function withHandoverApp(info: TestInfo, run: (fixture: {
  app: ElectronApplication; win: Page; userData: string; sourceId: string; longToolOutput: string; readPrompts: () => string[];
}) => Promise<void>, sourceRuntime: 'pi' | 'acp' = 'acp', initialRepo = false): Promise<void> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-handover-e2e-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const workspace = path.join(cwd, 'workspace'), bin = path.join(cwd, 'bin');
  const ledger = path.join(cwd, 'prompts.jsonl');
  for (const dir of [workspace, bin, path.join(userData, 'agent-sessions'), path.join(userData, 'agent-runtimes')]) fs.mkdirSync(dir, { recursive: true });
  if (initialRepo) {
    execFileSync('git', ['init'], { cwd: workspace, stdio: 'ignore' });
    fs.writeFileSync(path.join(workspace, 'slash-diff-fixture.txt'), 'uncommitted workspace evidence\n');
  }
  const agent = path.join(cwd, 'fake-acp.cjs');
  fs.writeFileSync(agent, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const qwen = process.argv[2] === 'qwen';
const availableModels = [{ modelId:'fixture-default', name:'Fixture default' }, { modelId:'fixture-next', name:'Fixture Qwen Next' }];
let currentModelId = 'fixture-default';
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line); if (msg.id == null) return;
  if (msg.method === 'initialize') return send({ jsonrpc:'2.0', id:msg.id, result:{ protocolVersion:1, agentCapabilities:{loadSession:!qwen}, authMethods:[] } });
  if (msg.method === 'session/new') return send({ jsonrpc:'2.0', id:msg.id, result:{ sessionId:'fake-' + process.pid,
    ...(qwen ? { models:{currentModelId, availableModels} } : {}) } });
  if (!qwen && msg.method === 'session/load' && msg.params.sessionId === 'fixture-deepseek') {
    return send({ jsonrpc:'2.0', id:msg.id, result:{ sessionId:msg.params.sessionId } });
  }
  if (qwen && msg.method === 'session/set_model') {
    currentModelId = msg.params.modelId;
    return send({ jsonrpc:'2.0', id:msg.id, result:{} });
  }
  if (msg.method === 'session/prompt') {
    fs.appendFileSync(process.env.HANDOVER_TEST_LEDGER, JSON.stringify(msg.params.prompt) + '\n');
    send({ jsonrpc:'2.0', method:'session/update', params:{ sessionId:msg.params.sessionId, update:{ sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:qwen ? 'ready: ' + currentModelId : 'ready'} } } });
    return send({ jsonrpc:'2.0', id:msg.id, result:{stopReason:'end_turn'} });
  }
  send({ jsonrpc:'2.0', id:msg.id, error:{code:-32601,message:'unsupported'} });
});
`);
  for (const name of ['dsh', 'qwen']) {
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? `${name}.cmd` : name), process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${agent}" ${name} %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${agent}" ${name} "$@"\n`, { mode: 0o755 });
  }
  const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/main/runtime/builtins/registry.json'), 'utf8'));
  for (const entry of registry.runtimes) entry.enabled = entry.id === 'acp' || entry.id === sourceRuntime;
  fs.writeFileSync(path.join(userData, 'agent-runtimes/registry.json'), JSON.stringify(registry));
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale: 'zh-CN', themeId: sourceRuntime === 'pi' ? 'light' : 'dark', defaultRuntime: 'acp',
    workspace, activeWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'Workspace', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }, modelParameterProfiles: [] }));
  const sourceId = '11111111-1111-4111-8111-111111111111';
  const longToolOutput = `工具结果开头${'a'.repeat(18000)}工具结果中段${'b'.repeat(18000)}工具结果结尾`;
  fs.writeFileSync(path.join(userData, 'sessions.json'), JSON.stringify([{ id: sourceId, name: '原任务', type: 'terminal',
    launchKind: 'agent', runtime: sourceRuntime,
    ...(sourceRuntime === 'acp' ? { piModeId: 'deepseek', runtimeResumeToken: 'fixture-deepseek' } : {}), workspaceId: 'ws', cwd: workspace,
    status: 'idle', lifecycle: 'idle', createdAt: 1, lastUsedAt: 1 }]));
  fs.writeFileSync(path.join(userData, 'agent-sessions', `${sourceId}.json`), JSON.stringify({ version: 2, messages: [
    { id: 'old-user', role: 'user', ts: 1, parts: [{ kind: 'text', text: '历史目标标记' }] },
    { id: 'old-assistant', role: 'assistant', ts: 2, parts: [{ kind: 'text', text: '历史进度标记' },
      { kind: 'tool', tool: { id: 'old-tool', name: 'Read', input: { path: 'fixture.ts' }, status: 'ok', output: longToolOutput } }] },
    { id: 'old-user-2', role: 'user', ts: 3, parts: [{ kind: 'text', text: '后续用户要求' }] },
    { id: 'old-assistant-2', role: 'assistant', ts: 4, parts: [{ kind: 'text', text: '后续助手回复' }] }
  ] }));
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd), HANDOVER_TEST_LEDGER: ledger } as Record<string, string>;
  const oldPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || '';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = bin + path.delimiter + oldPath;
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({ executablePath: requireNode('electron'), args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd, env, timeout: 60000 });
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor({ timeout: 60000 });
    await expect(win.getByTestId('confirm-mask')).toHaveCount(0);
    const readPrompts = () => fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean)
      .map(line => (JSON.parse(line) as Array<{ text?: string }>).map(block => block.text ?? '').join('\n')) : [];
    await run({ app, win, userData, sourceId, longToolOutput, readPrompts });
  } catch (error) {
    if (app) await (await app.firstWindow()).screenshot({ path: info.outputPath('failure.png') }).catch(() => {});
    throw error;
  } finally {
    const proc = app?.process();
    if (process.platform === 'win32' && proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch { /* may already be gone */ }
    } else if (app) await bounded(app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); }), 3000);
    if (app) await bounded(app.close(), 5000);
    if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill();
    if (path.dirname(cwd) !== os.tmpdir() || !path.basename(cwd).startsWith('canvas-handover-e2e-')) throw new Error('Invalid fixture cleanup path');
    await fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('Composer slash commands open split, native-unsupported handover, and Git review', async ({}, info) => {
  test.setTimeout(90_000);
  await withHandoverApp(info, async ({ app, win, sourceId, userData }) => {
    await win.evaluate(id => window.api.sessions.select(id), sourceId);
    const chat = win.locator(`.agent-chat-view[data-session-id="${sourceId}"]`);
    const composer = chat.locator('[contenteditable=true][role=textbox]');
    await expect(chat.getByText('后续助手回复')).toBeVisible();
    const command = async (text: string) => {
      await composer.fill(text);
      await composer.press('Enter');
    };
    await command('/split');
    const search = win.getByRole('searchbox', { name: '搜索会话、终端或工具' });
    await expect(search).toBeFocused({ timeout: 3_000 });
    await win.keyboard.type('picker');
    await expect(search).toHaveValue('picker');
    await command('/split');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('picker');
    await win.screenshot({ path: info.outputPath('slash-split.png'), animations: 'disabled' });
    const originalSize = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const [width, height] = window.getContentSize();
      window.setMinimumSize(0, 0);
      window.setContentSize(540, 760);
      return { width, height };
    });
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    const center = win.getByTestId('center-panel');
    await expect(center).toHaveClass(/is-split-narrow/);
    await center.getByTestId('center-pane-switch-0').press('Enter');
    await expect(composer).toBeVisible();
    await command('/split');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('picker');
    await win.screenshot({ path: info.outputPath('slash-split-light-narrow.png'), animations: 'disabled' });
    await app.evaluate(({ BrowserWindow }, { width, height }) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), originalSize);
    await win.evaluate(() => window.api.themes.activate('dark'));
    await expect(center).not.toHaveClass(/is-split-narrow/);
    await command('/fork Follow-up');
    const handover = win.locator('.new-task-dialog.is-handover');
    await expect(handover).toBeVisible();
    await expect(handover.locator('.new-task-field-name input')).toHaveValue('Follow-up');
    await win.screenshot({ path: info.outputPath('slash-handover.png') });
    await handover.locator('.modal-close').click();
    await expect(handover).toBeHidden();
    const root = path.join(userData, 'session-handovers');
    await expect.poll(() => fs.existsSync(root) ? fs.readdirSync(root).length : 0).toBe(0);
    await command('/diff');
    const changedFile = win.getByRole('button', { name: /slash-diff-fixture\.txt/ });
    await expect(changedFile).toBeVisible({ timeout: 20000 });
    await win.screenshot({ path: info.outputPath('slash-diff.png') });
    await win.getByRole('button', { name: '历史', exact: true }).click();
    await expect(changedFile).toBeHidden();
    await win.evaluate(id => window.api.sessions.select(id), sourceId);
    await command('/diff');
    await expect(changedFile).toBeVisible();
  }, 'acp', true);
});

test('交接快照绑定新会话，取消草稿和删除会话分别清理文档', async ({}, info) => {
  test.setTimeout(90_000);
  await withHandoverApp(info, async ({ win, sourceId, userData, longToolOutput, readPrompts }) => {
    const cancelled = await win.evaluate(id => window.api.sessions.canvasHandover(id), sourceId);
    const text = cancelled.lockedTask;
    const historyText = fs.readFileSync(cancelled.documentPath, 'utf8');
    expect(text).toContain(`原会话 ID：${sourceId}`);
    expect(text).toContain('共 2 轮，包含 2 条用户消息、2 条助手消息和 1 次工具调用');
    expect(text).toContain('部分超长工具输出已截断');
    const body = text.match(/沟通正文：第 (\d+)–(\d+) 行/);
    const appendix = text.match(/工具调用附录：第 (\d+)–(\d+) 行/);
    if (!body || !appendix) throw new Error('交接背景缺少文档行号');
    const lines = historyText.split('\n');
    expect(lines[Number(body[1]) - 1]).toBe('## [用户 #0001] 第 1 轮');
    expect(lines.slice(Number(body[1]) - 1, Number(body[2])).join('\n')).toContain('历史进度标记');
    expect(lines.slice(Number(body[1]) - 1, Number(body[2])).join('\n')).not.toContain('工具结果开头');
    expect(lines[Number(appendix[1]) - 1]).toBe('# 附录：工具调用详情');
    const details = lines.slice(Number(appendix[1]) - 1, Number(appendix[2])).join('\n');
    expect(details).toContain('工具结果开头');
    expect(details).toContain('工具结果结尾');
    expect(details).toContain('工具输出已截断');
    expect(details).not.toContain('工具结果中段');
    const savedSource = JSON.parse(fs.readFileSync(path.join(userData, 'agent-sessions', `${sourceId}.json`), 'utf8'));
    expect(savedSource.messages[1].parts[1].tool.output).toBe(longToolOutput);
    await win.evaluate(id => window.api.sessions.canvasHandoverCancel(id), cancelled.id);
    expect(fs.existsSync(cancelled.documentPath)).toBe(false);

    await win.getByRole('button', { name: '全局看板' }).click();
    await win.getByRole('tab', { name: '自由' }).click();
    const source = win.locator(`[data-cnode="${sourceId}"]`);
    await expect(source).toBeVisible();
    const port = source.locator('[data-fc-handle="s"]');
    await win.bringToFront();
    await expect(async () => {
      await source.hover();
      await expect(port).toHaveCSS('opacity', '1', { timeout: 1000 });
    }).toPass({ timeout: 10000 });
    const handle = await port.boundingBox();
    const viewport = await win.locator('.fc-viewport').boundingBox();
    if (!handle || !viewport) throw new Error('画布节点或视口没有布局');
    await win.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    expect(await win.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-fc-handle'),
      { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 })).toBe('s');
    await win.mouse.down();
    await win.mouse.move(viewport.x + viewport.width * .75, viewport.y + viewport.height * .55, { steps: 8 });
    await expect(win.locator('.fc-viewport')).toHaveClass(/is-linking/);
    await win.mouse.up();
    await win.getByRole('menuitemcheckbox', { name: '交接' }).click();
    const task = win.getByRole('textbox', { name: '本次任务' });
    await expect(task).toBeVisible();
    await expect(task).toHaveAttribute('aria-placeholder', '输入交接后的任务，交接信息会自动补充');
    await expect(win.getByRole('textbox', { name: '交接背景' })).toHaveCount(0);
    const handoverRoot = path.join(userData, 'session-handovers');
    const draftDirs = fs.readdirSync(handoverRoot, { withFileTypes: true }).filter(entry => entry.isDirectory());
    expect(draftDirs).toHaveLength(1);
    const targetId = draftDirs[0].name;
    const documentPath = path.join(handoverRoot, targetId, 'history.md');
    expect(fs.readFileSync(documentPath, 'utf8')).toContain('历史进度标记');
    expect((await win.evaluate(() => window.api.sessions.list())).sessions.some(session => session.id === targetId)).toBe(false);
    await win.getByRole('textbox', { name: /会话名称/ }).fill('接手任务');
    await task.fill('先检查测试');
    await win.getByRole('dialog', { name: '新建任务' }).locator('input[type=file]').setInputFiles({
      name: 'checklist.txt', mimeType: 'text/plain', buffer: Buffer.from('handover-first-turn-attachment')
    });
    await win.getByRole('button', { name: '选择 Harness 和模型' }).click();
    const picker = win.getByRole('dialog', { name: '选择 Harness 和模型' });
    await picker.getByRole('tab', { name: 'DeepSeek', exact: true }).click();
    await expect(win.getByRole('dialog', { name: '全局看板' })).toHaveClass(/is-open/);
    await win.screenshot({ path: info.outputPath('handover-harness-picker.png') });
    await picker.getByRole('button', { name: '确认配置' }).click();
    await expect(win.getByRole('dialog', { name: '全局看板' })).toHaveClass(/is-open/);
    await expect(task).toBeVisible();
    await win.getByRole('button', { name: '开始任务' }).click({ timeout: 30000 });
    await expect.poll(async () => (await win.evaluate(() => window.api.sessions.list())).sessions.find(session => session.id === targetId),
      { timeout: 30000 }).toMatchObject({ name: '接手任务', runtime: 'acp', piModeId: 'deepseek' });
    expect(fs.existsSync(documentPath)).toBe(true);
    const promptText = () => readPrompts().join('\n');
    await expect.poll(promptText, { timeout: 30000 }).toContain('handover-first-turn-attachment');
    expect(promptText()).toContain('先检查测试');
    expect(promptText()).toContain(documentPath);
    expect(readPrompts()).toHaveLength(1);
    await win.evaluate(id => window.api.sessions.setArchived(id, true), targetId);
    await expect.poll(async () => {
      try {
        await win.evaluate(id => window.api.sessions.close(id), targetId);
        return true;
      } catch (error) {
        if (!String(error).includes('会话正在归档，请等待资源清理完成')) throw error;
        return false;
      }
    }, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => fs.existsSync(path.dirname(documentPath)), { timeout: 30000 }).toBe(false);
  });
});

for (const [sourceRuntime, sourceHarness] of [['acp', 'DeepSeek'], ['pi', 'Muster Core']] as const) {
  test(`桌面 Harness 从 ${sourceHarness} 原地切换到 Qwen，首轮接续历史`, async ({}, info) => {
    test.setTimeout(90_000);
    await withHandoverApp(info, async ({ app, win, sourceId, userData, readPrompts }) => {
      if (sourceRuntime === 'pi') {
        await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.setMinimumSize(480, 620);
          window.setContentSize(500, 760);
        });
        await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
      }
      await win.evaluate(id => window.api.sessions.select(id), sourceId);
      const chat = win.locator(`.agent-chat-view[data-session-id="${sourceId}"]`);
      const modelTrigger = chat.getByRole('button', { name: '模型与参数' });
      const sessionPicker = win.getByRole('dialog', { name: '模型与参数' });
      const dialog = win.getByRole('dialog', { name: '新建任务' });
      const sessionList = () => win.evaluate(async () => (await window.api.sessions.list()).sessions);
      if (sourceRuntime === 'acp') {
        await expect(chat.locator('[data-mid="old-assistant-2"]')).toBeVisible();
        expect(await win.evaluate(id => window.api.agentSession.send(id, 'A turn in the original Harness'), sourceId)).toMatchObject({ ok: true });
        await expect.poll(async () => (await win.evaluate(id => window.api.agentSession.historyRange(id), sourceId))?.messages.at(-1)?.error
          || await chat.getByText('ready', { exact: true }).count(), { timeout: 10000 }).toBe(1);
        await expect.poll(() => win.evaluate(async id => (await window.api.agentSession.historyRange(id))?.busy, sourceId)).toBe(false);
      }
      const beforeSwitch = await sessionList();
      expect(beforeSwitch.map(session => session.id)).toEqual([sourceId]);
      const beforePrompts = readPrompts();
      const draftText = 'Keep this draft when switching Harness';
      const draft = chat.locator('[contenteditable=true][role=textbox]');
      await draft.fill(draftText);
      await modelTrigger.press('Enter');
      await expect(sessionPicker.getByRole('tab', { name: sourceHarness, selected: true })).toBeVisible();
      await sessionPicker.getByRole('tab', { name: 'Qwen Code', exact: true }).click();
      const modelStage = sessionPicker.getByRole('button', { name: '模型', exact: true });
      if (await modelStage.isVisible()) await modelStage.click();
      const model = sessionPicker.getByRole('option', { name: 'Fixture Qwen Next' });
      await sessionPicker.getByRole('button', { name: '刷新模型目录' }).click();
      await model.click();
      await expect(model).toHaveAttribute('aria-selected', 'true');
      await expect(sessionPicker.getByRole('searchbox')).toBeInViewport({ ratio: 0.9 });
      const apply = sessionPicker.getByRole('button', { name: '切换 Harness' });
      const confirmation = win.getByRole('dialog', { name: '切换到 Qwen Code？' });
      const cancel = confirmation.getByRole('button', { name: '取消' });
      await expect(apply).toBeEnabled();
      await apply.press('Enter');
      await expect(confirmation).toHaveAccessibleDescription(/上下文缓存会失效/);
      await expect(cancel).toBeFocused();
      expect((await sessionList()).find(session => session.id === sourceId)).toMatchObject({ runtime: sourceRuntime });
      expect(readPrompts()).toEqual(beforePrompts);
      await win.screenshot({ path: info.outputPath('session-harness-cache-confirmation.png'), animations: 'disabled' });
      await win.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect(apply).toBeFocused();
      await expect(model).toHaveAttribute('aria-selected', 'true');
      expect((await sessionList()).find(session => session.id === sourceId)?.guiHarnessHandoff).toBeUndefined();
      await apply.press('Enter');
      await confirmation.getByRole('button', { name: '继续切换' }).click();
      await expect.poll(async () => (await sessionList()).find(session => session.id === sourceId)).toMatchObject({
        runtime: 'acp', piModeId: 'qwen', modelOverride: { providerId: 'acp', modelId: 'fixture-next' },
        cwd: beforeSwitch[0].cwd, workspaceId: beforeSwitch[0].workspaceId, name: beforeSwitch[0].name
      });
      expect((await sessionList()).map(session => session.id)).toEqual([sourceId]);
      await expect(sessionPicker).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
      await expect(modelTrigger).toBeFocused();
      await expect(modelTrigger.getByRole('img', { name: 'Qwen Code' })).toBeVisible();
      await expect(chat.locator('[data-mid="old-assistant-2"]')).toBeVisible();
      await expect(draft).toHaveText(draftText);
      expect(readPrompts()).toEqual(beforePrompts);
      await win.screenshot({ path: info.outputPath('session-harness-switched-in-place.png'), animations: 'disabled' });
      expect(await win.evaluate(id => window.api.agentSession.send(id, 'Continue in the same session'), sourceId)).toMatchObject({ ok: true });
      await expect(chat.getByText('ready: fixture-next')).toBeVisible({ timeout: 30000 });
      const firstPrompt = readPrompts()[beforePrompts.length];
      expect(firstPrompt).toContain('Continue in the same session');
      expect(firstPrompt).toContain('后续助手回复');
      expect(firstPrompt.match(/【交接背景】/g)).toHaveLength(1);
      const handoff = (await sessionList()).find(session => session.id === sourceId)?.guiHarnessHandoff;
      expect(handoff).toMatchObject({ hasHistory: true });
      const document = path.join(userData, 'session-handovers', handoff!.id, 'history.md');
      expect(firstPrompt).toContain(document);
      expect(fs.readFileSync(document, 'utf8')).toContain('历史进度标记');
      expect(await win.evaluate(id => window.api.agentSession.send(id, 'A second follow-up'), sourceId)).toMatchObject({ ok: true });
      await expect.poll(readPrompts, { timeout: 30000 }).toHaveLength(beforePrompts.length + 2);
      expect(readPrompts().at(-1)).toContain('A second follow-up');
      expect(readPrompts().at(-1)).not.toContain('【交接背景】');
    }, sourceRuntime);
  });
}
