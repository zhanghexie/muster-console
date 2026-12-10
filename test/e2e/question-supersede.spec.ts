/** 真 Electron/preload/调度工具等待链；mock LLM 只负责可重复发起 askQuestion。 */
import { test as base, expect } from './fixtures/electron';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// 独立动态端口，避免复用其他测试的 mock 服务或子进程退出竞态。
const test = base.extend<{}, { questionPort: number }>({
  questionPort: [async ({}, use) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const messages = JSON.parse(body).messages ?? [];
        const last = messages.at(-1) ?? {};
        const text = typeof last.content === 'string' ? last.content : (last.content ?? []).map((b: any) => b.text ?? '').join('');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const emit = (delta: unknown, finish_reason: string | null = null) => res.write('data: ' + JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
        if (last.role === 'user' && text.includes('tool:askQuestion')) {
          emit({ tool_calls: [{ index: 0, id: 'question', type: 'function', function: { name: 'host_ask', arguments: JSON.stringify({ kind: 'choice', questions: [{ id: 'which', question: '选择方案？', options: [{ label: '方案A' }, { label: '方案B' }] }] }) } }] });
          emit({}, 'tool_calls');
        } else {
          emit({ content: last.role === 'tool'
            ? (/may not have seen it/i.test(text) ? '【mock】收到等待超时' : '【mock】提问已结算')
            : '【mock】收到：' + text });
          emit({}, 'stop');
        }
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try { await use((server.address() as AddressInfo).port); }
    finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  }, { scope: 'worker' }]
});

test.use({ isolatedSandbox: true, isolateUserHome: true });

test('无正文提问卡可见且能作答，普通消息仍可取代后续提问', async ({ appCtx, questionPort }) => {
  const { app, win } = appCtx;
  await win.evaluate(async baseUrl => {
    const api = (window as any).api;
    await api.config.update({
      openai: { baseUrl, apiKey: 'mock-key', model: 'mock' },
      llm: { activeProviderId: 'question-fixture', activeModelId: 'mock', providers: [{
        id: 'question-fixture', name: 'Question fixture', enabled: true, api: 'openai-completions',
        baseUrl, apiKey: 'mock-key', models: [{ id: 'mock', name: 'Mock' }]
      }] }
    });
    await api.chat.clear();
    await api.chat.send('tool:askQuestion ' + JSON.stringify({ questions: [{ id: 'which', question: '选择方案？', options: [{ label: '方案A' }, { label: '方案B' }] }] }));
  }, `http://127.0.0.1:${questionPort}/v1`);
  const history = () => win.evaluate(() => (window as any).api.chat.historyRange().then((page: { messages: unknown[] }) => page.messages));
  await expect.poll(async () => {
    const messages = await history();
    const failed = messages.find((m: any) => m.error);
    if (failed) throw new Error(JSON.stringify(failed));
    return messages.some((m: any) => m.userQuestion?.status === 'pending') ? 'pending' : JSON.stringify(messages);
  }, { timeout: 15000 }).toBe('pending');
  // A tool-only request appears in the composer and its answer at the original transcript anchor.
  await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
  const panel = win.locator('.agent-float-panel');
  const question = panel.locator('.agent-chat-composer-wrap .ac-uq');
  await expect(panel.locator('.chat-list .ac-uq')).toHaveCount(0);
  await expect(panel.locator('.agent-chat-composer-wrap').getByRole('timer')).toBeVisible();
  await expect(panel.locator('.agent-chat-composer-wrap .composer-request-summary').getByText('待回答', { exact: true })).toBeVisible();
  await expect(question.getByText('选择方案？', { exact: true })).toBeVisible();
  await expect(question.getByRole('button', { name: '方案B', exact: true })).toBeVisible();
  await question.getByRole('button', { name: '方案A', exact: true }).click();
  await question.getByRole('button', { name: '提交回答', exact: true }).click();
  await expect.poll(async () => (await history()).some((m: any) =>
    m.userQuestion?.status === 'answered' && m.userQuestion.answers?.[0]?.selected?.[0] === '方案A'
  ), { timeout: 10000 }).toBe(true);
  await expect(panel.locator('.chat-list .ac-uq-settled-a').getByText('方案A', { exact: true })).toBeVisible();
  await expect(panel.locator('.chat-list').getByRole('button', { name: '提交回答' })).toHaveCount(0);
  await expect(panel.getByText('【mock】提问已结算', { exact: true })).toBeVisible({ timeout: 15000 });

  // Preserve the independent free-text supersede path after an answered card.
  await win.evaluate(() => (window as any).api.chat.send('tool:askQuestion'));
  await expect.poll(async () => (await history()).some((m: any) =>
    m.userQuestion?.status === 'pending'
  ), { timeout: 15000 }).toBe(true);
  await expect(question.getByRole('button', { name: '方案A', exact: true })).toBeVisible();
  const text = '- [会话批注] 原文：“方案A”；用户批注：先检查日志';
  expect(await win.evaluate(t => (window as any).api.chat.send(t), text)).toMatchObject({ accepted: true });
  await expect.poll(async () => (await history()).some((m: any) => m.userQuestion?.abortReason === 'superseded'), { timeout: 10000 }).toBe(true);
  await expect.poll(async () => {
    const messages = await history();
    const user = messages.findIndex((m: any) => m.role === 'user' && m.content === text && !m.queued);
    return user >= 0 && messages.slice(user + 1).some((m: any) => m.role === 'assistant' && m.content?.includes('【mock】收到'));
  }, { timeout: 30000 }).toBe(true);
  const card = (await history()).find((m: any) => m.userQuestion?.abortReason === 'superseded').userQuestion;
  expect(card.status).toBe('aborted');
  expect(card.answers).toBeUndefined();

  await win.evaluate(() => (window as any).api.chat.send('tool:askQuestion'));
  const pending = async () => (await history()).find((m: any) => m.userQuestion?.status === 'pending')?.userQuestion;
  await expect.poll(async () => (await pending())?.deadlineAt).toBeGreaterThan(0);
  const timed = await pending();
  await app.evaluate((_electron, deadlineAt) => {
    const now = Date.now;
    Date.now = () => Math.max(now(), deadlineAt);
    setTimeout(() => { Date.now = now; }, 2500).unref();
  }, timed.deadlineAt);
  expect(await win.evaluate(id => (window as any).api.chat.respondUserQuestion({
    questionId: id, action: 'answer', answers: [{ id: 'which', selected: ['方案A'] }]
  }), timed.questionId)).toEqual({ ok: false });
  await expect(panel.locator('.chat-list').getByText('未回答 · 已超时', { exact: true })).toBeVisible();
  await expect(panel.getByText('【mock】收到等待超时', { exact: true })).toBeVisible();
});
