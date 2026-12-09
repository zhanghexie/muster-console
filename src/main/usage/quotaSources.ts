import type { HarnessQuotaBalance, HarnessQuotaStatus, HarnessQuotaWindow, QuotaPeriod } from '../../shared/harnessQuota';

export interface QuotaResult {
  status: HarnessQuotaStatus;
  windows?: HarnessQuotaWindow[];
  balances?: HarnessQuotaBalance[];
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function percent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}

function positiveTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15 ? value : undefined;
}

function dateTime(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? positiveTime(Date.parse(value)) : undefined;
}

function amount(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && /^-?\d{1,24}(?:\.\d{1,12})?$/.test(value) ? value : undefined;
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\p{L}\p{N} ()._/+-]{1,80}$/u.test(value) ? value : undefined;
}

function currency(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : undefined;
}

export function quotaResult(windows: HarnessQuotaWindow[], balances: HarnessQuotaBalance[] = []): QuotaResult {
  return windows.length || balances.length ? { status: 'ready', windows, balances } : { status: 'no-data' };
}

export function decodeCodexQuota(raw: unknown): QuotaResult {
  const response = record(raw);
  const legacy = record(response.rateLimits);
  const buckets = Object.values(record(response.rateLimitsByLimitId));
  const rows = buckets.length ? buckets.slice(0, 32) : [legacy];
  const windows: HarnessQuotaWindow[] = [];
  for (const value of rows) {
    const row = record(value);
    const bucket = row.limitId === 'codex' || (!row.limitId && rows.length === 1) ? undefined : label(row.limitName) ?? label(row.limitId);
    for (const rawWindow of [row.primary, row.secondary]) {
      const current = record(rawWindow);
      const used = percent(current.usedPercent);
      const resetsAt = positiveTime(typeof current.resetsAt === 'number' ? current.resetsAt * 1000 : null);
      if (used === undefined && resetsAt === undefined) continue;
      const durationMinutes = positiveTime(current.windowDurationMins);
      windows.push({ period: durationMinutes === 300 ? 'five-hour' : durationMinutes === 10080 ? 'week' : 'other',
        label: bucket, durationMinutes, remainingPercent: used === undefined ? undefined : 100 - used, resetsAt });
    }
  }
  const credits = record(legacy.credits ?? record(rows[0]).credits);
  const balance = amount(credits.balance);
  return quotaResult(windows, balance === undefined ? [] : [{ type: 'credits', amount: balance }]);
}

const CLAUDE_WINDOWS: Array<{ key: string; period: QuotaPeriod; label?: string }> = [
  { key: 'five_hour', period: 'five-hour' }, { key: 'seven_day', period: 'week' },
  { key: 'seven_day_opus', period: 'week', label: 'Opus' }, { key: 'seven_day_sonnet', period: 'week', label: 'Sonnet' },
  { key: 'seven_day_oauth_apps', period: 'week', label: 'OAuth' }
];

export function decodeClaudeQuota(raw: unknown): QuotaResult {
  const response = record(raw);
  if (!response.subscription_type) return { status: 'other-route' };
  if (response.rate_limits_available !== true) return { status: 'no-data' };
  const limits = record(response.rate_limits);
  const windows: HarnessQuotaWindow[] = [];
  const add = (value: unknown, period: QuotaPeriod, name?: string): void => {
    const row = record(value);
    const used = percent(row.utilization);
    const resetsAt = dateTime(row.resets_at);
    if (used !== undefined || resetsAt !== undefined) windows.push({ period, label: name, remainingPercent: used === undefined ? undefined : 100 - used, resetsAt });
  };
  for (const window of CLAUDE_WINDOWS) add(limits[window.key], window.period, window.label);
  if (Array.isArray(limits.model_scoped)) {
    for (const row of limits.model_scoped.slice(0, 32)) {
      const name = label(record(row).display_name);
      if (name && !windows.some(window => window.period === 'week' && window.label === name)) add(row, 'week', name);
    }
  }
  return quotaResult(windows);
}

export type CoreQuotaSource = 'deepseek' | 'openrouter' | 'minimax' | 'opencode-go';

export interface CoreQuotaEndpoint {
  source: CoreQuotaSource;
  url: string;
}

const MINIMAX_QUOTA_ORIGINS: Record<string, string> = {
  'api.minimax.io': 'https://www.minimax.io',
  'api.minimax.cn': 'https://www.minimax.cn',
  'api.minimaxi.com': 'https://api.minimaxi.com'
};

/** A provider label or a cloned preset never authorizes forwarding a key to another host. */
export function coreQuotaEndpoint(baseUrl: string): CoreQuotaEndpoint | undefined {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return;
  const pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'api.deepseek.com' && ['', '/v1', '/anthropic', '/anthropic/v1'].includes(pathname)) {
    return { source: 'deepseek', url: 'https://api.deepseek.com/user/balance' };
  }
  if (url.hostname === 'openrouter.ai' && ['/api/v1', '/api'].includes(pathname)) {
    return { source: 'openrouter', url: 'https://openrouter.ai/api/v1/key' };
  }
  if (Object.hasOwn(MINIMAX_QUOTA_ORIGINS, url.hostname) && ['', '/v1', '/anthropic', '/anthropic/v1'].includes(pathname)) {
    const origin = MINIMAX_QUOTA_ORIGINS[url.hostname];
    return { source: 'minimax', url: `${origin}/v1/token_plan/remains` };
  }
  // OpenCode Go 官方用量端点：与推理共用同一 Key（personal / service account），
  // 只认精确的 opencode.ai 主域与其 Go 推理前缀，避免把 Key 转发给子域或其它路径。
  if (url.hostname === 'opencode.ai' && ['/inference/go', '/inference/go/v1'].includes(pathname)) {
    return { source: 'opencode-go', url: 'https://opencode.ai/inference/go/v1/usage' };
  }
}

export function decodeCoreQuota(source: CoreQuotaSource, raw: unknown, observedAt: number): QuotaResult {
  const response = record(raw);
  if (source === 'deepseek') {
    const balances: HarnessQuotaBalance[] = [];
    if (Array.isArray(response.balance_infos)) for (const item of response.balance_infos.slice(0, 16)) {
      const row = record(item);
      const total = amount(row.total_balance), code = currency(row.currency);
      if (total !== undefined && code) balances.push({ type: 'balance', amount: total, currency: code });
    }
    return quotaResult([], balances);
  }
  if (source === 'openrouter') {
    const row = record(response.data), remaining = amount(row.limit_remaining);
    if (row.limit === null && row.limit_remaining === null) return quotaResult([{ period: 'other', unlimited: true }]);
    return quotaResult([], remaining === undefined ? [] : [{ type: 'key-budget', amount: remaining, currency: 'USD' }]);
  }
  if (source === 'opencode-go') {
    // https://opencode.ai/inference/go/v1/usage: rolling/weekly/monthly 各一个 meter，
    // percent 是已用比例（0-100 整数），resetsAt 为 ISO 8601；rate-limited 表示该窗口已用尽。
    const usage = record(response.usage);
    const windows: HarnessQuotaWindow[] = [];
    for (const [key, period] of [['rolling', 'five-hour'], ['weekly', 'week'], ['monthly', 'month']] as const) {
      const row = record(usage[key]);
      const used = percent(row.percent) ?? (row.status === 'rate-limited' ? 100 : undefined);
      const resetsAt = dateTime(row.resetsAt);
      if (used === undefined && resetsAt === undefined) continue;
      windows.push({ period, remainingPercent: used === undefined ? undefined : 100 - used, resetsAt });
    }
    return quotaResult(windows);
  }
  const meta = record(response.base_resp);
  if (typeof meta.status_code === 'number' && meta.status_code !== 0) return { status: 'failed' };
  const windows: HarnessQuotaWindow[] = [];
  if (Array.isArray(response.model_remains)) for (const rawRow of response.model_remains.slice(0, 32)) {
    const row = record(rawRow);
    const name = row.model_name === 'general' ? undefined : label(row.model_name);
    for (const [prefix, remainingTime, period] of [
      ['current_interval', 'remains_time', 'five-hour'], ['current_weekly', 'weekly_remains_time', 'week']
    ] as const) {
      // MiniMax's legacy usage_count measures requests remaining, not requests used.
      const total = positiveTime(row[`${prefix}_total_count`]);
      const legacy = row[`${prefix}_usage_count`];
      const legacyPercent = total !== undefined && typeof legacy === 'number' ? percent(100 * legacy / total) : undefined;
      const remainingPercent = percent(row[`${prefix}_remaining_percent`]) ?? legacyPercent;
      const ms = positiveTime(row[remainingTime]);
      if (remainingPercent !== undefined || ms !== undefined) windows.push({ period, label: name, remainingPercent, resetsAt: ms === undefined ? undefined : positiveTime(observedAt + ms) });
    }
  }
  return quotaResult(windows);
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty quota response');
  const buffers: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) throw new Error('Quota response is too large');
      buffers.push(value);
    }
    return JSON.parse(Buffer.concat(buffers).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function requestCoreQuota(endpoint: CoreQuotaEndpoint, key: string, signal: AbortSignal, request = fetch): Promise<QuotaResult> {
  if (signal.aborted) return { status: 'failed' };
  try {
    const response = await request(endpoint.url, {
      signal,
      redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    if (response.ok) return decodeCoreQuota(endpoint.source, await boundedJson(response), Date.now());
    await response.body?.cancel().catch(() => {});
    // OpenCode Go 文档：403 表示该 Key 未被 Go 套餐覆盖（如工作区没有有效订阅），不是凭据问题。
    if (response.status === 403 && endpoint.source === 'opencode-go') return { status: 'other-route' };
    if (response.status === 401 || response.status === 403) return { status: 'sign-in' };
    if (response.status === 429) return { status: 'rate-limited' };
    return { status: 'failed' };
  } catch {
    return { status: 'failed' };
  }
}
