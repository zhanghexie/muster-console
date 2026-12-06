import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test as base } from './fixtures/electron';

type Endpoint = { send: (text: string) => Promise<void>; busy: () => Promise<boolean> };
type ToolReceipt<T> = { ok: boolean; result?: T; error?: string };
type ModelMessage = { role: string; content: string | Array<{ text?: string }>; tool_call_id?: string };
interface ModelFixture {
  start<T>(endpoint: Endpoint, tool: string, action: string, params: Record<string, unknown>): Promise<{
    returned: () => boolean;
    receipt: () => Promise<ToolReceipt<T>>;
  }>;
}

async function withModel(win: Page, use: (model: ModelFixture) => Promise<void>): Promise<void> {
  const commands = new Map<string, { name: string; args: unknown }>();
  const results = new Map<string, string>();
  const requests: Array<{ role?: string; fixture?: string; toolCallId?: string }> = [];
  let nextId = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'mock', object: 'model' }] }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const { messages, tools } = JSON.parse(body) as { messages: ModelMessage[]; tools?: Array<{ function: { name: string } }> };
    const last = messages.at(-1);
    const content = typeof last?.content === 'string' ? last.content : last?.content?.map(block => block.text ?? '').join('') ?? '';
    const id = last?.role === 'user' ? /\bbusiness-confirmation-fixture-(\d+)\b/.exec(content)?.[1] : undefined;
    requests.push({ role: last?.role, fixture: id, toolCallId: last?.tool_call_id });
    const command = id ? commands.get(id) : undefined;
    if (last?.role === 'tool' && last.tool_call_id) results.set(last.tool_call_id, content);
    const exposed = command && tools?.some(tool => tool.function.name === command.name);
    if (command && !exposed) results.set(`confirmation-${id}`, JSON.stringify({ ok: false, error: `${command.name} is not advertised` }));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta: object, finish: string | null = null) => {
      res.write(`data: ${JSON.stringify({ id: 'business-confirmation-test', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    };
    if (command && exposed) {
      send({ tool_calls: [{ index: 0, id: `confirmation-${id}`, type: 'function', function: { name: command.name, arguments: JSON.stringify(command.args) } }] });
      send({}, 'tool_calls');
    } else {
      send({ content: 'Completed local fixture tool turn.' });
      send({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing model fixture port');
    await win.evaluate(async baseUrl => {
      await window.api.config.update({ locale: 'zh-CN', openai: { baseUrl, apiKey: 'local-test', model: 'mock' },
        llm: { activeProviderId: 'approval-fixture', activeModelId: 'mock', providers: [{ id: 'approval-fixture', name: 'Approval fixture',
          enabled: true, api: 'openai-completions', baseUrl, apiKey: 'local-test', models: [{ id: 'mock', name: 'Mock' }] }] } });
    }, `http://127.0.0.1:${address.port}/v1`);
    await use({ async start<T>(endpoint: Endpoint, name: string, action: string, params: Record<string, unknown>) {
      const id = String(++nextId);
      const callId = `confirmation-${id}`;
      commands.set(id, { name, args: { action, params } });
      await endpoint.send(`business-confirmation-fixture-${id}`);
      return {
        returned: () => results.has(callId),
        receipt: async () => {
          try { await expect.poll(() => results.get(callId), { timeout: 20_000 }).toBeTruthy(); }
          catch (error) { throw new Error(`Missing ${name}/${action} fixture receipt. Model request sequence: ${JSON.stringify(requests)}`, { cause: error }); }
          await expect.poll(endpoint.busy).toBe(false);
          return JSON.parse(results.get(callId)!) as ToolReceipt<T>;
        }
      };
    } });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

const test = base.extend<{ model: ModelFixture; workspace: { id: string; cwd: string } }>({
  workspace: async ({ appCtx: { app, win } }, use) => {
    const sandbox = await app.evaluate(() => process.cwd());
    const cwd = await fs.realpath(await fs.mkdtemp(path.join(sandbox, 'business-confirmation-')));
    const response = await win.evaluate(cwd => window.api.workspaces.open(cwd), cwd);
    expect(response.ok, response.message).toBe(true);
    expect(response.activeWorkspaceId).toBeTruthy();
    await use({ id: response.activeWorkspaceId!, cwd });
  },
  model: async ({ appCtx: { win } }, use) => withModel(win, use)
});
test.use({ isolatedSandbox: true, isolateUserHome: true });

test('public scheduler validate leaves first workflow start waiting for fingerprint confirmation', async ({ appCtx: { win }, workspace, model }) => {
  const name = 'scheduler-first-trust';
  const directory = path.join(workspace.cwd, '.muster', 'workflows', name);
  const probe = 'fixture read result after workflow confirmation';
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(workspace.cwd, 'evidence.txt'), probe);
  await fs.writeFile(path.join(directory, 'graph.json'), JSON.stringify({ version: 'graph.v1', id: name, name: 'Trust fixture', architecture: 'single',
    nodes: [{ id: 'probe', type: 'read', name: 'Read fixture evidence', config: { path: 'evidence.txt' } }], edges: [],
    budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 60_000, maxExpansions: 0 } }));

  const endpoint: Endpoint = {
    send: async text => {
      const result = await win.evaluate(({ text, ws }) => window.api.chat.send(text, ws), { text, ws: workspace.id });
      expect(result.accepted, result.error).toBe(true);
    },
    busy: async () => (await win.evaluate(ws => window.api.chat.state(ws), workspace.id)).busy
  };
  const start = <T,>(action: string, params: Record<string, unknown> = action === 'list' ? {} : { name }) => model.start<T>(endpoint, 'host_workflow_run', action, params);
  const trust = async () => (await (await start<{ workflows: Array<{ name: string; trust: string }> }>('list')).receipt()).result?.workflows.find(item => item.name === name)?.trust;
  expect(await trust()).toBe('never');
  const validation = await (await start<{ ok: boolean; fingerprint: string }>('validate')).receipt();
  expect(validation).toMatchObject({ ok: true, result: { ok: true, trust: 'never' } });
  const fingerprint = validation.result?.fingerprint;
  expect(fingerprint).toMatch(/^[a-f0-9]{16}$/);
  expect(await trust()).toBe('never');

  const open = await start('start');
  const confirmation = win.getByRole('dialog', { name: `首次运行工作流：${name}`, exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText(fingerprint!);
  expect(open.returned()).toBe(false);
  const overview = () => win.evaluate(ws => window.api.workflow.overview(ws), workspace.id);
  expect((await overview()).active).toEqual([]);
  expect((await overview()).recent).toEqual([]);
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  expect(await open.receipt()).toMatchObject({ ok: false, error: expect.stringContaining('未确认') });
  await expect(confirmation).toBeHidden();
  expect((await overview()).active).toEqual([]);
  expect((await overview()).recent).toEqual([]);
  expect(await trust()).toBe('never');

  const approved = await start<{ runId: string; authorization: { source: string; fingerprint: string; approvalId: string } }>('start');
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '确认执行', exact: true }).click();
  const receipt = await approved.receipt();
  expect(receipt.ok, receipt.error).toBe(true);
  expect(receipt.result).toMatchObject({ runId: expect.any(String), authorization: {
    source: 'user-confirmed', fingerprint, approvalId: expect.stringMatching(/^[a-f0-9-]{36}$/)
  } });
  const runId = receipt.result!.runId;
  await expect.poll(async () => (await overview()).recent.find(run => run.runId === runId)?.status).toBe('completed');
  const completed = await (await start('get', { runId })).receipt();
  expect(completed).toMatchObject({ ok: true, result: {
    status: 'completed', graphVersionId: fingerprint, result: { probe }, authorization: receipt.result!.authorization
  } });
  expect(await trust()).toBe('trusted');
  expect(await (await start('start')).receipt()).toMatchObject({ ok: true, result: {
    authorization: { source: 'existing-trust', fingerprint }
  } });
  await expect(confirmation).toBeHidden();
});

test('GUI Worker automatic and manual permissions both wait for global package confirmation', async ({ appCtx: { app, win }, workspace, model }) => {
  const worker = await win.evaluate(async ({ workspaceId, cwd }) => {
    const session = await window.api.sessions.create({ workspaceId, cwd, runtime: 'pi', force: true, guiMode: 'auto', name: 'Publishing GUI Worker' });
    await window.api.sessions.select(session.id);
    const model = await window.api.agentSession.setModel(session.id, { providerId: 'approval-fixture', modelId: 'mock' });
    if (!model.ok) throw new Error(model.error || 'Could not select the GUI fixture model');
    return session;
  }, { workspaceId: workspace.id, cwd: workspace.cwd });
  const endpoint: Endpoint = {
    send: async text => {
      const result = await win.evaluate(({ id, text }) => window.api.agentSession.send(id, text), { id: worker.id, text });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    },
    busy: async () => (await win.evaluate(id => window.api.agentSession.historyRange(id), worker.id))?.busy ?? true
  };
  const id = 'gui-publish-confirmation';
  const start = <T,>(action: string, params: Record<string, unknown>) => model.start<T>(endpoint, 'host_extensions_run', action, params);
  const create = await (await start<{ draftId: string }>('create', { id, scope: 'global' })).receipt();
  expect(create.ok, create.error).toBe(true);
  const draftId = create.result!.draftId;
  const manifest = { id, name: 'Publishing fixture', scope: 'global', surface: { kind: 'sidebar', entry: 'panel.html' },
    domain: { entry: 'domain.mjs' }, permissions: [] };
  for (const [file, text] of [
    ['extension.json', JSON.stringify(manifest)],
    ['panel.html', '<p>Publishing fixture</p>'],
    ['domain.mjs', 'export function createDomainRuntime() { return {}; }']
  ]) {
    const receipt = await (await start('write', { draftId, path: file, text })).receipt();
    expect(receipt.ok, receipt.error).toBe(true);
  }

  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const installed = path.join(userData, 'extensions', 'global', id);
  const confirmation = win.getByRole('dialog', { name: '发布全局扩展', exact: true });
  const pending = await start<{ status: string; fingerprint: string }>('submit', { draftId });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText(id);
  const fingerprint = (await confirmation.innerText()).match(/package-extension:[a-f0-9]{64}/)?.[0];
  expect(fingerprint).toBeTruthy();
  expect(pending.returned()).toBe(false);
  await expect(fs.access(installed)).rejects.toMatchObject({ code: 'ENOENT' });
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  expect(await pending.receipt()).toMatchObject({ ok: true, result: { status: 'cancelled', scope: 'global', fingerprint, confirmation: 'not-obtained' } });
  await expect(confirmation).toBeHidden();
  await expect(fs.access(installed)).rejects.toMatchObject({ code: 'ENOENT' });

  const automatic = await start<{ status: string; approvalId: string }>('submit', { draftId });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '确认执行', exact: true }).click();
  const automaticReceipt = await automatic.receipt();
  expect(automaticReceipt).toMatchObject({ ok: true, result: { status: 'published', scope: 'global', fingerprint,
    confirmation: 'user-confirmed', approvalId: expect.stringMatching(/^[a-f0-9-]{36}$/) } });
  const panel = path.join(installed, 'panel.html');
  const original = await fs.readFile(panel, 'utf8');
  const updatedText = '<p>Publishing fixture version two</p>';
  const update = await (await start<{ draftId: string }>('create', { id, scope: 'global', expectedFingerprint: fingerprint! })).receipt();
  expect(update.ok, update.error).toBe(true);
  const updateDraft = update.result!.draftId;
  const edited = await (await start('write', { draftId: updateDraft, path: 'panel.html', text: updatedText })).receipt();
  expect(edited.ok, edited.error).toBe(true);

  const manual = await win.evaluate(async id => {
    const configured = await window.api.sessions.setConfigurePermissions(id, true);
    return configured.ok ? window.api.agentSession.setMode(id, 'standard') : configured;
  }, worker.id);
  expect(manual.ok, manual.error).toBe(true);
  const approved = await start<{ status: string; fingerprint: string; approvalId: string }>('submit', { draftId: updateDraft });
  const workerApproval = async () => (await win.evaluate(id => window.api.agentSession.historyRange(id), worker.id))?.messages.find(message => message.approval)?.approval;
  await expect.poll(async () => (await workerApproval())?.approvalId).toBeTruthy();
  const approvalId = (await workerApproval())!.approvalId;
  expect(await win.evaluate(({ sessionId, approvalId }) => window.api.agentSession.respondApproval({ sessionId, approvalId, approved: true }),
    { sessionId: worker.id, approvalId })).toEqual({ ok: true });
  const updateConfirmation = win.getByRole('dialog', { name: '发布全局扩展更新', exact: true });
  await expect(updateConfirmation).toBeVisible();
  const newFingerprint = (await updateConfirmation.innerText()).match(/package-extension:[a-f0-9]{64}/)?.[0];
  expect(newFingerprint).toBeTruthy();
  expect(newFingerprint).not.toBe(fingerprint);
  expect(approved.returned()).toBe(false);
  expect(await fs.readFile(panel, 'utf8')).toBe(original);
  await updateConfirmation.getByRole('button', { name: '确认执行', exact: true }).click();
  const manualReceipt = await approved.receipt();
  expect(manualReceipt).toMatchObject({ ok: true, result: { status: 'published', scope: 'global', fingerprint: newFingerprint,
    confirmation: 'user-confirmed', approvalId: expect.stringMatching(/^[a-f0-9-]{36}$/) } });
  expect(manualReceipt.result!.approvalId).not.toBe(automaticReceipt.result!.approvalId);
  expect(await fs.readFile(panel, 'utf8')).toBe(updatedText);
  expect(JSON.parse(await fs.readFile(path.join(installed, 'extension.json'), 'utf8'))).toMatchObject({ id, scope: 'global' });
});
