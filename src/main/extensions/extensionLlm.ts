import type { AppContext } from '../context';
import type { AppConfig } from '../../shared/types';
import { validateLlmChatRequest, type LlmChatValidation } from '../../shared/extensions';
import { errorMessage } from '../../shared/errors';
import { t } from '../../shared/i18n';
import { usableLlmModelId } from '../../shared/llmModelSelection';
import { bundledCoreReasoningCatalog, coreReasoningMatchesEndpoint, findCoreReasoning, findPublishedReasoning } from '../agent/coreReasoningCatalog';
import { chatCompletionOutputLimit, fetchChatCompletion, isOfficialOpenAiEndpoint, redactLlmKey } from '../agent/openaiChatCompletions';
import { getPiCatalogModel } from '../agent/piConfigSync';
import { applyCoreReasoning } from '../agent/piReasoning';
import { providerSessionHeaders } from '../agent/providerSessionHeaders';

const LLM_PER_EXT_CONCURRENCY = 2;
const llmInFlight = new Map<string, number>();

type CompletionRequest = Omit<Extract<LlmChatValidation, { ok: true }>, 'maxTokens'> & {
  maxTokens?: number;
  defaultThinking?: 'light';
  explicitTemperature: boolean;
};

interface CompletionMessage {
  content?: unknown;
  reasoning_content?: unknown;
}

interface CompletionResponse {
  choices?: Array<{ finish_reason?: string | null; message?: CompletionMessage; delta?: CompletionMessage }>;
  usage?: { reasoning_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

function hasCompletionReasoning(usage: CompletionResponse['usage'], reasoning: unknown): boolean {
  return (usage?.completion_tokens_details?.reasoning_tokens ?? 0) > 0 || (usage?.reasoning_tokens ?? 0) > 0 ||
    (typeof reasoning === 'string' && Boolean(reasoning.trim()));
}

function emptyCompletionError(hitOutputLimit: boolean, hasReasoning: boolean, tokens?: number): Error {
  if (!hitOutputLimit) return new Error(t('LLM 返回空内容'));
  if (tokens === undefined) {
    return new Error(hasReasoning
      ? t('LLM 思考耗尽端点输出预算，无法生成正文。请缩短输入或改用支持更大输出预算的模型')
      : t('LLM 达到端点输出上限且未生成正文。请缩短输入或改用支持更大输出预算的模型'));
  }
  return new Error(hasReasoning
    ? t('LLM 思考耗尽输出预算（{{tokens}} Token），请提高 maxTokens 或降低思考强度', { tokens })
    : t('LLM 达到输出上限（{{tokens}} Token）且未生成正文，请提高 maxTokens', { tokens }));
}

function responseRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** Responses API returns either a convenience text field or typed content parts. */
function parseResponsesText(value: unknown): string {
  const data = responseRecord(value);
  if (typeof data.output_text === 'string') return data.output_text;
  const output = Array.isArray(data.output) ? data.output : [];
  return output.map(item => {
    const content = responseRecord(item).content;
    if (!Array.isArray(content)) return '';
    return content.filter(part => responseRecord(part).type === 'output_text')
      .map(part => responseRecord(part).text)
      .filter((part): part is string => typeof part === 'string').join('');
  }).join('');
}

/** The active provider's wire protocol; extension calls only speak the OpenAI shapes below. */
function extensionChatProvider(config: Pick<AppConfig, 'openai' | 'llm'>): { name?: string; api: string } {
  const { openai, llm } = config;
  const providers = llm?.providers ?? [];
  const provider = providers.find(item => item.id === llm?.activeProviderId && item.baseUrl === openai.baseUrl)
    ?? providers.find(item => item.baseUrl === openai.baseUrl);
  return { name: provider?.name, api: provider?.api ?? 'openai-completions' };
}

function unsupportedProtocol(name: string | undefined, api: string): Error {
  return new Error(t('「{{name}}」的 {{api}} 协议暂不支持扩展 LLM 调用，请换 OpenAI 兼容模型', { name, api }));
}

function completionRequest(extId: string, rawMessages: unknown, rawOpts: unknown): CompletionRequest {
  const request = validateLlmChatRequest(rawMessages, rawOpts);
  if (!request.ok) throw new Error(request.error);
  const explicitTemperature = typeof (rawOpts as { temperature?: unknown } | null)?.temperature === 'number';
  const input = { ...request, explicitTemperature };
  return extId === 'daily-report' ? { ...input, maxTokens: undefined, defaultThinking: 'light' } : input;
}

/**
 * Responses 协议的思考档位用 `reasoning.effort`（与 caps/hosts/llm 探针、piReasoning 同形）；
 * `light` 与 completions 一致地映射为 `low`；`off`/未传不下发，由端点用自身默认。
 */
function responsesReasoningEffort(thinking: CompletionRequest['thinking']): string | undefined {
  return thinking === 'light' ? 'low' : thinking === 'medium' || thinking === 'high' ? thinking : undefined;
}

function completionBody(ctx: AppContext, config: Pick<AppConfig, 'openai' | 'llm'>,
  request: CompletionRequest, stream: boolean): string {
  const { openai, llm } = config;
  const provider = llm?.providers.find(item => item.id === llm.activeProviderId && item.baseUrl === openai.baseUrl);
  const selectedModel = provider?.models.find(model => model.id === openai.model);
  const openAiReasoning = isOfficialOpenAiEndpoint(openai.baseUrl) &&
    (selectedModel?.reasoning === true || getPiCatalogModel('openai', openai.model)?.reasoning === true);
  const body = { model: openai.model, messages: request.messages,
    ...(request.maxTokens === undefined ? {} : chatCompletionOutputLimit(openai.baseUrl, request.maxTokens)),
    ...(openAiReasoning && !request.explicitTemperature ? {} : { temperature: request.temperature }), stream };
  const thinking = request.thinking ?? request.defaultThinking;
  if (!thinking) return JSON.stringify(body);

  const protocol = 'openai-completions';
  if (provider?.api && provider.api !== protocol) return JSON.stringify(body);
  const selected = thinking === 'light' ? 'low' : thinking;
  const target = { id: provider?.id ?? '', baseUrl: openai.baseUrl };
  const catalog = ctx.coreReasoningCatalog?.snapshot ?? bundledCoreReasoningCatalog;
  const binding = findCoreReasoning(catalog, target, protocol, body.model) ??
    catalog.local?.find(item => item.providerId === target.id && coreReasoningMatchesEndpoint(item, target.baseUrl, protocol, body.model)) ??
    findPublishedReasoning(catalog.extra, target, protocol, body.model);
  if (binding) return JSON.stringify(applyCoreReasoning(body, binding, selected));

  if (!request.thinking || (provider && !selectedModel?.reasoning)) {
    return JSON.stringify(body);
  }
  const profile = provider?.thinking;
  if (selected === 'off') {
    return JSON.stringify(profile?.thinkingFormat === 'deepseek' && profile.disableAtOff
      ? { ...body, thinking: { type: 'disabled' } } : body);
  }
  const effort = profile?.levels ? profile.levels[selected]?.trim() : selected;
  if (!effort) return JSON.stringify(body);
  return JSON.stringify({
    ...body,
    ...(profile?.thinkingFormat === 'qwen' ? { enable_thinking: true } : {}),
    ...(profile?.thinkingFormat === 'deepseek' ? { thinking: { type: 'enabled' } } : {}),
    ...(profile?.reasoningEffortField !== false ? { reasoning_effort: effort } : {})
  });
}

export async function llmChat(
  ctx: AppContext,
  extId: string,
  rawMessages: unknown,
  rawOpts?: unknown,
  concurrencyKey: string = extId,
  signal?: AbortSignal
): Promise<{ text: string }> {
  const v = completionRequest(extId, rawMessages, rawOpts);
  if (signal?.aborted) { const error = new Error(t('已取消')); error.name = 'AbortError'; throw error; }
  const startedAt = Date.now();
  const config = ctx.config.get();
  const { openai } = config;
  const remember = (ok: boolean, extra: { text?: string; error?: string }): void => {
    try {
      ctx.usage?.recordExtLlmCall({
        extId,
        model: openai.model,
        messages: v.messages,
        maxTokens: v.maxTokens ?? null,
        temperature: v.temperature,
        ok,
        text: extra.text,
        error: extra.error,
        durationMs: Date.now() - startedAt,
        startedAt
      });
    } catch {
      /* 统计失败不影响调用结果 */
    }
  };
  if (!openai.apiKey?.trim() || !openai.baseUrl?.trim()) {
    const error = t('宿主未配置 LLM（设置中填写 OpenAI 兼容 baseUrl/apiKey）');
    remember(false, { error });
    throw new Error(error);
  }
  if (!usableLlmModelId(openai.model)) {
    const error = t('请先在模型设置中配置可用的文本模型');
    remember(false, { error });
    throw new Error(error);
  }
  const { name, api } = extensionChatProvider(config);
  if (api !== 'openai-completions' && api !== 'openai-responses') {
    const error = unsupportedProtocol(name ?? openai.model, api);
    remember(false, { error: error.message });
    throw error;
  }
  const running = llmInFlight.get(concurrencyKey) ?? 0;
  if (running >= LLM_PER_EXT_CONCURRENCY) {
    const error = t('LLM 请求过于频繁（每面板最多 2 个在途）');
    remember(false, { error });
    throw new Error(error);
  }
  llmInFlight.set(concurrencyKey, running + 1);
  const controller = new AbortController();
  let interrupted: 'cancelled' | 'timeout' | undefined;
  const cancel = (): void => { interrupted ??= 'cancelled'; controller.abort(); };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => { interrupted ??= 'timeout'; controller.abort(); }, v.timeoutMs);
  try {
    const base = openai.baseUrl.replace(/\/+$/, '');
    let text: string;
    if (api === 'openai-responses') {
      const effort = responsesReasoningEffort(v.thinking);
      const res = await fetch(`${base}/responses`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openai.apiKey}`,
          'api-key': openai.apiKey,
          // opencode.ai 系缺 `x-opencode-session` 会被 400 MissingSessionID，其它域不加
          ...providerSessionHeaders(openai.baseUrl)
        },
        body: JSON.stringify({ model: openai.model, input: v.messages, stream: false,
          ...(v.maxTokens === undefined ? {} : { max_output_tokens: v.maxTokens }),
          ...(effort ? { reasoning: { effort } } : {}) })
      });
      if (!res.ok) {
        const body = redactLlmKey(await res.text().catch(() => ''), openai.apiKey.trim());
        throw new Error(`LLM ${res.status}: ${body.slice(0, 200) || res.statusText}`);
      }
      const data: unknown = await res.json();
      controller.signal.throwIfAborted();
      text = parseResponsesText(data);
      if (!text.trim()) {
        throw emptyCompletionError(responseRecord(data).status === 'incomplete', false, v.maxTokens);
      }
    } else {
      const { response: res, errorBody } = await fetchChatCompletion(`${base}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openai.apiKey}`,
          ...providerSessionHeaders(openai.baseUrl)
        },
        body: completionBody(ctx, config, v, false)
      });
      if (!res.ok) {
        const body = redactLlmKey(errorBody ?? await res.text().catch(() => ''), openai.apiKey.trim());
        throw new Error(`LLM ${res.status}: ${body.slice(0, 200) || res.statusText}`);
      }
      const data = (await res.json()) as CompletionResponse | null;
      controller.signal.throwIfAborted();
      const choice = data?.choices?.[0];
      const value: unknown = choice?.message?.content;
      if (typeof value !== 'string' || !value.trim()) {
        throw emptyCompletionError(choice?.finish_reason === 'length',
          hasCompletionReasoning(data?.usage, choice?.message?.reasoning_content), v.maxTokens);
      }
      text = value;
    }
    remember(true, { text });
    return { text };
  } catch (e) {
    const error = interrupted === 'cancelled' ? t('已取消')
      : interrupted === 'timeout' ? t('LLM 请求超时（>{{sec}}s）', { sec: v.timeoutMs / 1000 })
      : errorMessage(e);
    remember(false, { error });
    const failure = new Error(error, { cause: e });
    if (interrupted) failure.name = interrupted === 'cancelled' ? 'AbortError' : 'TimeoutError';
    throw failure;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    const left = (llmInFlight.get(concurrencyKey) ?? 1) - 1;
    if (left > 0) llmInFlight.set(concurrencyKey, left);
    else llmInFlight.delete(concurrencyKey);
  }
}

export type ExtensionLlmDelta = (delta: string) => void;

/** OpenAI-compatible streaming call used by the extension surface. */
export async function llmChatStream(
  ctx: AppContext,
  extId: string,
  rawMessages: unknown,
  rawOpts: unknown,
  onDelta: ExtensionLlmDelta,
  concurrencyKey: string = extId,
  signal?: AbortSignal
): Promise<{ text: string }> {
  const v = completionRequest(extId, rawMessages, rawOpts);
  if (signal?.aborted) { const error = new Error(t('已取消')); error.name = 'AbortError'; throw error; }
  const startedAt = Date.now();
  const config = ctx.config.get();
  const { openai } = config;
  const remember = (ok: boolean, extra: { text?: string; error?: string }): void => {
    try {
      ctx.usage?.recordExtLlmCall({ extId, model: openai.model, messages: v.messages, maxTokens: v.maxTokens ?? null, temperature: v.temperature,
        ok, text: extra.text, error: extra.error, durationMs: Date.now() - startedAt, startedAt });
    } catch { /* usage failure must not change the call result */ }
  };
  if (!openai.apiKey?.trim() || !openai.baseUrl?.trim()) {
    const error = t('宿主未配置 LLM（设置中填写 OpenAI 兼容 baseUrl/apiKey）'); remember(false, { error }); throw new Error(error);
  }
  if (!usableLlmModelId(openai.model)) {
    const error = t('请先在模型设置中配置可用的文本模型');
    remember(false, { error });
    throw new Error(error);
  }
  const { name, api } = extensionChatProvider(config);
  if (api !== 'openai-completions' && api !== 'openai-responses') {
    const error = unsupportedProtocol(name ?? openai.model, api);
    remember(false, { error: error.message });
    throw error;
  }
  if (api === 'openai-responses') {
    const { text } = await llmChat(ctx, extId, rawMessages, rawOpts, concurrencyKey, signal);
    onDelta(text);
    return { text };
  }
  const running = llmInFlight.get(concurrencyKey) ?? 0;
  if (running >= LLM_PER_EXT_CONCURRENCY) {
    const error = t('LLM 请求过于频繁（每面板最多 2 个在途）'); remember(false, { error }); throw new Error(error);
  }
  llmInFlight.set(concurrencyKey, running + 1);
  const controller = new AbortController();
  let interrupted: 'cancelled' | 'timeout' | undefined;
  const cancel = (): void => { interrupted ??= 'cancelled'; controller.abort(); };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => { interrupted ??= 'timeout'; controller.abort(); }, v.timeoutMs);
  try {
    const { response: res, errorBody } = await fetchChatCompletion(openai.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openai.apiKey}`,
        ...providerSessionHeaders(openai.baseUrl)
      },
      body: completionBody(ctx, config, v, true)
    });
    if (!res.ok) {
      const body = redactLlmKey(errorBody ?? await res.text().catch(() => ''), openai.apiKey.trim());
      throw new Error(`LLM ${res.status}: ${body.slice(0, 200) || res.statusText}`);
    }
    if (!res.body) throw new Error(t('LLM 未返回流式响应体'));
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let done = false;
    let hitOutputLimit = false;
    let hasReasoning = false;
    const consume = (line: string): void => {
      const value = line.trim();
      if (!value || !value.startsWith('data:')) return;
      const payload = value.slice(5).trim();
      if (payload === '[DONE]') { done = true; return; }
      let data: CompletionResponse | null;
      try { data = JSON.parse(payload) as CompletionResponse | null; }
      catch { return; }
      const choice = data?.choices?.[0];
      hitOutputLimit ||= choice?.finish_reason === 'length';
      hasReasoning ||= hasCompletionReasoning(data?.usage, choice?.delta?.reasoning_content);
      const delta = choice?.delta?.content;
      if (typeof delta === 'string' && delta) { text += delta; onDelta(delta); }
    };
    while (!done) {
      controller.signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let index = buffer.indexOf('\n');
      while (index >= 0) { consume(buffer.slice(0, index).replace(/\r$/, '')); buffer = buffer.slice(index + 1); index = buffer.indexOf('\n'); }
    }
    buffer += decoder.decode();
    if (buffer) consume(buffer);
    controller.signal.throwIfAborted();
    if (!text.trim()) throw emptyCompletionError(hitOutputLimit, hasReasoning, v.maxTokens);
    remember(true, { text });
    return { text };
  } catch (e) {
    const error = interrupted === 'cancelled' ? t('已取消')
      : interrupted === 'timeout' ? t('LLM 请求超时（>{{sec}}s）', { sec: v.timeoutMs / 1000 })
      : errorMessage(e);
    remember(false, { error });
    const failure = new Error(error, { cause: e });
    if (interrupted) failure.name = interrupted === 'cancelled' ? 'AbortError' : 'TimeoutError';
    throw failure;
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', cancel);
    const left = (llmInFlight.get(concurrencyKey) ?? 1) - 1;
    if (left > 0) llmInFlight.set(concurrencyKey, left); else llmInFlight.delete(concurrencyKey);
  }
}
