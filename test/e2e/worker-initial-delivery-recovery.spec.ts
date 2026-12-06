import { _electron, expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { guiMessageText } from '../../src/shared/guiWorker';
import { defaultRootFor } from '../../src/shared/workspaceRoots';

test('scheduler diagnoses a Core HTTP 400 and retries the original task before waking saved mail', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const fixture = info.outputDir;
  const userData = path.join(fixture, '.dev-sandbox', 'userData');
  const home = path.join(fixture, 'home');
  const workspacePath = path.join(fixture, 'workspace');
  for (const directory of [userData, home, workspacePath]) fs.mkdirSync(directory, { recursive: true });

  const originalTask = 'Check the initial task delivery and reply with the result.';
  const providerMessage = "'reasoning_effort' must be one of: 'low', 'high', 'max'";
  const tokenPlanUrl = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
  const glmRequests: Array<{ path?: string; effort?: string; thinking?: boolean; text: string }> = [];
  const replies = new Map<string, string>();
  const workerRequests: Array<{ text: string; effort?: string }> = [];
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const last = payload.messages.at(-1);
    const content = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((part: { text?: string }) => part.text ?? '').join('');
    const isGlm = payload.model === 'glm-5.4';
    const isRecoveryWorker = payload.model === 'effort-fixture';
    if (isGlm) {
      glmRequests.push({ path: request.url, effort: payload.reasoning_effort, thinking: payload.enable_thinking, text: content });
      if (Object.hasOwn(payload, 'reasoning_effort') && !['low', 'high', 'max'].includes(payload.reasoning_effort)) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'invalid_parameter_error', param: null, message: providerMessage, type: 'invalid_request_error' }));
        return;
      }
    } else if (isRecoveryWorker) {
      workerRequests.push({ text: content, effort: payload.reasoning_effort });
      if (payload.reasoning_effort === 'medium') {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'invalid_parameter_error', param: null, message: providerMessage, type: 'invalid_request_error' }));
        return;
      }
    } else if (last?.role === 'tool') {
      replies.set(last.tool_call_id, content);
    }
    const isWorker = isGlm || isRecoveryWorker;
    const tool = !isWorker && last?.role === 'user' ? /(?:^|\n)fixture-tool:(\w+) (host_\w+) (\{.*\})$/.exec(content.trim()) : null;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (delta: object, finish_reason: string | null) => response.write(`data: ${JSON.stringify({
      id: 'worker-recovery-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
    })}\n\n`);
    if (tool) {
      emit({ tool_calls: [{ index: 0, id: tool[1], type: 'function', function: { name: tool[2], arguments: tool[3] } }] }, null);
      emit({}, 'tool_calls');
    } else {
      emit({ content: isWorker ? 'Worker reached the model.' : 'Scheduler fixture finished.' }, null);
      emit({}, 'stop');
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(model.address() as { port: number }).port}`;
  const provider = { id: 'fixture', name: 'Fixture', baseUrl: `${origin}/v1`,
    apiKey: 'fixture-key', api: 'openai-completions', thinking: { reasoningEffortField: true, levels: { medium: 'medium', high: 'high' } },
    models: [{ id: 'scheduler-fixture', name: 'Scheduler' }, { id: 'effort-fixture', name: 'Worker', reasoning: true }] };
  const tokenPlan = { id: 'qwen-token-plan-cn', name: 'Token Plan fixture',
    baseUrl: tokenPlanUrl, api: 'openai-completions', apiKey: 'fixture-key',
    models: [{ id: 'glm-5.4', name: 'GLM-5.4', reasoning: true }] };
  const workspaceId = 'initial-delivery-fixture';
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', defaultCwd: workspacePath, activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: 'Delivery fixture', path: workspacePath }],
    llm: { activeProviderId: provider.id, activeModelId: 'scheduler-fixture', providers: [provider, tokenPlan] },
    mcp: { enabled: false, servers: [] }, webAccess: { enabled: false }
  }));
  // Leave the configured endpoint intact through routing, SDK sync and serialization.
  // Only the test worker's final network call is redirected to the loopback fixture.
  const transport = path.join(fixture, 'token-plan-transport.cjs');
  fs.writeFileSync(transport, `
    const request = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== ${JSON.stringify(`${tokenPlanUrl}/chat/completions`)}) return request(input, init);
      const local = ${JSON.stringify(`${origin}/compatible-mode/v1/chat/completions`)};
      return request(input instanceof Request ? new Request(local, input) : local, init);
    };
  `);
  const bootstrap = path.join(fixture, 'electron-entry.cjs');
  fs.writeFileSync(bootstrap, `
    const { app } = require('electron');
    const home = ${JSON.stringify(home)};
    require('node:os').homedir = () => home;
    const childProcess = require('node:child_process');
    const spawn = childProcess.spawn;
    childProcess.spawn = (command, args, options) => {
      if (args?.[0] === ${JSON.stringify(path.join(project, 'out/main/agentSession/drivers/pi/worker.cjs'))}) {
        args = ['--require', ${JSON.stringify(transport)}, ...args];
      }
      return spawn(command, args, options);
    };
    require('node:module').syncBuiltinESMExports();
    app.setPath('home', home);
    app.setPath('appData', home);
    app.setAppPath(${JSON.stringify(project)});
    require(${JSON.stringify(path.join(project, 'out/main/index.js'))});
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  Object.assign(env, { MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: randomUUID(), MUSTER_WEB: '0' });
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_WEB_PORT']) delete env[key];
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap, '--disable-gpu'], cwd: fixture, env });
    const win = await app.firstWindow();
    const boot = await win.evaluate(() => window.api.app.bootWait());
    expect(boot.ok, boot.ok ? '' : boot.error).toBe(true);
    const workspace = (await win.evaluate(() => window.api.config.get())).workspaces.find(row => row.id === workspaceId)!;
    const scope = { workspaceId, rootId: defaultRootFor(workspace).id, rootsRevision: workspace.rootsRevision ?? 0 };
    const reference = (providerId: string, modelId: string, reasoning?: string) => win.evaluate(({ scope, providerId, modelId, reasoning }) =>
      window.api.workerRouting.reference({ scope, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui',
        model: { providerId, modelId }, ...(reasoning ? { modelParameters: { reasoning } } : {}) } }), { scope, providerId, modelId, reasoning });
    await expect(reference(tokenPlan.id, 'glm-5.4', 'medium')).rejects.toThrow(/parameter|reasoning/i);
    expect((await reference(tokenPlan.id, 'glm-5.4')).targetRef).toMatch(/^wr1\./);
    const { targetRef } = await reference(provider.id, 'effort-fixture', 'medium');

    let callCount = 0;
    const scheduler = async (tool: string, args: object) => {
      await expect.poll(() => win.evaluate(id => window.api.chat.state(id).then(state => state.busy), workspaceId)).toBe(false);
      const id = `fixture${++callCount}`;
      const sent = await win.evaluate(({ text, workspaceId }) => window.api.chat.send(text, workspaceId),
        { text: `fixture-tool:${id} ${tool} ${JSON.stringify(args)}`, workspaceId });
      expect(sent.accepted, sent.error).toBe(true);
      await expect.poll(() => replies.get(id), { timeout: 10_000 }).toBeDefined();
      return replies.get(id)!;
    };
    for (const effort of [undefined, 'high', 'max']) {
      const task = `Check GLM-5.4 with the ${effort ?? 'provider default'} setting.`;
      const glmRef = (await reference(tokenPlan.id, 'glm-5.4', effort)).targetRef;
      const started = JSON.parse(await scheduler('host_sessions_create', { target: { targetRef: glmRef }, task,
        name: `GLM fixture ${effort ?? 'default'}`, isolation: 'shared', select: false, notifyOnCompletion: false }));
      expect(started).toMatchObject({ ok: true, result: { status: 'starting', sessionId: expect.any(String) } });
      await expect.poll(() => glmRequests.find(row => row.text.includes(task))).toMatchObject({
        path: '/compatible-mode/v1/chat/completions', effort, thinking: effort ? true : undefined
      });
      await expect.poll(async () => {
        const last = await win.evaluate(id => window.api.agentSession.historyRange(id).then(value => value?.messages.at(-1)), started.result.sessionId);
        return last?.role === 'assistant' ? guiMessageText(last) : undefined;
      }).toBe('Worker reached the model.');
    }
    const launch = JSON.parse(await scheduler('host_sessions_create', { target: { targetRef }, task: originalTask,
      name: 'Retry fixture', isolation: 'shared', select: false }));
    expect(launch).toMatchObject({ ok: true, result: { status: 'starting', assignment: { receipt: 'stored' } } });
    const worker = (await win.evaluate(() => window.api.sessions.list())).sessions.find(row => row.id === launch.result.sessionId)!;
    expect(worker.runtime).toBe('pi');
    const history = () => win.evaluate(id => window.api.agentSession.historyRange(id), worker.id);
    await expect.poll(async () => (await history())?.messages.at(-1)?.error).toContain(providerMessage);
    const failedId = (await history())!.messages.at(-1)!.id;
    const blocked = JSON.parse(await scheduler('host_sessions_observe', { sessionId: worker.id }));
    expect(blocked).toMatchObject({ ok: true, result: { routing: { state: 'blocked', reason: 'invalid-choice', retryInitialDelivery: true,
      providerError: { status: 400, code: 'invalid_parameter_error', message: providerMessage },
      candidateDiagnostics: expect.arrayContaining([expect.objectContaining({ stage: 'failed', code: 'request-rejected' })]) } } });
    const updated = await scheduler('host_sessions_update', { sessionId: worker.id, thinking: 'high' });
    expect(updated).toContain('"applied":"immediate"');
    expect(updated).toContain('"thinkingLevel":"high"');
    const mail = JSON.parse(await scheduler('host_mail_send', { to: worker.id, text: 'A reminder saved while the Worker was blocked.' }));
    expect(mail).toMatchObject({ ok: true, result: { stored: true, wake: 'pending' } });
    await expect.poll(async () => JSON.parse(await scheduler('host_mail_read', { box: 'sent', messageId: mail.result.messageId })).result?.wakeError,
      { timeout: 7000 }).toContain('retryInitialDelivery');
    expect(workerRequests).toHaveLength(1);
    const retry = JSON.parse(await scheduler('host_sessions_recover', { sessionId: worker.id, retryInitialDelivery: true }));
    expect(retry).toMatchObject({ ok: true, result: { sessionId: worker.id, state: 'starting', attempt: 2 } });
    await expect.poll(() => workerRequests.length, { timeout: 15_000 }).toBe(3);
    expect(workerRequests[0]).toMatchObject({ text: expect.stringContaining(originalTask), effort: 'medium' });
    expect(workerRequests[1]).toMatchObject({ text: expect.stringContaining(originalTask), effort: 'high' });
    expect(workerRequests[2]).toMatchObject({ text: expect.stringContaining('邮箱收到'), effort: 'high' });
    await expect.poll(async () => (await history())?.busy).toBe(false);
    const messages = (await history())!.messages;
    expect(messages.find(message => message.id === failedId)?.error).toContain(providerMessage);
    expect(messages.filter(message => message.workerTask)).toHaveLength(1);
    const recovered = (await win.evaluate(() => window.api.sessions.list())).sessions.filter(row => row.name === 'Retry fixture');
    expect(recovered.map(row => row.id)).toEqual([worker.id]);
    expect(recovered[0].workerRouting?.phase).toBe('idle');
  } finally {
    if (app) await app.close();
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});
