import { t } from '../../shared/i18n';
import { usableLlmModelId } from '../../shared/llmModelSelection';
import { normalizeAnthropicBaseUrl, normalizePiBaseUrl } from '../../shared/piCatalog';
import { isOfficialDeepSeekEndpoint } from '../../shared/providerModelCatalog';
import type { LlmApiProtocol, LlmTestResult } from '../../shared/types';

/** 设置页「测试连接」的等待上限：够慢网握手，又不至于让按钮转到用户放弃 */
const LLM_PROBE_TIMEOUT_MS = 12_000;

export const selectProbeModelHint = (): string => t('请先在模型列表中选择或添加一个可用模型，再测试连通性。');

export function redactProbeKey(text: string, key: string): string {
  return key ? text.replaceAll(key, '••••') : text;
}

function isModelNotFound(status: number, body: string): boolean {
  if (status !== 404) return false;
  try { return JSON.parse(body)?.error?.code === 'model_not_found'; }
  catch { return false; }
}

/** Test a configured model or use model discovery to check a model-free draft. */
export async function testLlmConnection(args: {
  baseUrl: string;
  apiKey: string;
  model?: string;
  api?: LlmApiProtocol;
}): Promise<LlmTestResult> {
  const startedAt = Date.now();
  if (!args.baseUrl.trim()) return { ok: false, error: t('请先填写服务商地址') };
  const model = usableLlmModelId(args.model);
  const isResponsesApi = args.api === 'openai-responses';
  const isAnthropicApi = args.api === 'anthropic-messages';
  const listModels = !model;
  if (listModels && args.api !== undefined && args.api !== 'openai-completions' && !isResponsesApi) {
    return { ok: false, error: selectProbeModelHint() };
  }
  // F-01：非 anthropic 协议复用运行时同款 /v1 归一化——网关 baseUrl 不带 /vN 时
  // 探针与 pi 实际请求打同一路径，不再「探针 404、保存后却能聊」的两张皮。
  // Anthropic 目录可能已含 /v1。保留网关前缀，再拼一次协议路径。
  const base = isAnthropicApi
    ? normalizeAnthropicBaseUrl(args.baseUrl)
    : normalizePiBaseUrl(args.baseUrl);
  const modelListBase = listModels && isOfficialDeepSeekEndpoint(base) ? base.replace(/\/v\d+$/i, '') : base;
  const url = listModels ? modelListBase + '/models'
    : isAnthropicApi ? base + '/v1/messages'
      : isResponsesApi ? base + '/responses'
        : base + '/chat/completions';
  const apiKey = args.apiKey.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_PROBE_TIMEOUT_MS);
  try {
    const authHeaders: Record<string, string> = isAnthropicApi
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${apiKey}`, 'api-key': apiKey };
    const init: RequestInit = { redirect: 'manual', signal: controller.signal };
    if (model) {
      // Official OpenAI reasoning models require max_completion_tokens.
      const tokenLimit = base.toLowerCase() === 'https://api.openai.com/v1'
        ? { max_completion_tokens: 1 } : { max_tokens: 1 };
      const payload = isResponsesApi
        ? { model, input: 'hi', max_output_tokens: 16 }
        : { model, messages: [{ role: 'user', content: 'hi' }], ...tokenLimit };
      init.method = 'POST';
      init.headers = { 'Content-Type': 'application/json', ...authHeaders };
      init.body = JSON.stringify(payload);
    } else {
      init.method = 'GET';
      init.headers = { Accept: 'application/json', ...authHeaders };
    }
    const res = await fetch(url, init);
    const durationMs = Date.now() - startedAt;
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const hint = isModelNotFound(res.status, body)
        ? t('供应商不接受该模型。请在模型列表选择或添加可用模型后重试。')
        : listModels && [404, 405, 501].includes(res.status) ? selectProbeModelHint() : undefined;
      const error = redactProbeKey(body || res.statusText, apiKey).slice(0, 300);
      return { ok: false, durationMs, error: `HTTP ${res.status}: ${error}`, hint };
    }
    if (listModels) {
      const listing = await res.json().catch(() => null) as { data?: Array<{ id?: unknown } | null> } | null;
      controller.signal.throwIfAborted();
      if (!Array.isArray(listing?.data) || !listing.data.some(row => usableLlmModelId(row?.id))) {
        return { ok: false, durationMs, error: t('供应商未返回可用模型列表。'), hint: selectProbeModelHint() };
      }
      return { ok: true, durationMs, modelList: true };
    }
    return { ok: true, durationMs };
  } catch (e) {
    const durationMs = Date.now() - startedAt;
    return {
      ok: false,
      durationMs,
      error: (e as Error).name === 'AbortError' ? t('连接超时（12秒未响应）') : redactProbeKey((e as Error).message, apiKey)
    };
  } finally {
    clearTimeout(timer);
  }
}
