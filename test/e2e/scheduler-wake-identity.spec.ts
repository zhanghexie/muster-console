import { _electron, expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { defaultRootFor } from '../../src/shared/workspaceRoots';
import { installCodexAppServer } from './fixtures/codex-app-server';

// Both model endpoints are local scripts. Real Pi, the Codex driver, mailbox,
// waitFor and delivery review must all agree on who owns the continuation.
test('a Worker reply resumes the original scheduler for cross-Harness launch and review', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const workspaceId = 'scheduler-identity';
  const cwd = info.outputDir;
  const workspace = path.join(cwd, 'workspace');
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const { env, ledger } = installCodexAppServer(cwd, workspace, userData, ['pi', 'codex-gui']);
  env.MUSTER_INSTANCE_ID = randomUUID();
  env.MUSTER_WEB = '0';

  let senderId: string, piRef: string, codexRef: string, review: { sessionId: string; deliveryRef: string };
  const results = new Map<string, string>();
  let continuations = 0;
  const note = 'verify-in-resumed-turn-' + randomUUID();
  const launch = (name: string, targetRef: string) => ({ target: { targetRef }, name, task: 'worker-check-' + name,
    isolation: 'shared', select: false });
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    const last = messages.at(-1);
    // Pi puts the actual notification in a separate message immediately before its trigger.
    const input = JSON.stringify(messages.slice(messages.findLastIndex((m: { role: string }) => m.role === 'assistant') + 1));
    const text = typeof last.content === 'string' ? last.content : last.content.map((p: { text?: string }) => p.text ?? '').join('');
    let tool: { id: string; name: string; args: object } | undefined;
    if (last.role === 'tool') {
      results.set(last.tool_call_id, text);
      if (last.tool_call_id === 'workerLaunch') {
        tool = { id: 'workerMail', name: 'host_mail_send', args: { to: 'scheduler', text: 'Worker report is ready.' } };
      } else if (last.tool_call_id === 'resumedLaunch') {
        tool = { id: 'resumedReview', name: 'host_sessions_review', args: { ...review, decision: 'verified' } };
      }
    } else if (last.role === 'user') {
      if (input.includes('[续接]') && input.includes(note)) {
        continuations++;
        tool = { id: 'resumedLaunch', name: 'host_sessions_create', args: launch('successor', codexRef) };
      } else if (text.includes('worker-check-original')) {
        tool = { id: 'workerStatus', name: 'host_sessions_setStatus', args: { phase: 'done', note: 'verified' } };
      } else if (text.includes('fixture-start-assignment')) {
        tool = { id: 'initialLaunch', name: 'host_sessions_create', args: { ...launch('original', piRef), notifyOnCompletion: false } };
      } else if (text.includes('fixture-arm-wait')) {
        tool = { id: 'armWait', name: 'host_waitFor', args: { condition: { kind: 'mail', from: senderId }, note } };
      } else if (text.includes('fixture-send-reply')) {
        // The same request must fail as a Worker and succeed as the resumed scheduler.
        tool = { id: 'workerLaunch', name: 'host_sessions_create', args: launch('successor', codexRef) };
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (delta: object, finish_reason: string | null) => res.write('data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
    }) + '\n\n');
    emit(tool ? { tool_calls: [{ index: 0, id: tool.id, type: 'function',
      function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { content: 'Fixture completed.' }, null);
    emit({}, tool ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const providerId = 'loopback', modelId = 'fixture';
    const baseUrl = 'http://127.0.0.1:' + (model.address() as { port: number }).port + '/v1';
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      locale: 'zh-CN', defaultCwd: workspace, activeWorkspaceId: workspaceId,
      workspaces: [{ id: workspaceId, name: 'Identity fixture', path: workspace }],
      llm: { activeProviderId: providerId, activeModelId: modelId, providers: [{
        id: providerId, name: 'Fixture', baseUrl, api: 'openai-completions', apiKey: 'fixture',
        models: [{ id: modelId, name: 'Offline' }]
      }] }, mcp: { enabled: false, servers: [] }, webAccess: { enabled: false }
    }));
    app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd, env });
    const page = await app.firstWindow();
    const boot = await page.evaluate(() => window.api.app.bootWait());
    expect(boot.ok, boot.ok ? '' : boot.error).toBe(true);
    const config = await page.evaluate(() => window.api.config.get());
    const ws = config.workspaces.find(row => row.id === workspaceId)!;
    const scope = { workspaceId, rootId: defaultRootFor(ws).id, rootsRevision: ws.rootsRevision ?? 0 };
    piRef = (await page.evaluate(({ scope, providerId, modelId }) => window.api.workerRouting.reference({
      scope, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui', model: { providerId, modelId } }
    }), { scope, providerId, modelId })).targetRef;
    const catalog = await page.evaluate(scope => window.api.agentSession.listCodexModels(scope, true), scope);
    expect(catalog).toMatchObject({ ok: true, items: expect.arrayContaining([expect.objectContaining({ id: 'chosen' })]) });
    codexRef = (await page.evaluate(scope => window.api.workerRouting.reference({
      scope, config: { harnessId: 'codex', runtimeId: 'codex-gui', surface: 'gui',
        model: { providerId: 'codex-gui', modelId: 'chosen' } }
    }), scope)).targetRef;
    const sender = await page.evaluate(scope => window.api.sessions.create({ ...scope, name: 'Reporter', runtime: 'pi' }), scope);
    senderId = sender.id;
    const row = (id: string) => page.evaluate(async id => (await window.api.sessions.list()).sessions.find(s => s.id === id), id);
    const result = async (id: string) => {
      await expect.poll(() => results.get(id), { message: 'Missing tool receipt ' + id, timeout: 20_000 }).toBeDefined();
      const receipt = JSON.parse(results.get(id)!);
      expect(receipt, id).toMatchObject({ ok: true });
      return receipt.result;
    };
    const send = async (text: string) => {
      await expect.poll(() => page.evaluate(id => window.api.chat.state(id).then(s => s.busy), workspaceId)).toBe(false);
      expect(await page.evaluate(({ text, workspaceId }) => window.api.chat.send(text, workspaceId), { text, workspaceId }))
        .toMatchObject({ accepted: true });
    };
    await send('fixture-start-assignment');
    const { sessionId } = await result('initialLaunch');
    await result('workerStatus');
    await expect.poll(async () => (await row(sessionId))?.workerDelivery?.review, { timeout: 20_000 }).toBe('pending');
    review = { sessionId, deliveryRef: (await row(sessionId))!.workerDelivery!.deliveryRef! };
    await send('fixture-arm-wait');
    await result('armWait');
    await expect.poll(() => page.evaluate(id => window.api.chat.state(id).then(s => s.busy), workspaceId)).toBe(false);
    expect(await page.evaluate(id => window.api.agentSession.send(id, 'fixture-send-reply'), senderId))
      .toMatchObject({ ok: true });
    await result('workerMail');
    expect(JSON.parse(results.get('workerLaunch')!)).toMatchObject({
      ok: false, error: expect.stringContaining('Cross-Harness Worker creation requires asSubagent=true')
    });
    const successor = await result('resumedLaunch');
    await result('resumedReview');
    expect(continuations).toBe(1);
    const launched = await row(successor.sessionId);
    expect(launched).toMatchObject({ orchestrated: true, runtime: 'codex-gui', workspaceId });
    expect(launched?.parentSessionId).toBeUndefined();
    expect((await row(sessionId))?.workerDelivery?.review).toBe('verified');
    await expect.poll(() => fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : '', { timeout: 20_000 })
      .toContain('worker-check-successor');
    const turns = fs.readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(turns).toMatchObject([{ model: 'chosen', text: expect.stringContaining('worker-check-successor') }]);
  } finally {
    await app?.close();
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});
