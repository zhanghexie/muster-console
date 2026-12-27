/** A relay may rename a model. Only copy its thinking controls, never its route. */
export function googleThinkingModelId(value: unknown): string | undefined {
  return typeof value === 'string' && /^gemini-[a-z0-9.-]{1,120}$/.test(value) ? value : undefined;
}

export function googleBudgetPreset(id: string) {
  if (!/^gemini-2\.5-(pro|flash|flash-lite)(?:-preview-\d{2}-\d{2})?$/.test(id)) return;
  const pro = id.startsWith('gemini-2.5-pro');
  return {
    canDisable: !pro,
    budgets: { minimal: id.includes('flash-lite') ? 512 : 128, low: 2048, medium: 8192, high: pro ? 32768 : 24576 }
  };
}

/** The SDK expects a versioned Google base. Preserve explicit gateway paths verbatim. */
export function googleApiBaseUrl(value: string): string {
  const base = value.trim().replace(/\/+$/, '');
  return base === 'https://generativelanguage.googleapis.com' ? base + '/v1beta' : base;
}
