import { googleThinkingModelId } from './googleThinking';
import { isRequestFields, isThinkingFields, type RequestFields, type ThinkingFields } from './modelRequestFields';
import { z } from 'zod';
import { t } from './i18n';
import { usableLlmModelId } from './llmModelSelection';
import { GUI_THINKING_LEVELS, LLM_API_PROTOCOLS, LLM_THINKING_FORMATS, NEW_LLM_PROVIDER_API, type LlmConfig } from './types';
export const LLM_API_KEY_MASK = '***configured***';
export const LLM_CONFIG_JSON_MAX_LENGTH = 512 * 1024;

const id = z.string().trim().min(1);
const modality = z.enum(['text', 'image', 'video', 'asr', 'tts']);
const mediaPath = z.string().trim().max(256).refine(path =>
  path.startsWith('/') && !path.startsWith('//') && !path.includes('..') && !path.includes('\\') && !path.includes('\0'),
'Expected a path relative to the provider endpoint.');
const baseUrl = z.string().trim().refine(value => {
  if (!value) return true;
  const url = URL.parse(value);
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}, 'Expected an HTTP(S) URL or an empty string.');

const model = z.strictObject({
  id,
  name: z.string().optional(),
  contextWindow: z.number().positive().optional(),
  maxTokens: z.number().positive().optional(),
  reasoning: z.boolean().optional(),
  requestFields: z.custom<RequestFields>(isRequestFields).optional(),
  thinkingFields: z.custom<ThinkingFields>(isThinkingFields).optional(),
  googleThinkingModel: z.string().refine(value => !!googleThinkingModelId(value)).optional(),
  multimodal: z.boolean().optional(),
  multimodalExplicit: z.literal(true).optional(),
  modalities: z.array(modality).optional(),
  attachments: z.strictObject({
    nativeAudio: z.boolean().optional(),
    nativeVideo: z.boolean().optional(),
    nativeFiles: z.boolean().optional(),
    allowMixedMedia: z.boolean().optional(),
    videoTransport: z.enum(['url-only', 'data-url']).optional(),
    mimeTypes: z.array(z.string().regex(/^[a-z][a-z0-9.+-]*\/(?:[a-z0-9][a-z0-9.+-]*|\*)$/i)).max(50).optional()
  }).optional()
});

const provider = z.strictObject({
  id: id.refine(value => !Object.hasOwn(Object.prototype, value), 'Reserved provider ID.'),
  name: z.string(),
  baseUrl,
  apiKey: z.string().optional(),
  api: z.enum(LLM_API_PROTOCOLS).optional(),
  models: z.array(model),
  enabled: z.boolean().optional(),
  modalities: z.array(modality).optional(),
  media: z.strictObject({
    imagePath: mediaPath.optional(),
    ttsPath: mediaPath.optional(),
    asrPath: mediaPath.optional(),
    video: z.strictObject({
      submitPath: mediaPath, pollPath: mediaPath, resultPath: mediaPath.optional(), statusPath: mediaPath.optional()
    }).optional()
  }).optional(),
  compat: z.strictObject({ supportsDeveloperRole: z.boolean().optional() }).optional(),
  thinking: z.strictObject({
    levels: z.partialRecord(z.enum(GUI_THINKING_LEVELS), id).optional(),
    reasoningEffortField: z.boolean().optional(),
    thinkingFormat: z.enum(LLM_THINKING_FORMATS).optional(),
    disableAtOff: z.boolean().optional()
  }).optional()
});

const config = z.strictObject({
  providers: z.array(provider),
  activeProviderId: z.string().trim(),
  activeModelId: z.string().trim()
});

export function formatLlmConfigJson(value: LlmConfig): string {
  return JSON.stringify({
    providers: value.providers.map(p => ({ ...p, apiKey: p.apiKey ? LLM_API_KEY_MASK : '' })),
    activeProviderId: value.activeProviderId,
    activeModelId: value.activeModelId
  }, null, 2);
}

export function parseLlmConfigJson(text: string, current: LlmConfig, source: 'settings' | 'agent'): LlmConfig {
  if (text.length > LLM_CONFIG_JSON_MAX_LENGTH) throw new Error(t('模型配置 JSON 超过大小限制。'));
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    // V8 may include the input in SyntaxError.message. Keep only its numeric location.
    const location = error instanceof SyntaxError ? /\(line (\d+) column (\d+)\)$/.exec(error.message) : null;
    throw new Error(location
      ? t('JSON 语法错误，位于第 {{line}} 行第 {{column}} 列。', { line: location[1], column: location[2] })
      : t('JSON 语法错误。'));
  }
  const result = config.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(t('模型配置字段 {{path}} 无效。{{detail}}', {
      path: issue.path.length ? issue.path.join('.') : 'llm',
      detail: issue.message
    }));
  }

  const { providers, activeProviderId, activeModelId } = result.data;
  const providerIds = new Set<string>();
  const previousProviders = new Map(current.providers.map(p => [p.id, p]));
  const nextProviders = providers.map((next, index) => {
    if (providerIds.has(next.id)) throw new Error(t('供应商 ID 重复：{{id}}', { id: next.id }));
    providerIds.add(next.id);
    const modelIds = new Set<string>();
    for (const m of next.models) {
      if (modelIds.has(m.id)) throw new Error(t('供应商 {{provider}} 内的模型 ID 重复：{{model}}', { provider: next.id, model: m.id }));
      modelIds.add(m.id);
    }

    const previous = previousProviders.get(next.id);
    const key = next.apiKey?.trim();
    if (source === 'agent' && key && key !== LLM_API_KEY_MASK) {
      throw new Error(t('请在模型设置中填写 API Key。'));
    }
    const apiKey = source === 'agent' || key === undefined || key === LLM_API_KEY_MASK
      ? previous?.apiKey ?? '' : key;
    if (source === 'agent' && apiKey && previous?.baseUrl !== next.baseUrl &&
        URL.parse(previous?.baseUrl ?? '')?.origin !== URL.parse(next.baseUrl)?.origin) {
      throw new Error(t('供应商 {{provider}} 已有 API Key。请在设置中更改其端点来源。', { provider: next.id }));
    }
    if (key === LLM_API_KEY_MASK && !previous?.apiKey) {
      throw new Error(t('providers.{{index}}.apiKey 引用的密钥不存在。请填写密钥或使用空字符串。', { index }));
    }
    return { ...next, apiKey, ...(!previous && !next.api ? { api: NEW_LLM_PROVIDER_API } : {}) };
  });

  const active = nextProviders.find(p => p.id === activeProviderId);
  if (activeProviderId && !active) {
    throw new Error(t('activeProviderId 必须引用已配置的供应商。'));
  }
  if (activeModelId && (!usableLlmModelId(activeModelId) || !active?.models.some(m => m.id === activeModelId))) {
    throw new Error(t('activeModelId 必须引用默认供应商中的模型。'));
  }

  return { providers: nextProviders, activeProviderId, activeModelId };
}
