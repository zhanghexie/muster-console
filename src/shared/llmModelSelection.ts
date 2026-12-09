import type { LlmModelConfig, LlmProviderConfig } from './types';

/** Legacy placeholders are never usable model identifiers. */
export function usableLlmModelId(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const id = value.trim();
  if (id && !/^(?:default|undefined)$/i.test(id)) return id;
}

export function configuredLlmModel(
  provider: Pick<LlmProviderConfig, 'models'>,
  preferredId?: string
): LlmModelConfig | undefined {
  const id = usableLlmModelId(preferredId);
  return (id ? provider.models.find(model => model.id === id) : undefined)
    ?? provider.models.find(model => usableLlmModelId(model.id));
}
