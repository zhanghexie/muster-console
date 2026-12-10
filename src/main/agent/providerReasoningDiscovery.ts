import { t } from '../../shared/i18n';
import { parseProviderReasoningEffort, type ProviderReasoningEffort } from '../../shared/providerModelCatalog';
import { providerReasoningBaseUrl, readCatalogBody, type ProviderReasoningTarget } from './coreReasoningCatalog';
import { isCatalogRecord } from './piReasoningCatalog';
import { fetchProviderModelCatalog, ProviderModelCatalogHttpError } from './providerModelCatalog';
import { providerSessionHeaders, withProviderSessionHeaders } from './providerSessionHeaders';

function effortFromRejection(raw: unknown): ProviderReasoningEffort | undefined {
  if (!isCatalogRecord(raw)) return;
  const error = isCatalogRecord(raw.error) ? raw.error : raw;
  if (typeof error.message !== 'string' || (error.param != null && error.param !== 'reasoning_effort')) return;
  const enumText = error.message.match(/^["']reasoning_effort["'] must be one of:\s*(.+)$/i)?.[1] ??
    (error.param === 'reasoning_effort' ? error.message.match(/\bsupported values are:\s*(.+)$/i)?.[1] : undefined);
  if (!enumText) return;
  const levels = enumText.trim().replace(/\.$/, '').split(/\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+/i)
    .map(value => value.match(/^(['"])([a-z][a-z0-9_-]{0,127})\1$/)?.[2]);
  return parseProviderReasoningEffort(levels);
}

/** Explicit desktop action. The catalog lookup is read-only. Only a missing enum permits one validation request. */
export async function discoverProviderReasoningEffort(target: ProviderReasoningTarget, signal: AbortSignal, request = fetch): Promise<{
  effort?: ProviderReasoningEffort; warning?: string;
}> {
  const base = providerReasoningBaseUrl(target.baseUrl);
  if (!base || target.api !== 'openai-completions') return { warning: t('当前模型无法检测思考档位，请重新选择。') };
  const apiKey = target.apiKey.trim();
  // 目录请求在 providerModelCatalog 内部自建 headers，只能包注入的 fetch 补 opencode 会话头
  const sessionRequest = withProviderSessionHeaders(request, base);
  try {
    const snapshot = await fetchProviderModelCatalog(target, signal, sessionRequest);
    const effort = snapshot.models.find(model => model.id === target.modelId)?.reasoningEffort;
    if (effort) return { effort };
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof ProviderModelCatalogHttpError) || ![404, 405, 501].includes(error.status)) {
      return { warning: error instanceof ProviderModelCatalogHttpError
        ? t('读取服务商模型列表失败（HTTP {{status}}）。', { status: error.status }) : t('无法读取服务商模型列表，请检查连接后重试。') };
    }
  }

  signal.throwIfAborted();
  try {
    const response = await request(`${base}/chat/completions`, {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...providerSessionHeaders(base) },
      body: JSON.stringify({ model: target.modelId, messages: [{ role: 'user', content: 'Hi' }],
        reasoning_effort: '__muster_effort_probe__', max_tokens: 1, stream: true })
    });
    if (response.status === 400) {
      const effort = effortFromRejection(await readCatalogBody(response, 16 * 1024).catch(() => undefined));
      signal.throwIfAborted();
      if (effort) return { effort };
    } else {
      void response.body?.cancel().catch(() => {});
      if (!response.ok) return { warning: t('服务商档位检测失败（HTTP {{status}}）。', { status: response.status }) };
    }
    return { warning: t('服务商未返回可确认的思考档位。') };
  } catch {
    signal.throwIfAborted();
    return { warning: t('档位检测未完成，请检查连接后重试。') };
  }
}
