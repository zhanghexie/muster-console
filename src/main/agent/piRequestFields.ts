import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Api, Model } from '@earendil-works/pi-ai';
import { mergeRequestFields, supportsModelRequestFields, type RequestFields, type ThinkingFields } from '../../shared/modelRequestFields';
import { t } from '../../shared/i18n';

// Google's onPayload still uses SDK names (config, not generationConfig) and
// discards unknown options. Apply the patch after serialization for all SDKs.
export function configurePiRequestFields(runtime: Pick<ModelRuntime, 'streamSimple'>, model: Model<Api>,
  fixed?: RequestFields, levels?: ThinkingFields) {
  let selected: RequestFields | undefined;
  if (fixed || levels) {
    if (!supportsModelRequestFields(model.api)) throw new Error(t('当前协议不支持自定义请求字段'));
    const stream = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (current, context, options) => {
      const patch = selected; // Retries must keep the level selected for this turn.
      if ((!fixed && !patch) || current.provider !== model.provider || current.id !== model.id ||
          current.api !== model.api || current.baseUrl !== model.baseUrl) return stream(current, context, options);
      const send = options?.fetch ?? globalThis.fetch;
      return stream(current, context, { ...options, fetch: async (input, init) => {
        const request = input instanceof Request ? input : undefined;
        const path = new URL(request?.url ?? String(input)).pathname;
        if ((init?.method ?? request?.method)?.toUpperCase() !== 'POST' ||
            !/\/(?:chat\/completions|responses|messages|conversations)\/?$|:(?:streamGenerateContent|generateContent)$/.test(path)) {
          return send(input, init);
        }
        const raw = typeof init?.body === 'string' ? init.body :
          init?.body != null ? await new Response(init.body).text() : await request?.clone().text();
        const body = JSON.parse(raw ?? '');
        const headers = new Headers(init?.headers ?? request?.headers);
        headers.delete('content-length');
        return send(input, { ...init, headers, body: JSON.stringify(mergeRequestFields(body, fixed, patch)) });
      } });
    };
  }
  return (level?: string) => {
    selected = levels && level && Object.hasOwn(levels, level) ? levels[level] : undefined;
  };
}
