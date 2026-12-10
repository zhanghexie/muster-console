import { _electron, test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { LlmConfig } from '../../src/shared/types';
test('selecting a protocol and editing model JSON saves the provider and switches the scheduler to Responses', async ({}, info) => {
  const model = 'gpt-6.2-sol';
  const key = 'local-fixture-key';
  const calls: Array<{ url: string | undefined; authorized: boolean; body: Record<string, unknown> }> = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    calls.push({ url: request.url, authorized: request.headers.authorization === 'Bearer ' + key, body });
    if (request.url !== '/v1/responses') {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Fixture only accepts Responses', param: 'reasoning_effort' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (type: string, fields: object) => response.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    const answer = 'Responses provider is active.';
    const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }] };
    event('response.output_item.added', { item: { ...item, status: 'in_progress', content: [] }, output_index: 0 });
    event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: answer });
    event('response.output_item.done', { item, output_index: 0 });
    event('response.completed', { response: { id: 'resp_fixture', object: 'response', status: 'completed', model,
      output: [item], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  const project = path.resolve(__dirname, '../..');
  const home = path.join(info.outputDir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const bootstrap = path.join(info.outputDir, 'electron-entry.cjs');
  fs.writeFileSync(bootstrap, `
    const { app } = require('electron');
    const home = ${JSON.stringify(home)};
    require('node:os').homedir = () => home;
    require('node:module').syncBuiltinESMExports();
    app.setPath('home', home);
    app.setPath('appData', home);
    app.setPath('userData', home);
    app.setAppPath(${JSON.stringify(project)});
    require(${JSON.stringify(path.join(project, 'out/main/index.js'))});
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_WEB_PORT']) delete env[key];
  Object.assign(env, { MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: randomUUID(), MUSTER_WEB: '0' });
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;

  try {
    app = await _electron.launch({ executablePath: require('electron'), cwd: info.outputDir, env,
      args: [bootstrap, '--disable-gpu', '--no-proxy-server', '--host-resolver-rules=MAP muster-model-catalog.pages.dev ~NOTFOUND, MAP pi.dev ~NOTFOUND'] });
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const llm: LlmConfig = { activeProviderId: 'json-relay', activeModelId: model, providers: [{
      id: 'json-relay', name: 'JSON Relay', api: 'openai-completions', apiKey: key,
      baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
      models: [{ id: model, reasoning: true }], thinking: { levels: { high: 'high' } }
    }] };
    await win.evaluate(async value => {
      await window.api.config.update({ llm: value, locale: 'zh-CN' });
      await window.api.themes.activate('dark');
    }, llm);
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
    await win.setViewportSize({ width: 1180, height: 840 });
    await win.getByRole('button', { name: '设置', exact: true }).first().click();
    await win.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name: '模型与输入', exact: true }).click();
    const protocol = win.getByRole('combobox', { name: 'API 协议' });
    async function captureProtocolPicker(name: string) {
      await win.waitForFunction(() => {
        const openPicker = document.querySelector('select:open');
        return openPicker && getComputedStyle(openPicker, '::picker(select)').opacity === '1';
      });
      await win.screenshot({ path: info.outputPath(name), animations: 'disabled' });
    }
    await expect(protocol).toHaveValue('openai-completions');
    await win.getByRole('button', { name: '＋ 添加供应商' }).click();
    await win.getByRole('button', { name: /添加自定义供应商/ }).click();
    await expect(protocol).toHaveValue('openai-responses');
    await protocol.click();
    await captureProtocolPicker('model-api-picker-dark.png');
    await win.getByRole('option', { name: 'Chat Completions (/v1/chat/completions)' }).click();
    await expect(protocol).toHaveValue('openai-completions');
    await win.locator('.settings-savebar').getByRole('button', { name: '撤销' }).click();

    const trigger = win.getByRole('button', { name: '编辑配置 JSON' });
    await trigger.click();
    const dialog = win.getByRole('dialog', { name: '模型配置 JSON' });
    const editor = dialog.getByRole('textbox', { name: '供应商、模型和默认项' });
    await expect(editor).toBeFocused();
    const original = await editor.inputValue();
    expect(original).toContain('***configured***');
    expect(original).not.toContain(key);
    await dialog.screenshot({ path: info.outputPath('model-json-dark.png'), animations: 'disabled' });

    await win.setViewportSize({ width: 460, height: 750 });
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await editor.press('ControlOrMeta+a');
    await editor.press('Backspace');
    await editor.pressSequentially('{');
    await dialog.getByRole('button', { name: '应用到草稿' }).click();
    await expect(dialog.getByRole('alert')).toContainText('JSON 语法错误');
    await dialog.screenshot({ path: info.outputPath('model-json-light-narrow-error.png'), animations: 'disabled' });
    await editor.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    await protocol.click();
    await captureProtocolPicker('model-api-picker-light-narrow.png');
    await win.getByRole('option', { name: 'Responses (/v1/responses)' }).click();
    await expect(protocol).toHaveValue('openai-responses');
    await trigger.click();
    const selected = original.replace('openai-completions', 'openai-responses');
    await expect(editor).toHaveValue(selected);
    await editor.fill(selected.replace('JSON Relay', 'JSON Relay edited'));
    await dialog.getByRole('button', { name: '应用到草稿' }).click();
    await expect(dialog).toBeHidden();
    expect(await win.evaluate(() => window.api.config.get().then(config => config.llm?.providers[0].api))).toBe('openai-completions');
    const savebar = win.locator('.settings-savebar');
    const notice = savebar.locator('.settings-savebar-msg');
    await expect(notice).toBeVisible();
    expect((await notice.boundingBox())?.height).toBeLessThan(64);
    await savebar.screenshot({ path: info.outputPath('model-json-narrow-savebar.png'), animations: 'disabled' });
    await savebar.getByRole('button', { name: /^保存/ }).click();
    await expect(win.getByText('已保存 ✓')).toBeVisible();
    const saved = await win.evaluate(() => window.api.config.get());
    expect(saved.llm?.providers[0]).toMatchObject({ name: 'JSON Relay edited', api: 'openai-responses', apiKey: key });

    await win.getByRole('button', { name: /返回工作台/ }).click();
    await win.setViewportSize({ width: 1180, height: 840 });
    await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const workspace = saved.activeWorkspaceId;
    expect(await win.evaluate(id => window.api.chat.setThinking('high', id), workspace)).toMatchObject({ ok: true, thinkingLevel: 'high' });
    expect(await win.evaluate(id => window.api.chat.send('Use the new protocol.', id), workspace)).toMatchObject({ accepted: true });
    await expect.poll(() => calls.find(call => call.body.model === model)).toMatchObject({
      url: '/v1/responses', authorized: true,
      body: { model, input: expect.any(Array), reasoning: { effort: 'high' },
        tools: expect.arrayContaining([expect.objectContaining({ type: 'function' })]) }
    });
    await expect(win.getByText('Responses provider is active.', { exact: true }).first()).toBeVisible();
  } finally {
    try { await app?.close(); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});
