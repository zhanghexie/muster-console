import type { PiCatalogModel } from './piCatalog';

/** DeepSeek's official model list lives at the root, including for /v1 inference configurations. */
export function isOfficialDeepSeekEndpoint(baseUrl: string): boolean {
  return /^https:\/\/api\.deepseek\.com(?:\/v\d+)?$/i.test(baseUrl.trim().replace(/\/+$/, ''));
}

/** Connection draft: refreshing never saves or edits the provider configuration. */
export interface ProviderModelCatalogRequest {
  id: string;
  baseUrl: string;
  apiKey: string;
  api?: string;
}

export interface ProviderReasoningEffort {
  readonly levels: readonly string[];
  readonly defaultLevel?: string;
}

export function isReasoningEffort(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,127}$/.test(value);
}

export function parseProviderReasoningEffort(levels: unknown, defaultLevel?: unknown): ProviderReasoningEffort | undefined {
  if (!Array.isArray(levels) || !levels.length || levels.length > 32 ||
      !levels.every(isReasoningEffort) || new Set(levels).size !== levels.length) return;
  return { levels, ...(typeof defaultLevel === 'string' && levels.includes(defaultLevel) ? { defaultLevel } : {}) };
}

export interface ProviderModelCatalogSnapshot {
  fetchedAt: number;
  models: Array<PiCatalogModel & { id: string; reasoningEffort?: ProviderReasoningEffort }>;
}

export type ProviderModelCatalogResult =
  | { ok: true; snapshot: ProviderModelCatalogSnapshot | null }
  | { ok: false; error: string };
