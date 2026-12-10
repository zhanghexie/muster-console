import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReadableStream } from 'node:stream/web';
import { llmChat, llmChatStream } from '../../../src/main/extensions/extensionLlm';
import type { AppContext } from '../../../src/main/context';
import type { LlmProviderConfig } from '../../../src/shared/types';

const messages = [{ role: 'user', content: 'Summarize this work log' }];
const tokenPlanUrl = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
const tokenPlanModel = 'deepseek-v4.1-flash-1017';
const tokenPlan = { baseUrl: tokenPlanUrl, id: 'qwen-token-plan-cn' };
const tokenPlanProvider: LlmProviderConfig = { ...tokenPlan, name: 'Token Plan', apiKey: 'fixture', models: [{ id: tokenPlanModel }] };

function context(provider?: LlmProviderConfig) {
  const record = vi.fn();
  const openai = { baseUrl: provider?.baseUrl ?? 'http://fixture/v1', apiKey: 'fixture', model: provider?.models[0]?.id ?? 'fixture' };
  const llm = provider && { providers: [provider], activeProviderId: provider.id, activeModelId: openai.model };
  const ctx = { config: { get: () => ({ openai, llm }) }, usage: { recordExtLlmCall: record } } as unknown as AppContext;
  return { ctx, record };
}

function completion(result: object) {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(result));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('extension LLM completions', () => {
  it('uses the current output limit field and omits the sampling default for a known OpenAI reasoning model', async () => {
    const provider: LlmProviderConfig = {
      id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture',
      models: [{ id: 'reasoning-fixture', reasoning: true }]
    };
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if ('max_tokens' in body || 'temperature' in body) return Response.json({
        error: { code: 'unsupported_parameter', param: 'max_tokens' }
      }, { status: 400 });
      return Response.json({ choices: [{ message: { content: 'ok' } }] });
    });
    vi.stubGlobal('fetch', fetch);

    await expect(llmChat(context(provider).ctx, 'text', messages, { maxTokens: 72 })).resolves.toEqual({ text: 'ok' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: 'reasoning-fixture', messages, stream: false, max_completion_tokens: 72
    });

    const explicit = completion({ choices: [{ message: { content: 'ok' } }] });
    await llmChat(context(provider).ctx, 'text', messages, { maxTokens: 72, temperature: 0.6 });
    expect(JSON.parse(String(explicit.mock.calls[0][1]?.body))).toMatchObject({ temperature: 0.6 });
  });

  it('leaves the daily report output budget to the endpoint even when the caller sends no options', async () => {
    const { ctx, record } = context(tokenPlanProvider);
    const fetch = completion({ choices: [{ finish_reason: 'stop', message: { content: '# Work log' } }] });

    await expect(llmChat(ctx, 'daily-report', messages)).resolves.toEqual({ text: '# Work log' });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: tokenPlanModel, messages, stream: false, temperature: 0.3, enable_thinking: true, reasoning_effort: 'low'
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: true, maxTokens: null, text: '# Work log' }));
  });

  it('omits the automatic light effort when the endpoint has no matching catalog entry', async () => {
    const fetch = completion({ choices: [{ message: { content: 'report' } }] });

    await llmChat(context().ctx, 'daily-report', messages);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: 'fixture', messages, stream: false, temperature: 0.3
    });
  });

  it('reports an exhausted reasoning budget and records the same error', async () => {
    const { ctx, record } = context();
    const fetch = completion({
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'private reasoning' } }],
      usage: { completion_tokens: 1024, completion_tokens_details: { reasoning_tokens: 1024 } }
    });
    const error = 'LLM 思考耗尽输出预算（1024 Token），请提高 maxTokens 或降低思考强度';

    await expect(llmChat(ctx, 'other-extension', messages)).rejects.toThrow(error);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: false, maxTokens: 1024, error, text: undefined }));
  });

  it('uses reported reasoning tokens even when the provider withholds reasoning text', async () => {
    completion({
      choices: [{ finish_reason: 'length', message: { content: null } }],
      usage: { completion_tokens_details: { reasoning_tokens: 256 } }
    });
    await expect(llmChat(context().ctx, 'usage-only', messages, { maxTokens: 256 })).rejects.toThrow('思考耗尽输出预算（256 Token）');
  });

  it.each([
    ['length', 'LLM 达到输出上限（1024 Token）且未生成正文，请提高 maxTokens'],
    ['stop', 'LLM 返回空内容']
  ])('keeps an empty %s result distinct from an exhausted reasoning budget', async (finishReason, error) => {
    completion({ choices: [{ finish_reason: finishReason, message: { content: null } }] });
    await expect(llmChat(context().ctx, 'empty', messages)).rejects.toThrow(error);
  });

  it('returns and records only the final text of a successful completion', async () => {
    const { ctx, record } = context();
    completion({ choices: [{ finish_reason: 'stop', message: { content: '# Work log', reasoning_content: 'private reasoning' } }] });
    await expect(llmChat(ctx, 'normal', messages)).resolves.toEqual({ text: '# Work log' });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: true, text: '# Work log' }));
  });

  it.each([
    { ...tokenPlan, model: tokenPlanModel, thinking: 'light', params: { enable_thinking: true, reasoning_effort: 'low' } },
    { ...tokenPlan, model: tokenPlanModel, thinking: 'off', params: {} },
    { ...tokenPlan, model: tokenPlanModel, thinking: 'medium', params: {} },
    { ...tokenPlan, model: tokenPlanModel, thinking: undefined, params: {} },
    { ...tokenPlan, model: 'qwen4-max', thinking: 'off', params: { enable_thinking: false } },
    { id: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', thinking: 'off', params: { thinking: { type: 'disabled' } } },
    { id: 'qwen-token-plan-cn', baseUrl: 'https://proxy.example/v1', model: tokenPlanModel, thinking: 'light', params: {} }
  ])('uses the capability of $baseUrl / $model for thinking=$thinking', async ({ id, baseUrl, model, thinking, params }) => {
    const provider: LlmProviderConfig = { id, name: id, baseUrl, apiKey: 'fixture', models: [{ id: model }] };
    const fetch = completion({ choices: [{ message: { content: 'report' } }] });
    await expect(llmChat(context(provider).ctx, 'thinking', messages, { thinking })).resolves.toEqual({ text: 'report' });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model, messages, stream: false, max_tokens: 1024, temperature: 0.3, ...params
    });
  });
});

describe('extension LLM streaming', () => {
  it('keeps the limit and streams once after a gateway rejects the legacy field', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      if ('max_tokens' in body) return Response.json({
        error: { code: 'unsupported_parameter', param: 'max_tokens' }
      }, { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    });
    vi.stubGlobal('fetch', fetch);
    const onDelta = vi.fn();

    await expect(llmChatStream(context().ctx, 'relay', messages, { maxTokens: 72 }, onDelta)).resolves.toEqual({ text: 'ok' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([
      { model: 'fixture', messages, stream: true, temperature: 0.3, max_tokens: 72 },
      { model: 'fixture', messages, stream: true, temperature: 0.3, max_completion_tokens: 72 }
    ]);
    expect(onDelta).toHaveBeenCalledExactlyOnceWith('ok');
  });

  it('parses OpenAI SSE deltas and records one completed call', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
      'data: [DONE]\n\n'
    ];
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ stream: true, reasoning_effort: 'low' });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        }
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetch);
    const deltas: string[] = [];
    const result = await llmChatStream(context().ctx, 'stream', [{ role: 'user', content: 'hello' }], { thinking: 'light' }, delta => deltas.push(delta));
    expect(result).toEqual({ text: 'hello world' });
    expect(deltas).toEqual(['hello', ' world']);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses the same provider thinking parameters and reports a stream with only reasoning', async () => {
    const { ctx, record } = context(tokenPlanProvider);
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response([
      'data: {"choices":[{"delta":{"reasoning_content":"private reasoning"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      'data: {"choices":[],"usage":{"completion_tokens_details":{"reasoning_tokens":1024}}}',
      'data: [DONE]'
    ].join('\n\n')));
    vi.stubGlobal('fetch', fetch);
    const onDelta = vi.fn();

    await expect(llmChatStream(ctx, 'daily-report', messages, undefined, onDelta)).rejects.toThrow('LLM 思考耗尽端点输出预算，无法生成正文。请缩短输入或改用支持更大输出预算的模型');
    expect(onDelta).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: tokenPlanModel, messages, stream: true, temperature: 0.3, enable_thinking: true, reasoning_effort: 'low'
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: false, maxTokens: null, error: expect.stringContaining('思考耗尽端点输出预算') }));
  });

  it('aborts the upstream stream when the caller is cancelled', async () => {
    let upstream!: AbortSignal;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      upstream = init?.signal as AbortSignal;
      await new Promise((_resolve, reject) => upstream.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
      throw new DOMException('aborted', 'AbortError');
    }));
    const controller = new AbortController();
    const pending = llmChatStream(context().ctx, 'cancel', [{ role: 'user', content: 'hello' }], {}, () => {}, 'cancel', controller.signal);
    await vi.waitFor(() => expect(upstream).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstream.aborted).toBe(true);
  });
});

describe('extension LLM protocol routing', () => {
  const provider = (api: LlmProviderConfig['api']): LlmProviderConfig => ({
    id: 'azure', name: 'Azure OpenAI', baseUrl: 'http://fixture/v1', apiKey: 'fixture', api, models: [{ id: 'gpt-fixture' }]
  });

  it('posts the Responses API shape when the active provider uses openai-responses', async () => {
    const { ctx, record } = context(provider('openai-responses'));
    const fetch = completion({ output_text: 'responses 文本' });
    const result = await llmChat(ctx, 'responses', messages, { maxTokens: 64 });
    expect(result).toEqual({ text: 'responses 文本' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://fixture/v1/responses');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'gpt-fixture', input: messages, stream: false, max_output_tokens: 64 });
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty('messages');
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('max_completion_tokens');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: true, text: 'responses 文本' }));
  });

  it('rejects a provider protocol it cannot speak instead of posting a completions-shaped body', async () => {
    const { ctx, record } = context(provider('anthropic-messages'));
    const fetch = completion({ choices: [{ message: { content: '不该走到这里' } }] });
    await expect(llmChat(ctx, 'anthropic', messages)).rejects.toThrow('协议暂不支持扩展 LLM 调用');
    expect(fetch).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: expect.stringContaining('协议暂不支持扩展 LLM 调用') }));
  });

  it('serves a responses-protocol stream call from one non-streaming request', async () => {
    const { ctx, record } = context(provider('openai-responses'));
    const fetch = completion({ output: [{ content: [{ type: 'output_text', text: '流式文本' }] }] });
    const onDelta = vi.fn();
    const result = await llmChatStream(ctx, 'responses-stream', messages, {}, onDelta, 'responses-stream');
    expect(result).toEqual({ text: '流式文本' });
    expect(onDelta).toHaveBeenCalledExactlyOnceWith('流式文本');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('http://fixture/v1/responses');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ ok: true, text: '流式文本' }));
  });
});

describe('extension LLM provider session headers', () => {
  const SESSION = 'x-opencode-session';
  const provider = (baseUrl: string, api?: LlmProviderConfig['api']): LlmProviderConfig => ({
    id: 'opencode', name: 'OpenCode', baseUrl, apiKey: 'fixture', api, models: [{ id: 'fixture' }]
  });
  const sessionOf = (fetch: ReturnType<typeof vi.fn>): string | null =>
    new Headers(fetch.mock.calls[0][1]?.headers).get(SESSION);

  it('adds the session header for completions only on opencode.ai', async () => {
    const inside = completion({ choices: [{ message: { content: 'ok' } }] });
    await llmChat(context(provider('https://api.opencode.ai/v1')).ctx, 'text', messages);
    expect(sessionOf(inside)).toBeTruthy();

    const outside = completion({ choices: [{ message: { content: 'ok' } }] });
    await llmChat(context(provider('https://llm.example.com/v1')).ctx, 'text', messages);
    expect(sessionOf(outside)).toBeNull();
  });

  it('adds the session header for the responses protocol only on opencode.ai', async () => {
    const inside = completion({ output_text: 'ok' });
    await llmChat(context(provider('https://api.opencode.ai/v1', 'openai-responses')).ctx, 'text', messages);
    expect(inside.mock.calls[0][0]).toBe('https://api.opencode.ai/v1/responses');
    expect(sessionOf(inside)).toBeTruthy();

    const outside = completion({ output_text: 'ok' });
    await llmChat(context(provider('https://llm.example.com/v1', 'openai-responses')).ctx, 'text', messages);
    expect(sessionOf(outside)).toBeNull();
  });

  it('adds the session header for the streaming completions request', async () => {
    const inside = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'));
    vi.stubGlobal('fetch', inside);
    await llmChatStream(context(provider('https://api.opencode.ai/v1')).ctx, 'stream', messages, {}, () => {});
    expect(sessionOf(inside)).toBeTruthy();

    const outside = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'));
    vi.stubGlobal('fetch', outside);
    await llmChatStream(context(provider('https://llm.example.com/v1')).ctx, 'stream', messages, {}, () => {});
    expect(sessionOf(outside)).toBeNull();
  });
});

describe('extension LLM responses reasoning', () => {
  const responses = () => {
    const provider: LlmProviderConfig = {
      id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture',
      api: 'openai-responses', models: [{ id: 'reasoning-fixture', reasoning: true }]
    };
    const fetch = completion({ output_text: 'ok' });
    return { ctx: context(provider).ctx, fetch };
  };
  const bodyOf = (fetch: ReturnType<typeof vi.fn>) => JSON.parse(String(fetch.mock.calls[0][1]?.body));

  it('forwards the thinking level as reasoning.effort', async () => {
    const high = responses();
    await llmChat(high.ctx, 'text', messages, { thinking: 'high' });
    expect(bodyOf(high.fetch).reasoning).toEqual({ effort: 'high' });

    const light = responses();
    await llmChat(light.ctx, 'text', messages, { thinking: 'light' });
    expect(bodyOf(light.fetch).reasoning).toEqual({ effort: 'low' });
  });

  it('omits reasoning when thinking is off or unset', async () => {
    for (const opts of [{}, { thinking: 'off' }]) {
      const { ctx, fetch } = responses();
      await llmChat(ctx, 'text', messages, opts);
      expect('reasoning' in bodyOf(fetch)).toBe(false);
    }
  });
});
