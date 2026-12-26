/** Real scheduler IPC and Pi lifecycle against a local model, in a disposable profile. */
import { test as base, expect } from './fixtures/electron';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const staleContext = 'This extension ctx is stale after session replacement or reload';
type ModelFixture = { baseUrl: string; requests: () => number };
const test = base.extend<{}, { model: ModelFixture }>({
  model: [async ({}, use) => {
    let requests = 0;
    const server = createServer((req, res) => {
      req.on('end', () => {
        const index = ++requests;
        const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
          id: `replacement-${index}`, object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }]
        }) + '\n\n';
        if (index === 1) {
          // A tool-only question suspends the real scheduler until UI Stop.
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(chunk({ tool_calls: [{ index: 0, id: 'pending-stop-question', type: 'function', function: {
            name: 'host_ask', arguments: JSON.stringify({ kind: 'choice', questions: [{
              id: 'continue', question: 'Local pending question', options: [{ label: 'Continue local test' }]
            }] })
          } }] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
          return;
        }
        if (index === 2 || index === 4) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Local fixture retryable turn' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(chunk({ content: `Local lifecycle response ${index}` }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      });
      req.resume();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try { await use({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests: () => requests }); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, { scope: 'worker' }]
});

test.use({ isolatedSandbox: true });

test('停止、失败重试和清空重建后仍能发送，不调用旧扩展上下文', async ({ appCtx, model }) => {
  const { win, app, consoleErrors } = appCtx;
  const mainErrors: string[] = [];
  app.process().stderr?.on('data', chunk => mainErrors.push(String(chunk)));
  await win.evaluate(async baseUrl => {
    await window.api.config.update({ llm: {
      activeProviderId: 'replacement-fixture', activeModelId: 'mock', providers: [{
        id: 'replacement-fixture', name: 'Local replacement fixture', enabled: true,
        api: 'openai-completions', baseUrl, apiKey: 'local-test', models: [{ id: 'mock', name: 'Mock' }]
      }]
    } });
    await window.api.chat.clear();
  }, model.baseUrl);
  await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
  const panel = win.locator('.agent-float-panel');
  const history = () => win.evaluate(async () => (await window.api.chat.historyRange()).messages);
  const send = async (text: string) => {
    expect(await win.evaluate(text => window.api.chat.send(text), text)).toMatchObject({ accepted: true });
  };
  const idle = () => expect(panel.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
  const completed = async (index: number) => {
    await expect(panel.getByText(`Local lifecycle response ${index}`, { exact: true })).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => (await history()).some(message => message.role === 'assistant' &&
      message.content === `Local lifecycle response ${index}` && !!message.finishedAt && !message.error)).toBe(true);
    await idle();
  };

  await send('wait for local question');
  await expect.poll(model.requests).toBe(1);
  // The pending-question shortcut repeats the title. Verify the actual interactive question.
  const question = panel.locator('.ac-uq');
  await expect(question.getByText('Local pending question', { exact: true })).toBeVisible();
  await expect(question.getByRole('button', { name: 'Continue local test', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '停止', exact: true }).click();
  await expect.poll(async () => (await history()).some(message => message.userQuestion?.status === 'aborted')).toBe(true);
  await idle();
  expect(model.requests()).toBe(1);

  await send('produce local authentication error');
  await expect.poll(async () => (await history()).some(message => message.role === 'assistant' && !!message.error)).toBe(true);
  await idle();
  expect(await win.evaluate(() => window.api.chat.retry())).toMatchObject({ accepted: true });
  await completed(3);

  // A provider error retires the Pi session. Clear must itself succeed before
  // any retry/rebuild can refresh the controller's captured extension API.
  await send('retire another local session');
  await expect.poll(model.requests).toBe(4);
  await expect.poll(async () => (await history()).at(-1)?.error).toContain('Local fixture retryable turn');
  await idle();
  for (const index of [5, 6]) {
    await win.evaluate(async () => {
      await window.api.chat.clear();
      await window.api.chat.setMode('ask');
      await window.api.chat.setMode('default');
    });
    expect(await history()).toEqual([]);
    await send(`fresh local session ${index}`);
    await completed(index);
  }
  expect((await history()).some(message => message.error?.includes(staleContext))).toBe(false);
  expect([...consoleErrors, ...mainErrors].join('\n')).not.toContain(staleContext);
});
