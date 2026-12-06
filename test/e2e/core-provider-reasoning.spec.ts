import { _electron, expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { guiMessageText } from '../../src/shared/guiWorker';

test('the scheduler picker uses GLM-5.4 levels and can learn new Core models from their provider', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  const home = path.join(info.outputDir, 'home');
  const workspace = path.join(info.outputDir, 'workspace');
  for (const dir of [userData, home, workspace]) fs.mkdirSync(dir, { recursive: true });

  const discoveredId = 'gateway-new-model';
  const declaredId = 'gateway-declared-model';
  const calls: Array<{ method?: string; url?: string; payload?: { model: string; reasoning_effort?: string; messages?: unknown[] } }> = [];
  const server = createServer(async (request, response) => {
    const call: typeof calls[number] = { method: request.method, url: request.url };
    calls.push(call);
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [
        { id: discoveredId }, { id: declaredId, effort: { supported_levels: ['light', 'dense'], default_level: 'dense' } }
      ] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    call.payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (call.payload?.reasoning_effort === '__muster_effort_probe__') {
      response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'invalid_parameter_error',
        message: "'reasoning_effort' must be one of: 'low', 'high', 'turbo'", param: null, type: 'invalid_request_error' }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'Reasoning confirmed.' }, null], [{}, 'stop']]) {
      response.write(`data: ${JSON.stringify({ id: 'provider-effort-test', object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const gateway = { id: 'custom-gateway', name: 'Custom gateway', api: 'openai-completions', apiKey: 'fixture-key',
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/compatible-mode/v1`, models: [
      { id: discoveredId, name: 'New gateway model', reasoning: true }, { id: declaredId, name: 'Declared gateway model', reasoning: true }
    ] };
  const tokenPlan = { id: 'qwen-token-plan-cn', name: 'Qwen Token Plan CN', api: 'openai-completions', apiKey: 'fixture-key',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', models: [{ id: 'glm-5.4', name: 'glm-5.4', reasoning: true }] };
  const workspaceId = 'provider-effort-fixture';
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: workspace,
    workspaces: [{ id: workspaceId, name: 'Provider effort fixture', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
    llm: { activeProviderId: gateway.id, activeModelId: discoveredId, providers: [gateway, tokenPlan] }
  }));
  const bootstrap = path.join(info.outputDir, 'electron-entry.cjs');
  fs.writeFileSync(bootstrap, `
    const { app } = require('electron');
    const home = ${JSON.stringify(home)};
    require('node:os').homedir = () => home;
    require('node:module').syncBuiltinESMExports();
    app.setPath('home', home);
    app.setPath('appData', home);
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
    await win.setViewportSize({ width: 1280, height: 840 });
    await win.locator('.app-shell').waitFor();
    await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    expect(await win.evaluate(id => window.api.chat.send('Use the provider default.', id), workspaceId)).toMatchObject({ accepted: true });
    await expect.poll(() => calls[0]?.payload).toMatchObject({ model: discoveredId });
    expect(calls[0].payload).not.toHaveProperty('reasoning_effort');
    await expect.poll(() => win.evaluate(id => window.api.chat.state(id).then(state => state.busy), workspaceId)).toBe(false);
    calls.length = 0;
    const open = () => win.locator('.agent-float-panel').getByRole('button', { name: '模型与参数' }).click();
    const picker = win.getByRole('dialog', { name: '模型与参数' });
    const levels = picker.getByRole('radiogroup', { name: '思考强度' });
    await open();
    await picker.getByRole('option', { name: 'glm-5.4', exact: true }).click();
    await expect(levels.getByRole('radio')).toHaveText(['跟随默认', 'low', 'high', 'max']);
    await levels.getByRole('radio', { name: 'max' }).click();
    await expect(levels.getByRole('radio', { name: 'max' })).toBeChecked();
    await picker.screenshot({ path: info.outputPath('glm-5.4-dark.png'), animations: 'disabled' });

    await picker.getByRole('option', { name: 'New gateway model' }).click();
    const check = picker.getByRole('button', { name: '检测思考档位' });
    await expect(check).toBeEnabled();
    expect(calls).toHaveLength(0);
    await picker.screenshot({ path: info.outputPath('unknown-provider-dark.png'), animations: 'disabled' });
    await check.click();
    await expect(levels.getByRole('radio')).toHaveText(['跟随默认', 'low', 'high', 'turbo']);
    await levels.getByRole('radio', { name: 'turbo' }).click();
    await picker.getByRole('button', { name: '确认配置' }).click();
    await expect(picker).toHaveCount(0);
    expect(calls.map(call => [call.method, call.url])).toEqual([['GET', '/compatible-mode/v1/models'], ['POST', '/compatible-mode/v1/chat/completions']]);
    expect(calls[1].payload).toMatchObject({ model: discoveredId, messages: [{ role: 'user', content: 'Hi' }] });
    expect(await win.evaluate(id => window.api.chat.context(id), workspaceId)).toMatchObject({ thinking: { level: 'turbo' } });
    expect(await win.evaluate(id => window.api.chat.send('Verify the chosen effort.', id), workspaceId)).toMatchObject({ accepted: true });
    await expect.poll(() => calls.at(-1)?.payload).toMatchObject({ model: discoveredId, reasoning_effort: 'turbo' });
    await expect.poll(() => win.evaluate(id => window.api.chat.state(id).then(state => state.busy), workspaceId)).toBe(false);

    const refreshed = await win.evaluate(({ id, baseUrl, api, apiKey }) => window.api.config.providerModelCatalog({ id, baseUrl, api, apiKey }, true), gateway);
    expect(refreshed.ok).toBe(true);
    await open();
    await picker.getByRole('option', { name: 'Declared gateway model' }).click();
    await expect(levels.getByRole('radio')).toHaveText(['跟随默认', 'light', 'dense']);
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST', 'POST', 'GET']);
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await win.setViewportSize({ width: 460, height: 840 });
    await picker.getByRole('button', { name: '模型参数', exact: true }).click();
    await expect(levels.getByRole('radio', { name: 'dense' })).toBeVisible();
    await picker.screenshot({ path: info.outputPath('declared-provider-light-narrow.png'), animations: 'disabled' });

    const task = 'Confirm the first GUI Worker turn uses the detected effort.';
    const worker = await win.evaluate(({ workspaceId, providerId, modelId, task }) => window.api.sessions.delegate({
      workspaceId, isolate: false, select: false, runtime: 'pi', model: { providerId, modelId }, modelParameters: { reasoning: 'turbo' }, task
    }), { workspaceId, providerId: gateway.id, modelId: discoveredId, task });
    expect(worker.session?.runtime).toBe('pi');
    await expect.poll(() => calls.find(call => JSON.stringify(call.payload?.messages ?? []).includes(task))?.payload)
      .toMatchObject({ model: discoveredId, reasoning_effort: 'turbo' });
    await expect.poll(async () => {
      const last = await win.evaluate(async id => (await window.api.agentSession.historyRange(id))?.messages.at(-1), worker.session!.id);
      return last?.role === 'assistant' ? guiMessageText(last) : undefined;
    }).toBe('Reasoning confirmed.');
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
