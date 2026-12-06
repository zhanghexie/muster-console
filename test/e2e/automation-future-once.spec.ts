import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { test, expect } from './fixtures/electron';
import type { PromptTask } from '../../src/shared/types';

test.use({ isolatedSandbox: true });

test('scheduler creates a distant once task without starting its Worker early', async ({ appCtx: { win } }) => {
  const toolName = 'host_automations_run';
  const toolResults: string[] = [];
  const model = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const { messages, tools } = JSON.parse(body) as {
      messages: Array<{ role: string; content: string | Array<{ text?: string }> }>;
      tools?: Array<{ function: { name: string } }>;
    };
    const last = messages.at(-1);
    const content = typeof last?.content === 'string' ? last.content : last?.content?.map(block => block.text ?? '').join('') ?? '';
    const invocation = last?.role === 'user' && /(?:^|\n)tool:host_automations_run (\{[^\n]+\})\s*$/.exec(content);
    if (last?.role === 'tool') toolResults.push(content);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta: object, finish: string | null = null) => {
      res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    };
    if (invocation && tools?.some(tool => tool.function.name === toolName)) {
      send({ tool_calls: [{ index: 0, id: `automation-${toolResults.length}`, type: 'function', function: { name: toolName, arguments: invocation[1] } }] });
      send({}, 'tool_calls');
    } else {
      send({ content: 'Automation fixture finished.' });
      send({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const name = 'Distant once automation fixture';
  let taskId: string | undefined;
  try {
    const address = model.address();
    if (!address || typeof address === 'string') throw new Error('Missing model fixture port');
    await win.evaluate(async baseUrl => {
      await window.api.config.update({
        openai: { baseUrl, apiKey: 'local-test', model: 'mock' },
        llm: { activeProviderId: 'automation-fixture', activeModelId: 'mock', providers: [{ id: 'automation-fixture', name: 'Automation fixture',
          enabled: true, api: 'openai-completions', baseUrl, apiKey: 'local-test', models: [{ id: 'mock', name: 'Mock' }] }] }
      });
      await window.api.chat.setMode('default');
    }, `http://127.0.0.1:${address.port}/v1`);

    const run = async <T,>(action: string, params: Record<string, unknown>): Promise<T> => {
      const next = toolResults.length;
      const accepted = await win.evaluate(text => window.api.chat.send(text), `tool:${toolName} ${JSON.stringify({ action, params })}`);
      expect(accepted.accepted, accepted.error).toBe(true);
      await expect.poll(() => toolResults[next], { timeout: 20_000 }).toBeTruthy();
      await expect.poll(() => win.evaluate(() => window.api.chat.state())).toMatchObject({ busy: false });
      const reply = JSON.parse(toolResults[next]) as { ok: boolean; result: T; error?: string };
      expect(reply.ok, reply.error).toBe(true);
      return reply.result;
    };

    const at = new Date(Date.now() + 26 * 24 * 60 * 60 * 1000).toISOString();
    const { task } = await run<{ task: PromptTask }>('create', {
      name, runtime: 'pi', prompt: 'Reply with a short fixture label.', schedule: { kind: 'once', at }
    });
    taskId = task.id;
    expect(task).toMatchObject({ enabled: true, runCount: 0, nextRunAt: Date.parse(at) });

    // Observe beyond Node's 1 ms overflow fallback before reading the live task and run ledger.
    await delay(300);
    const { automations } = await run<{ automations: PromptTask[] }>('list', {});
    const current = automations.find(item => item.id === taskId);
    expect(current).toMatchObject({ enabled: true, runCount: 0, nextRunAt: Date.parse(at) });
    expect(current?.lastRunAt).toBeUndefined();
    expect(await win.evaluate(id => window.api.services.runs(id), taskId)).toEqual({ runs: [] });

    expect(await run('delete', { automationId: taskId })).toMatchObject({ deleted: true, automationId: taskId });
    const after = await run<{ automations: PromptTask[] }>('list', {});
    expect(after.automations.some(item => item.id === taskId)).toBe(false);
    taskId = undefined;
  } finally {
    try {
      await win.evaluate(async name => {
        const { services } = await window.api.services.list() as { services: PromptTask[] };
        for (const task of services) if (task.name === name) await window.api.services.delete(task.id);
      }, name);
    } finally {
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
    }
  }
});
