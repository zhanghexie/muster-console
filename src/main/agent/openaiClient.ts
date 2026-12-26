import { isRequestFields, mergeRequestFields, type RequestFields } from '../../shared/modelRequestFields';
import { googleApiBaseUrl } from '../../shared/googleThinking';
import { t } from '../../shared/i18n';
import { usableLlmModelId } from '../../shared/llmModelSelection';
import { normalizeAnthropicBaseUrl, normalizePiBaseUrl } from '../../shared/piCatalog';
import { isOfficialDeepSeekEndpoint } from '../../shared/providerModelCatalog';
import type { LlmApiProtocol, LlmTestResult } from '../../shared/types';
import { chatCompletionOutputLimit, fetchChatCompletion, isOfficialOpenAiEndpoint, readOpenAiError, redactLlmKey } from './openaiChatCompletions';
import { providerSessionHeaders } from './providerSessionHeaders';

/** 设置页「测试连接」的等待上限：够慢网握手，又不至于让按钮转到用户放弃 */
const LLM_PROBE_TIMEOUT_MS = 12_000;

export const selectProbeModelHint = (): string => t('请先在模型列表中选择或添加一个可用模型，再测试连通性。');
const retryLimitHint = (): string => t('自动切换输出参数后仍未连通。请核对供应商地址及模型支持的 API 格式后重试。');

export function googleGenerateUrl(baseUrl: string, model: string): string {
  const id = model.replace(/^models\//, '').split('/').map(encodeURIComponent).join('/');
  return `${googleApiBaseUrl(baseUrl)}/models/${id}:generateContent`;
}

/** Test a configured model or use model discovery to check a model-free draft. */
export async function testLlmConnection(args: {
  baseUrl: string;
  apiKey: string;
  model?: string;
  api?: LlmApiProtocol;
  requestFields?: RequestFields;
}): Promise<LlmTestResult> {
  const startedAt = Date.now();
  if (!args.baseUrl.trim()) return { ok: false, error: t('请先填写服务商地址') };
  const model = usableLlmModelId(args.model);
  if (args.requestFields !== undefined && !isRequestFields(args.requestFields)) return { ok: false, error: 'Invalid requestFields' };
  const google = args.api === 'google-generative-ai';
  const isChatApi = args.api === undefined || args.api === 'openai-completions';
  const isResponsesApi = args.api === 'openai-responses';
  const isAnthropicApi = args.api === 'anthropic-messages';
  const listModels = !model;
  if (listModels && !google && !isChatApi && !isResponsesApi) {
    return { ok: false, error: selectProbeModelHint() };
  }
  // F-01：非 anthropic 协议复用运行时同款 /v1 归一化——网关 baseUrl 不带 /vN 时
  // 探针与 pi 实际请求打同一路径，不再「探针 404、保存后却能聊」的两张皮。
  // Anthropic 目录可能已含 /v1。保留网关前缀，再拼一次协议路径。
  const base = google ? googleApiBaseUrl(args.baseUrl) : isAnthropicApi
    ? normalizeAnthropicBaseUrl(args.baseUrl)
    : normalizePiBaseUrl(args.baseUrl);
  const modelListBase = listModels && isOfficialDeepSeekEndpoint(base) ? base.replace(/\/v\d+$/i, '') : base;
  const url = listModels ? modelListBase + '/models'
    : google ? googleGenerateUrl(base, model)
    : isAnthropicApi ? base + '/v1/messages'
      : isResponsesApi ? base + '/responses'
        : base + '/chat/completions';
  const apiKey = args.apiKey.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_PROBE_TIMEOUT_MS);
  let firstLimitError: string | undefined;
  const diagnostic = (error: string): string => firstLimitError ? `${firstLimitError}\n${error}` : error;
  try {
    const authHeaders: Record<string, string> = google ? { 'x-goog-api-key': apiKey } : isAnthropicApi
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${apiKey}`, 'api-key': apiKey };
    // opencode.ai 系缺 `x-opencode-session` 会被服务端 400，其它供应商不加
    const sessionHeaders = providerSessionHeaders(base);
    const init = { redirect: 'manual' as const, signal: controller.signal };
    let res: Response;
    let errorBody: string | undefined;
    if (model) {
      // Use a small limit on verified endpoints. Other compatible gateways choose their own default.
      const tokenLimit = !isChatApi ? { max_tokens: 1 }
        : isOfficialOpenAiEndpoint(base) || isOfficialDeepSeekEndpoint(base) ? chatCompletionOutputLimit(base, 1) : {};
      const payload = google
        ? { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 16 } }
        : isResponsesApi
        ? { model, input: 'hi', max_output_tokens: 16 }
        : { model, messages: [{ role: 'user', content: 'hi' }], ...tokenLimit };
      const post = { ...init, method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders, ...sessionHeaders },
        body: JSON.stringify(mergeRequestFields(payload, args.requestFields)) };
      if (isChatApi) {
        ({ response: res, errorBody } = await fetchChatCompletion(url, post, {
          limit: 1,
          onRetry: body => { firstLimitError = `HTTP 400: ${redactLlmKey(body, apiKey).slice(0, 300)}`; }
        }));
      } else {
        res = await fetch(url, post);
      }
    } else {
      res = await fetch(url, { ...init, method: 'GET', headers: { Accept: 'application/json', ...authHeaders, ...sessionHeaders } });
    }
    const durationMs = Date.now() - startedAt;
    if (!res.ok) {
      const body = errorBody ?? await res.text().catch(() => '');
      const hint = res.status === 404 && readOpenAiError(body)?.code === 'model_not_found'
        ? t('供应商不接受该模型。请在模型列表选择或添加可用模型后重试。')
        : listModels && [404, 405, 501].includes(res.status) ? selectProbeModelHint()
          : firstLimitError ? retryLimitHint() : undefined;
      const error = redactLlmKey(body || res.statusText, apiKey).slice(0, 300);
      return { ok: false, durationMs, error: diagnostic(`HTTP ${res.status}: ${error}`), hint };
    }
    if (listModels) {
      const listing = await res.json().catch(() => null) as { data?: Array<{ id?: unknown } | null>; models?: Array<{ name?: unknown } | null> } | null;
      controller.signal.throwIfAborted();
      const available = google ? Array.isArray(listing?.models) && listing.models.some(row => usableLlmModelId(row?.name))
        : Array.isArray(listing?.data) && listing.data.some(row => usableLlmModelId(row?.id));
      if (!available) {
        return { ok: false, durationMs, error: t('供应商未返回可用模型列表。'), hint: selectProbeModelHint() };
      }
      return { ok: true, durationMs, modelList: true };
    }
    return { ok: true, durationMs };
  } catch (e) {
    const durationMs = Date.now() - startedAt;
    const error = (e as Error).name === 'AbortError' ? t('连接超时（12秒未响应）') : redactLlmKey((e as Error).message, apiKey);
    return { ok: false, durationMs, error: diagnostic(error), hint: firstLimitError ? retryLimitHint() : undefined };
  } finally {
    clearTimeout(timer);
  }
}
