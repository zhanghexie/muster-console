import { readClaudeWithoutPrompt } from '../agentSession/drivers/claude/models';
import { resolveCodexExecutableAsync } from '../agentSession/drivers/codex/executable';
import { scrubCodexSpawnEnv } from '../agentSession/drivers/codex/env';
import { CodexRpcError, withCodexNativeRpc } from '../agentSession/drivers/codex/nativeRpc';
import { decodeClaudeQuota, decodeCodexQuota, record, type QuotaResult } from './quotaSources';

type CodexRequest = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

function officialCodexRoute(raw: unknown, env: Record<string, string>): boolean {
  const value = record(raw).config;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const config = record(value);
  if (config.model_provider != null && config.model_provider !== 'openai') return false;
  const overrides = [config.chatgpt_base_url, config.openai_base_url, env.OPENAI_BASE_URL];
  return overrides.every(value => {
    if (value == null || value === '') return true;
    if (typeof value !== 'string') return false;
    try { return ['https://api.openai.com', 'https://chatgpt.com'].includes(new URL(value).origin); }
    catch { return false; }
  });
}

export async function queryCodexAccountQuota(request: CodexRequest, cwd: string, env: Record<string, string>): Promise<QuotaResult> {
  const configParams = { cwd, includeLayers: false };
  if (!officialCodexRoute(await request('config/read', configParams), env)) return { status: 'other-route' };
  const account = record(await request('account/read', { refreshToken: false }));
  if (account.account === null && account.requiresOpenaiAuth === true) return { status: 'sign-in' };
  if (record(account.account).type !== 'chatgpt' || account.requiresOpenaiAuth !== true) return { status: 'other-route' };
  const result = await request('account/rateLimits/read');
  const current = record(await request('account/read', { refreshToken: false }));
  if (current.requiresOpenaiAuth !== true || JSON.stringify(current.account) !== JSON.stringify(account.account) ||
      !officialCodexRoute(await request('config/read', configParams), env)) return { status: 'failed' };
  return decodeCodexQuota(result);
}

export async function readCodexAccountQuota(cwd: string): Promise<QuotaResult> {
  try {
    const executable = await resolveCodexExecutableAsync();
    if (!executable.ok || !executable.executable) return { status: 'not-installed' };
    const env = scrubCodexSpawnEnv(process.env);
    return await withCodexNativeRpc(cwd, executable.executable, env, request => queryCodexAccountQuota(request, cwd, env), { timeoutMs: 6_000 });
  } catch (error) {
    return { status: error instanceof CodexRpcError && error.code === -32601 ? 'unsupported' : 'failed' };
  }
}

export async function readClaudeAccountQuota(cwd: string, userDataDir: string, isolateConfig: boolean): Promise<QuotaResult> {
  const result = await readClaudeWithoutPrompt<QuotaResult>({ cwd, userDataDir, isolateConfig }, async query => {
    const account = await query.accountInfo();
    if (account.apiProvider && account.apiProvider !== 'firstParty') return { status: 'other-route' };
    if (!account.subscriptionType) return { status: account.email || account.apiKeySource || account.tokenSource ? 'other-route' : 'sign-in' };
    const usage = query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof usage !== 'function') return { status: 'unsupported' };
    return decodeClaudeQuota(await usage.call(query, { skipBehaviors: true }));
  });
  return result.ok ? result.value : { status: 'failed' };
}
