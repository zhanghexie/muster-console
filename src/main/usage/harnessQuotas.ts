import { createHash } from 'node:crypto';
import os from 'node:os';
import type { AppContext } from '../context';
import { readRuntimeAvailability } from '../runtime/availability';
import { HARNESS_CATALOG } from '../../shared/harnessCatalog';
import { acpAgentEnabled } from '../../shared/acpAgentSettings';
import type { AgentRuntimeEntry, AppConfig, LlmProviderConfig } from '../../shared/types';
import type { RuntimeAvailabilitySnapshot } from '../../shared/runtimeAvailability';
import type { RuntimePreflightResult } from '../../shared/runtimePreflight';
import { t } from '../../shared/i18n';
import type { HarnessQuotaReading, HarnessQuotaRow, HarnessQuotaSnapshot, HarnessQuotaStatus } from '../../shared/harnessQuota';
import { isVisibleHarnessQuotaRow } from '../../shared/harnessQuota';
import { coreQuotaEndpoint, requestCoreQuota, type QuotaResult } from './quotaSources';
import { readClaudeAccountQuota, readCodexAccountQuota } from './nativeHarnessQuota';
import { readMiniMaxCodeAccountQuota } from './minimaxCodeQuota';

const MANUAL: Readonly<Record<string, NonNullable<HarnessQuotaRow['help']>>> = {
  cursor: { url: 'https://cursor.com/dashboard/usage' },
  opencode: { url: 'https://opencode.ai/docs/console/go/#usage-limits' },
  gemini: { url: 'https://geminicli.com/docs/get-started/', command: '/stats model' },
  kimi: { url: 'https://www.kimi.com/code/docs/en/kimi-code-cli/reference/slash-commands.html', command: '/usage' },
  antigravity: { url: 'https://antigravity.google/docs/cli/reference/', command: '/usage' },
  grok: { url: 'https://docs.grok.com/build/agents-window/help/models-and-usage/usage-limits' },
  deepseek: { url: 'https://platform.deepseek.com/usage' },
  commandcode: { url: 'https://commandcode.ai/docs/resources/usage-limits', command: '/usage' },
  cline: { url: 'https://app.cline.bot/dashboard/account' },
  kilo: { url: 'https://kilo.ai/docs/gateway/usage-and-billing' },
  'github-copilot': { url: 'https://docs.github.com/en/copilot/how-tos/manage-and-track-spending/monitor-ai-usage' },
  devin: { url: 'https://docs.devin.ai/api-reference/overview' },
  muse: { url: 'https://dev.meta.ai/docs/muse-code' },
  zcode: { url: 'https://zcode.z.ai/cn/docs/usage-stats' },
  'mimo-code': { url: 'https://platform.xiaomimimo.com/token-plan/' },
  'minimax-code': { url: 'https://github.com/MiniMax-AI/minimax-code#2-sign-in-or-bring-your-own-api-key', command: '/status' },
  'qwen-code': { url: 'https://help.aliyun.com/zh/model-studio/coding-plan-faq' },
  'codebuddy-cli': { url: 'https://intl.cloud.tencent.com/zh/document/product/1316/84380' }
};

function installed(probe: RuntimePreflightResult | undefined): boolean {
  return probe?.status === 'available' || !!probe?.executable;
}

function runtimeState(probe: RuntimePreflightResult | undefined): HarnessQuotaStatus | undefined {
  if (probe?.status === 'not_configured' || probe?.status === 'script_missing') return 'not-configured';
}

function reading(id: string, status: HarnessQuotaStatus, label?: string): HarnessQuotaReading {
  return { id, status, label };
}

interface QuotaInventoryOptions {
  entries: AgentRuntimeEntry[];
  cfg: AppConfig;
  availability?: RuntimeAvailabilitySnapshot;
}

function getCoreReadings(providers: LlmProviderConfig[]): HarnessQuotaReading[] {
  return providers.filter(provider => provider.enabled !== false).map(provider => {
    const endpoint = coreQuotaEndpoint(provider.baseUrl);
    const key = provider.apiKey?.trim();
    const status = !endpoint ? 'unsupported' : !key ? 'not-configured'
      : endpoint.source === 'minimax' && !key.startsWith('sk-cp-') ? 'other-route' : 'unchecked';
    return reading(provider.id, status, provider.name || provider.id);
  });
}

/** Each listed product needs an entry point that is both installed and enabled. */
export function harnessQuotaInventory({ entries, cfg, availability }: QuotaInventoryOptions): HarnessQuotaRow[] {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const consumed = new Set<string>(['acp']);
  const rows: HarnessQuotaRow[] = [];
  for (const entry of HARNESS_CATALOG) {
    if (entry.runtimeId) consumed.add(entry.runtimeId);
    if (entry.cliRuntimeId) consumed.add(entry.cliRuntimeId);
    const chat = byId.get(entry.runtimeId ?? '');
    const cli = byId.get(entry.cliRuntimeId ?? '');
    const chatProbe = entry.acpPresetId ? availability?.acpPreflights?.[entry.acpPresetId] : availability?.runtimePreflights?.[entry.runtimeId ?? ''];
    const cliProbe = cli && availability?.runtimePreflights?.[cli.id];
    const chatActive = !!chat?.enabled && (!entry.acpPresetId || acpAgentEnabled(cfg, entry.acpPresetId)) &&
      (entry.id === 'muster-core' || installed(chatProbe));
    const cliActive = !!cli?.enabled && (availability?.cliPrograms?.[cli.id]?.status === 'found' || installed(cliProbe));
    if (!chatActive && !cliActive) continue;
    const help = Object.hasOwn(MANUAL, entry.id) ? MANUAL[entry.id] : undefined;
    const state = runtimeState(chatActive ? chatProbe : cliProbe);
    let readings: HarnessQuotaReading[];
    if (entry.id === 'muster-core') {
      const providers = getCoreReadings(cfg.llm?.providers ?? []);
      readings = providers.length ? providers : [reading(entry.id, 'not-configured')];
    } else if (state) {
      readings = [reading(entry.id, state)];
    } else if (entry.id === 'codex' || entry.id === 'minimax-code') {
      readings = [reading(entry.id, 'unchecked')];
    } else if (entry.id === 'claude') {
      const isolated = chatActive && cfg.claude?.isolateConfig;
      readings = isolated && cliActive
        ? [reading('claude-isolated', 'unchecked', t('工作台聊天')), reading('claude', 'unchecked', t('本机 Claude 配置'))]
        : [reading(isolated ? 'claude-isolated' : 'claude', 'unchecked')];
    } else {
      readings = [reading(entry.id, help ? 'manual' : 'unsupported')];
    }
    rows.push({ id: entry.id, name: entry.name, readings, help });
  }
  for (const entry of entries) {
    if (consumed.has(entry.id)) continue;
    const presetId = entry.manifest?.chat ? entry.manifest.id : undefined;
    const chatProbe = presetId ? availability?.acpPreflights?.[presetId] : undefined;
    const runtimeProbe = availability?.runtimePreflights?.[entry.id];
    const chatActive = !!presetId && byId.get('acp')?.enabled && acpAgentEnabled(cfg, presetId) &&
      (!!entry.manifest?.terminal || entry.enabled) && installed(chatProbe);
    const runtimeActive = entry.enabled && (!entry.manifest || !!entry.manifest.terminal) &&
      (availability?.cliPrograms?.[entry.id]?.status === 'found' || installed(runtimeProbe));
    if (!chatActive && !runtimeActive) continue;
    const state = runtimeState(chatActive ? chatProbe : runtimeProbe);
    const help = entry.id === 'codebuddy-cli' ? MANUAL[entry.id] : undefined;
    rows.push({ id: `runtime:${entry.id}`, name: entry.label, help, readings: [reading(entry.id, state ?? (help ? 'manual' : 'unsupported'))] });
  }
  return rows;
}

export async function readCoreAccountQuota(provider: LlmProviderConfig, signal: AbortSignal, request = fetch): Promise<QuotaResult> {
  const endpoint = coreQuotaEndpoint(provider.baseUrl);
  if (!endpoint) return { status: 'unsupported' };
  const key = provider.apiKey?.trim();
  if (!key) return { status: 'not-configured' };
  if (endpoint.source === 'minimax' && !key.startsWith('sk-cp-')) return { status: 'other-route' };
  return requestCoreQuota(endpoint, key, signal, request);
}

function fingerprint(values: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function scope(ctx: AppContext) {
  const cfg = ctx.config.get();
  const active = ctx.workspaces.active();
  const cwd = active ? ctx.workspaces.activePath() : os.homedir();
  const entries = ctx.runtimes.list();
  const key = fingerprint([active?.id, cwd, cfg.claude, cfg.openai, cfg.llm?.providers, cfg.disabledAcpAgents, entries]);
  return { active: active?.id ?? '', cwd, cfg, entries, key };
}

async function querySources(ctx: AppContext, userDataDir: string, current: ReturnType<typeof scope>, rows: HarnessQuotaRow[],
  pendingSources: Map<string, Promise<QuotaResult>>): Promise<void> {
  const providers = new Map((current.cfg.llm?.providers ?? []).map(provider => [provider.id, provider]));
  const signal = AbortSignal.timeout(12_000);
  const requests = new Map<string, Promise<QuotaResult>>();
  const jobs = rows.flatMap(row => row.readings.filter(item => item.status === 'unchecked').map(item => ({ row: row.id, item })));
  const run = async ({ row, item }: typeof jobs[number]): Promise<QuotaResult> => {
    const provider = row === 'muster-core' ? providers.get(item.id) : undefined;
    if (row === 'muster-core' && !provider) return { status: 'not-configured' };
    const key = provider ? fingerprint([current.key, coreQuotaEndpoint(provider.baseUrl)?.url, provider.apiKey?.trim()])
      : fingerprint([current.key, row, item.id]);
    const read = (): Promise<QuotaResult> => {
      if (provider) return readCoreAccountQuota(provider, signal);
      if (row === 'codex') return readCodexAccountQuota(current.cwd);
      if (row === 'claude') return readClaudeAccountQuota(current.cwd, userDataDir, item.id === 'claude-isolated');
      if (row === 'minimax-code') {
        const terminal = current.entries.find(entry => entry.id === 'minimax-code-cli' && entry.enabled);
        return readMiniMaxCodeAccountQuota(current.cwd, signal, { terminalArgs: terminal?.extraArgs });
      }
      return Promise.resolve({ status: 'unsupported' });
    };
    const existing = requests.get(key) ?? pendingSources.get(key);
    const task = existing ?? read().finally(() => pendingSources.delete(key));
    if (!existing) pendingSources.set(key, task);
    requests.set(key, task);
    return task;
  };
  // Start network reads first, so long-lived native CLI startup cannot use their entire deadline.
  jobs.sort((left, right) => Number(right.row === 'muster-core') - Number(left.row === 'muster-core'));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (scope(ctx).key !== current.key) return;
      const result = await run(job).catch((): QuotaResult => ({ status: 'failed' }));
      Object.assign(job.item, result, { checkedAt: Date.now() });
    }
  }));
}

/** Installation status is reusable. Account results are scoped to the explicit refresh, never persisted. */
export function createHarnessQuotaReader(ctx: AppContext, userDataDir: string) {
  const pending = new Map<string, Promise<HarnessQuotaSnapshot>>();
  const pendingSources = new Map<string, Promise<QuotaResult>>();
  return async (refresh: boolean, rowId?: string): Promise<HarnessQuotaSnapshot> => {
    const current = scope(ctx);
    const key = fingerprint([current.key, rowId]);
    const read = async (): Promise<HarnessQuotaSnapshot> => {
      const availability = await readRuntimeAvailability(ctx, { force: refresh });
      if (scope(ctx).key !== current.key) throw new Error(t('额度来源已变化，请重新刷新'));
      const inventory = harnessQuotaInventory({ entries: current.entries, cfg: current.cfg, availability });
      const rows = rowId === undefined ? inventory : inventory.filter(row => row.id === rowId);
      if (refresh) await querySources(ctx, userDataDir, current, rows, pendingSources);
      if (scope(ctx).key !== current.key) throw new Error(t('额度来源已变化，请重新刷新'));
      return { workspaceId: current.active, rows: rows.filter(isVisibleHarnessQuotaRow) };
    };
    if (!refresh) return read();
    const existing = pending.get(key);
    if (existing) return existing;
    const task = read().finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}
