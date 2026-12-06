import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quota-'));
try {
  const compile = createSharedCompiler(root, temp);
  const { decodeCodexQuota, decodeClaudeQuota, decodeCoreQuota, coreQuotaEndpoint } =
    await import(pathToFileURL(compile('main/usage/quotaSources.ts')).href);
  const { isWebIpcAllowed } = await import(pathToFileURL(compile('main/ipc/accessPolicy.ts')).href);
  const { queryCodexAccountQuota } = await import(pathToFileURL(compile('main/usage/nativeHarnessQuota.ts')).href);
  const { readCoreAccountQuota, harnessQuotaInventory, createHarnessQuotaReader } = await import(pathToFileURL(compile('main/usage/harnessQuotas.ts')).href);

  const resetsAt = 1_800_000_000;
  const codex = decodeCodexQuota({
    rateLimits: { primary: { usedPercent: 12 }, credits: { balance: '0' } },
    rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 100, resetsAt, windowDurationMins: 300 } },
      spark: { limitId: 'spark', primary: null, secondary: { usedPercent: null, resetsAt, windowDurationMins: 10080 } } }
  });
  assert.equal(codex.status, 'ready');
  assert.deepEqual(codex.windows.map(window => [window.period, window.remainingPercent, window.resetsAt]), [
    ['five-hour', 0, resetsAt * 1000], ['week', undefined, resetsAt * 1000]
  ]);
  assert.deepEqual(codex.balances, [{ type: 'credits', amount: '0' }]);
  assert.equal(decodeCodexQuota({ rateLimitsByLimitId: {}, rateLimits: { primary: { usedPercent: 12 } } }).windows[0].remainingPercent, 88);

  const claude = decodeClaudeQuota({ subscription_type: 'pro', rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 0, resets_at: '2027-01-01T08:00:00+08:00' }, seven_day: null,
    model_scoped: [{ display_name: 'Opus', utilization: 23, resets_at: null }]
  } });
  assert.deepEqual(claude.windows.map(window => window.remainingPercent), [100, 77]);
  assert.equal(claude.windows[0].resetsAt, Date.parse('2027-01-01T00:00:00Z'));
  assert.equal(decodeClaudeQuota({ subscription_type: null }).status, 'other-route');

  assert.deepEqual(coreQuotaEndpoint('https://api.deepseek.com/v1/'), { source: 'deepseek', url: 'https://api.deepseek.com/user/balance' });
  assert.deepEqual(coreQuotaEndpoint('https://api.minimaxi.com/anthropic'), { source: 'minimax', url: 'https://api.minimaxi.com/v1/token_plan/remains' });
  for (const url of ['http://api.deepseek.com', 'https://api.deepseek.com.example.org', 'https://key@api.deepseek.com', 'https://api.deepseek.com/proxy']) {
    assert.equal(coreQuotaEndpoint(url), undefined);
  }
  const now = Date.now();
  const minimax = decodeCoreQuota('minimax', { model_remains: [{ model_name: 'general', current_interval_total_count: 0,
    current_interval_usage_count: 0, current_interval_remaining_percent: 0, remains_time: 10_000,
    current_weekly_total_count: 50, current_weekly_usage_count: 20 }] }, now);
  assert.deepEqual(minimax.windows.map(window => window.remainingPercent), [0, 40]);
  assert.equal(minimax.windows[0].resetsAt, now + 10_000);
  assert.equal(decodeCoreQuota('minimax', { model_remains: [{ current_interval_total_count: 0, current_interval_usage_count: 0 }] }, now).status, 'no-data');
  assert.deepEqual(decodeCoreQuota('deepseek', { balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] }, now).balances,
    [{ type: 'balance', amount: '0.00', currency: 'CNY' }]);
  assert.equal(decodeCoreQuota('openrouter', { data: { limit: null, limit_remaining: null } }, now).windows[0].unlimited, true);
  assert.equal(decodeCoreQuota('openrouter', { data: { limit: 50, limit_remaining: null } }, now).status, 'no-data');
  assert.equal(isWebIpcAllowed('usage:harness-quotas', [true]), false);

  const requestPaths = [];
  const rateLimits = { rateLimits: { primary: { usedPercent: 12 } } };
  const auth = { account: { type: 'chatgpt', email: 'test@example.test' }, requiresOpenaiAuth: true };
  const request = async (method, params) => {
    requestPaths.push(method);
    if (method === 'account/read') return auth;
    if (method === 'config/read') return { config: { model_provider: 'openai' } };
    assert.equal(method, 'account/rateLimits/read');
    assert.equal(params, undefined);
    return rateLimits;
  };
  assert.equal((await queryCodexAccountQuota(request, temp, {})).windows[0].remainingPercent, 88);
  assert.deepEqual(requestPaths, ['config/read', 'account/read', 'account/rateLimits/read', 'account/read', 'config/read']);
  requestPaths.length = 0;
  assert.equal((await queryCodexAccountQuota(request, temp, { OPENAI_BASE_URL: 'https://proxy.example.test' })).status, 'other-route');
  assert.deepEqual(requestPaths, ['config/read']);
  assert.equal((await queryCodexAccountQuota(async method => {
    assert.equal(method, 'config/read');
    return { config: { chatgpt_base_url: 'https://proxy.example.test/backend-api' } };
  }, temp, {})).status, 'other-route');
  assert.equal((await queryCodexAccountQuota(async (method, params) => method === 'account/read'
    ? { account: null, requiresOpenaiAuth: true } : request(method, params), temp, {})).status, 'sign-in');
  let authReadCount = 0;
  const swappedAccount = (method, params) => method === 'account/read' && ++authReadCount === 2
    ? Promise.resolve({ ...auth, account: { ...auth.account, email: 'another@example.test' } }) : request(method, params);
  assert.equal((await queryCodexAccountQuota(swappedAccount, temp, {})).status, 'failed');

  const key = 'mock-test-token';
  const provider = { baseUrl: 'https://api.deepseek.com/v1', apiKey: key };
  const signal = new AbortController().signal;
  assert.equal((await readCoreAccountQuota(provider, signal, async (url, opts) => {
    assert.equal(url, 'https://api.deepseek.com/user/balance');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.Authorization, `Bearer ${key}`);
    return new Response('', { status: 429 });
  })).status, 'rate-limited');
  let contacted = false;
  assert.equal((await readCoreAccountQuota({ ...provider, baseUrl: 'https://api.deepseek.com.example.test/v1' }, signal, async () => { contacted = true; })).status, 'unsupported');
  assert.equal(contacted, false);

  const entry = (id, label = id, enabled = true) => ({ id, label, enabled, surface: 'chat', builtin: true });
  const rows = harnessQuotaInventory({ cfg: { disabledAcpAgents: ['cursor'] }, entries: [
    entry('pi'), entry('claude'), entry('codex-gui'), entry('codex'), entry('acp'), entry('muse-gui'), entry('opencode', 'OpenCode CLI', false),
    entry('custom', 'Custom Harness'), entry('custom-off', 'Disabled Harness', false), entry('unknown', 'Unconfirmed Harness')
  ], availability: {
    cliPrograms: { codex: { status: 'found' }, opencode: { status: 'found' } },
    acpPreflights: { cursor: { status: 'available' }, opencode: { status: 'not_installed' }, 'minimax-code': { status: 'available' } },
    runtimePreflights: {
      claude: { status: 'not_configured', executable: '/installed/claude' }, 'codex-gui': { status: 'not_installed' },
      'muse-gui': { status: 'not_configured' }, custom: { status: 'available' }, 'custom-off': { status: 'available' },
      unknown: { status: 'unknown' }
    }
  } });
  assert.deepEqual(rows.map(row => [row.name, row.readings[0].status]), [
    ['Muster Core', 'not-configured'], ['Claude Code', 'not-configured'], ['Codex', 'unchecked'], ['MiniMax Code', 'unchecked'],
    ['Custom Harness', 'unsupported']
  ]);
  assert.equal(rows.find(row => row.id === 'minimax-code').help.command, '/status');
  assert.deepEqual(harnessQuotaInventory({ entries: [entry('pi', 'Muster Core', false)], cfg: {} }), []);

  const entries = [entry('pi'), entry('custom', 'Custom Harness')];
  const ctx = {
    config: { get: () => ({ llm: { providers: [{ ...provider, id: 'fixture', name: 'DeepSeek' }] } }) },
    workspaces: { active: () => ({ id: 'quota-test' }), activePath: () => temp },
    runtimes: { list: () => entries, get: id => entries.find(item => item.id === id), rootDir: path.join(temp, 'runtimes') },
    agentSessions: { probeRuntime: async () => ({ status: 'available', problems: [] }) }
  };
  const query = createHarnessQuotaReader(ctx, temp);
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    requests.push(url);
    return Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '8.00' }] });
  };
  try {
    assert.deepEqual((await query(false)).rows.map(row => row.id), ['muster-core', 'runtime:custom']);
    assert.deepEqual((await query(true, 'runtime:custom')).rows.map(row => row.id), ['runtime:custom']);
    assert.deepEqual((await query(true, 'missing')).rows, []);
    assert.deepEqual(requests, []);
    const [single, all] = await Promise.all([query(true, 'muster-core'), query(true)]);
    assert.equal(single.workspaceId, 'quota-test');
    assert.deepEqual(single.rows.map(row => row.id), ['muster-core']);
    assert.deepEqual(single.rows[0].readings[0].balances, [{ type: 'balance', amount: '8.00', currency: 'CNY' }]);
    assert.deepEqual(all.rows.map(row => row.id), ['muster-core', 'runtime:custom']);
    assert.deepEqual(requests, ['https://api.deepseek.com/user/balance']);
  } finally { globalThis.fetch = originalFetch; }

  const miniMaxData = path.join(temp, 'minimax-data');
  fs.mkdirSync(miniMaxData);
  fs.writeFileSync(path.join(miniMaxData, 'config.yaml'), JSON.stringify({
    minimaxModelSource: 'minimax_api_key',
    minimax_api: { apiKey: 'sk-cp-quota-fixture', baseURL: 'https://api.minimax.io/anthropic' }
  }));
  const previousMiniMaxData = process.env.MINIMAX_DATA_DIR;
  process.env.MINIMAX_DATA_DIR = miniMaxData;
  const acp = entry('acp');
  let miniMaxEntries = [acp];
  const readMiniMax = createHarnessQuotaReader({ ...ctx,
    runtimes: { ...ctx.runtimes, list: () => miniMaxEntries, get: id => miniMaxEntries.find(item => item.id === id) },
    agentSessions: { probeRuntime: async (_runtime, preset) => ({
      status: preset === 'minimax-code' ? 'available' : 'not_installed', problems: []
    }) }
  }, temp);
  const miniMaxUrls = [];
  globalThis.fetch = async url => {
    miniMaxUrls.push(url);
    return Response.json({ model_remains: [{ current_interval_remaining_percent: 73, remains_time: 10_000 }] });
  };
  try {
    const installed = await readMiniMax(false);
    assert.deepEqual(installed.rows.map(row => row.id), ['minimax-code']);
    assert.deepEqual(miniMaxUrls, [], 'Opening the quota page does not query vendors');
    const refreshed = await readMiniMax(true, 'minimax-code');
    assert.equal(refreshed.rows[0].readings[0].status, 'ready');
    assert.equal(refreshed.rows[0].readings[0].windows[0].remainingPercent, 73);
    miniMaxEntries = [...miniMaxEntries, { ...entry('minimax-code-cli'), extraArgs: ['--profile=other-account'] }];
    const profile = await readMiniMax(true, 'minimax-code');
    assert.equal(profile.rows[0].readings[0].status, 'manual');
    assert.deepEqual(miniMaxUrls, ['https://www.minimax.io/v1/token_plan/remains']);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousMiniMaxData === undefined) delete process.env.MINIMAX_DATA_DIR;
    else process.env.MINIMAX_DATA_DIR = previousMiniMaxData;
  }

  console.log('Harness inventory, quota decoding, account routing, official requests and desktop access policy passed');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
