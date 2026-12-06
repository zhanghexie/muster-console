import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { coreQuotaEndpoint, record, requestCoreQuota, type QuotaResult } from './quotaSources';

interface MiniMaxCodeQuotaOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  request?: typeof fetch;
  terminalArgs?: readonly string[];
}

type MiniMaxRegion = 'cn' | 'en';
const PLAN_ENDPOINT: Record<MiniMaxRegion, string> = {
  cn: 'https://www.minimax.cn/v1/token_plan/remains',
  en: 'https://www.minimax.io/v1/token_plan/remains'
};
const MAX_CONFIG_BYTES = 256 * 1024;

export function miniMaxCodeDataDir(cwd: string, home: string, env: NodeJS.ProcessEnv, platform = process.platform): string | undefined {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const override = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  if (override) return paths.resolve(cwd, override);
  const profile = env.__MAVIS_ALLOW_LEGACY_RUNTIME_ENV === '1' ? env.__MAVIS_RUNTIME_PROFILE : undefined;
  if (profile && !/^[\w.-]{1,80}$/.test(profile)) return;
  return paths.join(home, profile ? `.minimax-${profile}` : '.minimax');
}

async function readLocalConfig(file: string): Promise<string | undefined> {
  try {
    const before = await lstat(file);
    if (!before.isFile()) throw new Error('Expected a regular MiniMax Code configuration file');
    const noFollow = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0);
    const handle = await open(file, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_CONFIG_BYTES) {
        throw new Error('Invalid MiniMax Code configuration file');
      }
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) return buffer.toString('utf8', 0, size);
        size += bytesRead;
      }
      throw new Error('MiniMax Code configuration changed while reading');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

async function configuredRegion(dataDir: string, env: NodeJS.ProcessEnv): Promise<MiniMaxRegion | undefined> {
  if (env.MAVIS_REGION === 'cn' || env.MAVIS_REGION === 'en') return env.MAVIS_REGION;
  const raw = await readLocalConfig(path.join(dataDir, 'preferences', 'mcode-region.json'));
  if (raw === undefined) return 'cn';
  const preference = record(JSON.parse(raw));
  const region = record(preference.regions).prod;
  return preference.version === 1 && (region === 'cn' || region === 'en') ? region : undefined;
}

function hasTerminalAccountOverride(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (/^--(?:profile|data-dir|config|region|env|provider|model|lane)(?:=|$)|^-m(?:[^-]|$)/.test(arg)) return true;
  }
  return false;
}

/** Use only the active, first-party API Key route. Native sign-in can be checked at /status. */
export async function readMiniMaxCodeAccountQuota(cwd: string, signal: AbortSignal, options: MiniMaxCodeQuotaOptions = {}): Promise<QuotaResult> {
  const { home = os.homedir(), env = process.env, request = fetch, terminalArgs = [] } = options;
  if (signal.aborted) return { status: 'failed' };
  if (hasTerminalAccountOverride(terminalArgs)) return { status: 'manual' };
  const dataDir = miniMaxCodeDataDir(cwd, home, env);
  if (!dataDir) return { status: 'manual' };
  try {
    const raw = await readLocalConfig(path.join(dataDir, 'config.yaml'));
    if (raw === undefined) return { status: 'manual' };
    const document = parseDocument(raw);
    if (document.errors.length) return { status: 'failed' };
    const config = record(document.toJS({ maxAliasCount: 20 }));
    const model = typeof config.defaultModel === 'string' ? config.defaultModel.trim() : '';
    // The builtin `minimax/<model>` switches billing through minimaxModelSource as well.
    if (model && !/^minimax(?:_api)?\//.test(model) && !/^MiniMax(?:[-_.][\w.-]+)?$/i.test(model)) {
      return { status: 'other-route' };
    }
    if (config.minimaxModelSource !== 'minimax_api_key') return { status: 'manual' };
    const provider = record(config.minimax_api);
    const configuredKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
    const reference = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(configuredKey)?.[1];
    const key = reference ? env[reference]?.trim() : configuredKey;
    if (!key) return { status: 'not-configured' };
    if (!/^sk-cp-[\w.~/+-]+=*$/.test(key)) return { status: 'other-route' };

    const baseUrl = provider.baseURL;
    let region: MiniMaxRegion | undefined;
    if (typeof baseUrl === 'string' && baseUrl.trim()) {
      const endpoint = coreQuotaEndpoint(baseUrl.trim());
      if (endpoint?.source !== 'minimax') return { status: 'other-route' };
      region = endpoint.url === PLAN_ENDPOINT.en ? 'en' : 'cn';
    } else {
      if (baseUrl != null && typeof baseUrl !== 'string') return { status: 'failed' };
      region = await configuredRegion(dataDir, env);
    }
    if (!region) return { status: 'manual' };
    return await requestCoreQuota({ source: 'minimax', url: PLAN_ENDPOINT[region] }, key, signal, request);
  } catch {
    return { status: 'failed' };
  }
}
