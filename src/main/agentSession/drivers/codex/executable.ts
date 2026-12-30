/** Finds the user's Codex CLI for GUI turns and model discovery. */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'os';
import path from 'node:path';
import { findOnPath } from '../../../../shared/runtimePreflight';

export const CODEX_EXECUTABLE_SUCCESS_TTL_MS = 60_000;
export const CODEX_EXECUTABLE_FAILURE_TTL_MS = 10_000;
const MAX_CACHE_ENTRIES = 64;

export interface CodexExecutableDiscoveryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  home?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  /** Must accept executable files, not directories or npm shell shims. */
  isExecutable?: (file: string) => boolean;
  /**
   * Injected where/which results (absolute paths). Tests stub this so discovery
   * stays hermetic. Production only runs the OS lookup when isExecutable is also default.
   */
  lookupOnPath?: (command: string) => string[];
  /** Fixture for the Windows desktop's versioned per-user bin directory. */
  listDesktopVersions?: (root: string) => Array<{ name: string; mtimeMs: number }>;
  /** Explicit clock for deterministic TTL tests. */
  now?: () => number;
  /** Opt in/out of the process-wide discovery cache. */
  useCache?: boolean;
  /** Bypass reading and writing caches for this call. */
  bypassCache?: boolean;
  /**
   * When false, sync callers read the shared TTL cache and fast local candidates only,
   * never invoking blocking `where.exe`/`which` via `execFileSync`.
   */
  allowSyncPathLookup?: boolean;
}

export type CodexExecLookup = (
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; windowsHide?: boolean }
) => Promise<string>;

export interface CodexExecutableAsyncDiscoveryOptions
  extends Omit<CodexExecutableDiscoveryOptions, 'isExecutable' | 'lookupOnPath' | 'listDesktopVersions'> {
  isExecutable?: (file: string) => boolean | Promise<boolean>;
  lookupOnPath?: (command: string) => string[] | Promise<string[]>;
  listDesktopVersions?: (
    root: string
  ) => Array<{ name: string; mtimeMs: number }> | Promise<Array<{ name: string; mtimeMs: number }>>;
  /** Low-level async where/which runner override for hermetic cross-platform tests. */
  execLookup?: CodexExecLookup;
}

interface PathLookupCacheEntry {
  hits: string[];
  expiresAt: number;
}

interface ResolvedExecutableCacheEntry {
  executable: string | null;
  expiresAt: number;
}

let cacheGeneration = 0;
const pathLookupCache = new Map<string, PathLookupCacheEntry>();
const pathLookupInFlight = new Map<string, Promise<string[]>>();
const resolvedExecutableCache = new Map<string, ResolvedExecutableCacheEntry>();
const resolvedExecutableInFlight = new Map<string, Promise<string | null>>();

export function clearCodexExecutableCache(): void {
  cacheGeneration++;
  pathLookupCache.clear();
  pathLookupInFlight.clear();
  resolvedExecutableCache.clear();
  resolvedExecutableInFlight.clear();
}

function setBoundedCache<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function envValueForPlatform(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  key: string
): string | undefined {
  return env[key] ?? (platform === 'win32'
    ? Object.entries(env).find(([name]) => name.toUpperCase() === key)?.[1]
    : undefined);
}

function pathLookupCacheKey(command: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const pathEnv = envValueForPlatform(env, platform, 'PATH') ?? '';
  const pathExt = platform === 'win32' ? (envValueForPlatform(env, platform, 'PATHEXT') ?? '') : '';
  return `${command}\0${platform}\0${pathEnv}\0${pathExt}`;
}

function resolvedExecutableCacheKey(
  platform: NodeJS.Platform,
  arch: string,
  home: string,
  execPath: string,
  env: NodeJS.ProcessEnv
): string {
  const pathEnv = envValueForPlatform(env, platform, 'PATH') ?? '';
  const pathExt = platform === 'win32' ? (envValueForPlatform(env, platform, 'PATHEXT') ?? '') : '';
  const localAppData = platform === 'win32' ? (envValueForPlatform(env, platform, 'LOCALAPPDATA') ?? '') : '';
  const appData = platform === 'win32' ? (envValueForPlatform(env, platform, 'APPDATA') ?? '') : '';
  return `codex\0${platform}\0${arch}\0${home}\0${execPath}\0${pathEnv}\0${pathExt}\0${localAppData}\0${appData}`;
}

const WIN_SHIM_EXT = /\.(cmd|bat|ps1)$/i;

function isWindowsShim(file: string): boolean {
  return WIN_SHIM_EXT.test(file);
}

/**
 * PATH/where 可能先撞到 npm/安装器的 .cmd：spawn 不能直接运行，取同目录原生 exe，否则跳过。
 * 官方安装器无扩展名变体本身可 spawn 时原样返回。
 */
export function resolveCodexShimToNative(
  file: string,
  opts: {
    platform: NodeJS.Platform;
    join: (...parts: string[]) => string;
    dirname: (p: string) => string;
    isExecutable: (file: string) => boolean;
  }
): string | null {
  if (!isWindowsShim(file)) {
    return opts.isExecutable(file) ? file : null;
  }
  const sibling = opts.join(opts.dirname(file), 'codex.exe');
  if (opts.isExecutable(sibling)) return sibling;
  const stripped = file.replace(WIN_SHIM_EXT, '.exe');
  if (stripped !== file && opts.isExecutable(stripped)) return stripped;
  return null;
}

async function resolveCodexShimToNativeAsync(
  file: string,
  opts: {
    platform: NodeJS.Platform;
    join: (...parts: string[]) => string;
    dirname: (p: string) => string;
    isExecutable: (file: string) => Promise<boolean>;
  }
): Promise<string | null> {
  if (!isWindowsShim(file)) {
    return (await opts.isExecutable(file)) ? file : null;
  }
  const sibling = opts.join(opts.dirname(file), 'codex.exe');
  if (await opts.isExecutable(sibling)) return sibling;
  const stripped = file.replace(WIN_SHIM_EXT, '.exe');
  if (stripped !== file && (await opts.isExecutable(stripped))) return stripped;
  return null;
}

export function parseWhereWhichOutput(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => {
    if (!line) return false;
    return !/^info:/i.test(line);
  });
}

function defaultLookupOnPath(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  opts: { now?: () => number; bypassCache?: boolean } = {}
): string[] {
  const now = opts.now ?? Date.now;
  const cacheKey = pathLookupCacheKey(command, platform, env);
  if (!opts.bypassCache) {
    const cached = pathLookupCache.get(cacheKey);
    if (cached && now() < cached.expiresAt) return [...cached.hits];
  }
  let hits: string[];
  try {
    if (platform === 'win32') {
      const out = execFileSync('where.exe', [command], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      hits = parseWhereWhichOutput(String(out));
    } else {
      const out = execFileSync('which', ['-a', command], {
        encoding: 'utf8',
        timeout: 4000,
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      hits = parseWhereWhichOutput(String(out));
    }
  } catch {
    hits = [];
  }
  if (!opts.bypassCache) {
    const ttl = hits.length > 0 ? CODEX_EXECUTABLE_SUCCESS_TTL_MS : CODEX_EXECUTABLE_FAILURE_TTL_MS;
    setBoundedCache(pathLookupCache, cacheKey, { hits: [...hits], expiresAt: now() + ttl });
  }
  return hits;
}

function defaultExecLookup(
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; windowsHide?: boolean }
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        windowsHide: opts.windowsHide,
        timeout: opts.timeout,
        env: opts.env
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(String(stdout ?? ''));
      }
    );
  });
}

async function defaultLookupOnPathAsync(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  opts: { execLookup?: CodexExecLookup; now?: () => number; bypassCache?: boolean } = {}
): Promise<string[]> {
  const now = opts.now ?? Date.now;
  const cacheKey = pathLookupCacheKey(command, platform, env);
  if (!opts.bypassCache) {
    const cached = pathLookupCache.get(cacheKey);
    if (cached && now() < cached.expiresAt) return [...cached.hits];
    const inFlight = pathLookupInFlight.get(cacheKey);
    if (inFlight) return [...(await inFlight)];
  }
  const gen = cacheGeneration;
  const runner = opts.execLookup ?? defaultExecLookup;
  const run = (async (): Promise<string[]> => {
    let hits: string[];
    try {
      const out = platform === 'win32'
        ? await runner('where.exe', [command], { env, timeout: 4000, windowsHide: true })
        : await runner('which', ['-a', command], { env, timeout: 4000 });
      hits = parseWhereWhichOutput(String(out));
    } catch {
      hits = [];
    }
    if (!opts.bypassCache && gen === cacheGeneration) {
      const ttl = hits.length > 0 ? CODEX_EXECUTABLE_SUCCESS_TTL_MS : CODEX_EXECUTABLE_FAILURE_TTL_MS;
      setBoundedCache(pathLookupCache, cacheKey, { hits: [...hits], expiresAt: now() + ttl });
    }
    return hits;
  })();
  if (!opts.bypassCache) pathLookupInFlight.set(cacheKey, run);
  try {
    return [...(await run)];
  } finally {
    if (pathLookupInFlight.get(cacheKey) === run) pathLookupInFlight.delete(cacheKey);
  }
}

const desktopVersion = /^[a-f0-9]{8,64}$/i;

function workbenchBin(execPath: string, paths: typeof path.posix): string | undefined {
  for (let dir = paths.dirname(execPath); dir !== paths.dirname(dir); dir = paths.dirname(dir)) {
    const parent = paths.dirname(dir);
    if (paths.basename(dir).toLowerCase() === 'electron' && paths.basename(parent).toLowerCase() === 'node_modules') {
      return paths.join(parent, '.bin');
    }
  }
}

function listWindowsDesktopVersions(root: string): Array<{ name: string; mtimeMs: number }> {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
      if (!entry.isDirectory() || !desktopVersion.test(entry.name)) return [];
      try {
        return [{ name: entry.name, mtimeMs: fs.statSync(path.join(root, entry.name)).mtimeMs }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

async function listWindowsDesktopVersionsAsync(root: string): Promise<Array<{ name: string; mtimeMs: number }>> {
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    const versions: Array<{ name: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !desktopVersion.test(entry.name)) continue;
      try {
        const st = await fs.promises.stat(path.join(root, entry.name));
        versions.push({ name: entry.name, mtimeMs: st.mtimeMs });
      } catch {
        /* ignore unreadable entries */
      }
    }
    return versions;
  } catch {
    return [];
  }
}

async function findOnPathPrefixAsync(
  name: string,
  prefix: string,
  opts: {
    platform: NodeJS.Platform;
    pathExt?: string;
    join: (...parts: string[]) => string;
    exists: (file: string) => Promise<boolean>;
  }
): Promise<string | null> {
  const base = opts.join(prefix, name);
  const exts = opts.platform === 'win32'
    ? (opts.pathExt || '.exe;.cmd;.bat;.com').split(';').filter(Boolean)
    : [''];
  const candidates = opts.platform === 'win32' && !name.includes('.')
    ? exts.map((ext) => base + ext)
    : [base];
  for (const candidate of candidates) {
    if (await opts.exists(candidate)) return candidate;
  }
  return null;
}

function shouldUseResolvedCache(options: {
  isExecutable?: unknown;
  lookupOnPath?: unknown;
  listDesktopVersions?: unknown;
  useCache?: boolean;
  bypassCache?: boolean;
}): boolean {
  if (options.bypassCache) return false;
  if (options.useCache !== undefined) return options.useCache;
  return !options.isExecutable && !options.lookupOnPath && !options.listDesktopVersions;
}

function buildDiscoveryContext(options: {
  platform?: NodeJS.Platform;
  arch?: string;
  home?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const execPath = options.execPath ?? process.execPath;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const bundledBin = workbenchBin(execPath, paths);
  const pathKey = (dir: string) => platform === 'win32' ? paths.resolve(dir).toLowerCase() : paths.resolve(dir);
  const isWorkbenchBin = (dir: string) => bundledBin !== undefined && pathKey(dir) === pathKey(bundledBin);
  const executableName = platform === 'win32' ? 'codex.exe' : 'codex';
  const machine = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  const target = machine && (platform === 'win32' ? `${machine}-pc-windows-msvc`
    : platform === 'darwin' ? `${machine}-apple-darwin` : platform === 'linux' ? `${machine}-unknown-linux-musl` : null);
  const npmCandidates = (prefix: string): string[] => {
    if (!target) return [];
    const modules = paths.join(prefix, 'node_modules');
    const cli = paths.join(modules, '@openai', 'codex');
    const native = `codex-${platform}-${arch}`;
    return [cli, paths.join(cli, 'node_modules', '@openai', native), paths.join(modules, '@openai', native)]
      .flatMap(root => ['bin', 'codex'].map(directory => paths.join(root, 'vendor', target, directory, executableName)));
  };
  const envValue = (key: string) => envValueForPlatform(env, platform, key);
  const pathPrefixes = (envValue('PATH') ?? '').split(paths.delimiter)
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => !!dir && !isWorkbenchBin(dir));
  const localAppData = envValue('LOCALAPPDATA');
  const appData = envValue('APPDATA');
  const candidates = [paths.join(home, '.local', 'bin', executableName)];
  if (platform === 'win32' && localAppData) {
    for (const root of [
      paths.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
      paths.join(localAppData, 'OpenAI', 'Codex', 'bin')
    ]) {
      // Official installer: native .exe plus the extensionless variant the installer/docs mention.
      candidates.push(paths.join(root, executableName), paths.join(root, 'codex'));
    }
  }
  const prefixes = [...new Set([
    ...(appData ? [paths.join(appData, 'npm')] : []),
    ...pathPrefixes
  ])];
  for (const prefix of prefixes) candidates.push(...npmCandidates(prefix));

  return {
    platform,
    arch,
    env,
    home,
    execPath,
    paths,
    isWorkbenchBin,
    executableName,
    npmCandidates,
    envValue,
    pathPrefixes,
    localAppData,
    candidates,
    cacheKey: resolvedExecutableCacheKey(platform, arch, home, execPath, env)
  };
}

export function resolveUserCodexExecutable(options: CodexExecutableDiscoveryOptions = {}): string | null {
  const ctx = buildDiscoveryContext(options);
  const now = options.now ?? Date.now;
  const useCache = shouldUseResolvedCache(options);
  if (useCache) {
    const cached = resolvedExecutableCache.get(ctx.cacheKey);
    if (cached && now() < cached.expiresAt) return cached.executable;
  }

  const isExecutable = options.isExecutable ?? ((file: string) => {
    try {
      if (!fs.statSync(file).isFile()) return false;
      fs.accessSync(file, ctx.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return true;
    } catch { return false; }
  });
  const acceptPathHit = (file: string | null): string | null => {
    if (!file || ctx.isWorkbenchBin(ctx.paths.dirname(file))) return null;
    return resolveCodexShimToNative(file, {
      platform: ctx.platform,
      join: ctx.paths.join,
      dirname: ctx.paths.dirname,
      isExecutable
    });
  };

  const discover = (): string | null => {
    // Follow PATH in order, including npm's .cmd launcher. A launcher is never
    // spawned directly; resolve its sibling or colocated native vendor instead.
    // Otherwise an older Desktop installation could silently override the CLI
    // the user actually selected on PATH.
    for (const prefix of ctx.pathPrefixes) {
      const onPath = findOnPath([ctx.platform === 'win32' ? 'codex' : ctx.executableName], {
        platform: ctx.platform,
        pathEnv: prefix,
        ...(ctx.platform === 'win32' ? { pathExt: (ctx.envValue('PATHEXT') || '.exe;.cmd;.bat;.com').toLowerCase() } : {}),
        join: ctx.paths.join,
        exists: isExecutable
      });
      const fromPath = acceptPathHit(onPath);
      if (fromPath) return fromPath;
      if (ctx.platform === 'win32' && onPath && isWindowsShim(onPath)) {
        const vendor = ctx.npmCandidates(prefix).find(isExecutable);
        if (vendor) return vendor;
      }
    }
    for (const c of ctx.candidates) {
      if (isExecutable(c)) return c;
    }

    // Desktop launches do not necessarily inherit the user's interactive-shell PATH.
    if (ctx.platform === 'darwin') {
      for (const root of [ctx.paths.join(ctx.home, 'Applications'), '/Applications']) {
        for (const bundle of ['ChatGPT.app', 'Codex.app']) {
          const resources = ctx.paths.join(root, bundle, 'Contents', 'Resources');
          for (const executable of [
            ctx.paths.join(resources, 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex'),
            ctx.paths.join(resources, 'codex')
          ]) {
            if (isExecutable(executable)) return executable;
          }
        }
      }
    } else if (ctx.platform === 'win32' && ctx.localAppData) {
      const root = ctx.paths.join(ctx.localAppData, 'OpenAI', 'Codex', 'bin');
      const versions = (options.listDesktopVersions ?? (options.isExecutable ? () => [] : listWindowsDesktopVersions))(root)
        .filter(version => desktopVersion.test(version.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
      for (const version of versions) {
        const executable = ctx.paths.join(root, version.name, ctx.executableName);
        if (isExecutable(executable)) return executable;
      }
    }
    if (ctx.platform === 'darwin' || ctx.platform === 'linux') {
      const bins = ctx.platform === 'darwin' && ctx.arch === 'arm64' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
        : ['/usr/local/bin', '/usr/bin'];
      const executable = bins.map(bin => ctx.paths.join(bin, ctx.executableName)).find(isExecutable);
      if (executable) return executable;
    }

    // Last resort: OS where/which. Packaged Electron PATH is often stripped, so this
    // cannot replace the official-dir candidates; it only catches custom installs.
    // Tests that inject isExecutable stay hermetic unless they also inject lookupOnPath.
    const hits = options.lookupOnPath
      ? options.lookupOnPath('codex')
      : options.isExecutable || options.allowSyncPathLookup === false
        ? []
        : defaultLookupOnPath('codex', ctx.platform, ctx.env, { now, bypassCache: options.bypassCache });
    for (const hit of hits) {
      const resolved = acceptPathHit(hit);
      if (resolved) return resolved;
    }
    return null;
  };

  const resolved = discover();
  if (useCache && (resolved !== null || options.allowSyncPathLookup !== false || Boolean(options.lookupOnPath))) {
    const ttl = resolved ? CODEX_EXECUTABLE_SUCCESS_TTL_MS : CODEX_EXECUTABLE_FAILURE_TTL_MS;
    setBoundedCache(resolvedExecutableCache, ctx.cacheKey, { executable: resolved, expiresAt: now() + ttl });
  }
  return resolved;
}

export async function resolveUserCodexExecutableAsync(
  options: CodexExecutableAsyncDiscoveryOptions = {}
): Promise<string | null> {
  const ctx = buildDiscoveryContext(options);
  const now = options.now ?? Date.now;
  const useCache = shouldUseResolvedCache(options);
  if (useCache) {
    const cached = resolvedExecutableCache.get(ctx.cacheKey);
    if (cached && now() < cached.expiresAt) return cached.executable;
    const inFlight = resolvedExecutableInFlight.get(ctx.cacheKey);
    if (inFlight) return inFlight;
  }

  const gen = cacheGeneration;
  const memo = new Map<string, Promise<boolean>>();
  const checkRaw = options.isExecutable
    ? async (file: string) => Boolean(await options.isExecutable!(file))
    : async (file: string) => {
      try {
        const st = await fs.promises.stat(file);
        if (!st.isFile()) return false;
        await fs.promises.access(file, ctx.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    };
  const isExecutable = (file: string): Promise<boolean> => {
    const existing = memo.get(file);
    if (existing) return existing;
    const next = checkRaw(file);
    memo.set(file, next);
    return next;
  };
  const acceptPathHit = async (file: string | null): Promise<string | null> => {
    if (!file || ctx.isWorkbenchBin(ctx.paths.dirname(file))) return null;
    return resolveCodexShimToNativeAsync(file, {
      platform: ctx.platform,
      join: ctx.paths.join,
      dirname: ctx.paths.dirname,
      isExecutable
    });
  };

  const discover = async (): Promise<string | null> => {
    for (const prefix of ctx.pathPrefixes) {
      const onPath = await findOnPathPrefixAsync(ctx.platform === 'win32' ? 'codex' : ctx.executableName, prefix, {
        platform: ctx.platform,
        ...(ctx.platform === 'win32' ? { pathExt: (ctx.envValue('PATHEXT') || '.exe;.cmd;.bat;.com').toLowerCase() } : {}),
        join: ctx.paths.join,
        exists: isExecutable
      });
      const fromPath = await acceptPathHit(onPath);
      if (fromPath) return fromPath;
      if (ctx.platform === 'win32' && onPath && isWindowsShim(onPath)) {
        for (const candidate of ctx.npmCandidates(prefix)) {
          if (await isExecutable(candidate)) return candidate;
        }
      }
    }
    for (const candidate of ctx.candidates) {
      if (await isExecutable(candidate)) return candidate;
    }

    if (ctx.platform === 'darwin') {
      for (const root of [ctx.paths.join(ctx.home, 'Applications'), '/Applications']) {
        for (const bundle of ['ChatGPT.app', 'Codex.app']) {
          const resources = ctx.paths.join(root, bundle, 'Contents', 'Resources');
          for (const executable of [
            ctx.paths.join(resources, 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex'),
            ctx.paths.join(resources, 'codex')
          ]) {
            if (await isExecutable(executable)) return executable;
          }
        }
      }
    } else if (ctx.platform === 'win32' && ctx.localAppData) {
      const root = ctx.paths.join(ctx.localAppData, 'OpenAI', 'Codex', 'bin');
      const rawVersions = options.listDesktopVersions
        ? await options.listDesktopVersions(root)
        : options.isExecutable
          ? []
          : await listWindowsDesktopVersionsAsync(root);
      const versions = rawVersions
        .filter(version => desktopVersion.test(version.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
      for (const version of versions) {
        const executable = ctx.paths.join(root, version.name, ctx.executableName);
        if (await isExecutable(executable)) return executable;
      }
    }
    if (ctx.platform === 'darwin' || ctx.platform === 'linux') {
      const bins = ctx.platform === 'darwin' && ctx.arch === 'arm64' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
        : ['/usr/local/bin', '/usr/bin'];
      for (const bin of bins) {
        const executable = ctx.paths.join(bin, ctx.executableName);
        if (await isExecutable(executable)) return executable;
      }
    }

    const hits = options.lookupOnPath
      ? await options.lookupOnPath('codex')
      : options.execLookup
        ? await defaultLookupOnPathAsync('codex', ctx.platform, ctx.env, {
          execLookup: options.execLookup,
          now,
          bypassCache: options.bypassCache
        })
        : options.isExecutable
          ? []
          : await defaultLookupOnPathAsync('codex', ctx.platform, ctx.env, {
            now,
            bypassCache: options.bypassCache
          });
    for (const hit of hits) {
      const resolved = await acceptPathHit(hit);
      if (resolved) return resolved;
    }
    return null;
  };

  const pending = discover().then(resolved => {
    if (useCache && gen === cacheGeneration) {
      const ttl = resolved ? CODEX_EXECUTABLE_SUCCESS_TTL_MS : CODEX_EXECUTABLE_FAILURE_TTL_MS;
      setBoundedCache(resolvedExecutableCache, ctx.cacheKey, { executable: resolved, expiresAt: now() + ttl });
    }
    return resolved;
  });

  if (useCache) resolvedExecutableInFlight.set(ctx.cacheKey, pending);
  try {
    return await pending;
  } finally {
    if (resolvedExecutableInFlight.get(ctx.cacheKey) === pending) {
      resolvedExecutableInFlight.delete(ctx.cacheKey);
    }
  }
}

async function appIsPackaged(): Promise<boolean> {
  try {
    const electron = (await import('electron')) as { app?: { isPackaged?: boolean } };
    return electron.app?.isPackaged === true;
  } catch {
    return false;
  }
}

/**
 * dev 与打包版都只认明确发现的用户原生 CLI，找不到返回 ok:false。
 */
export async function resolveCodexExecutableAsync(
  options: CodexExecutableAsyncDiscoveryOptions & { packaged?: boolean } = {}
): Promise<{
  ok: boolean;
  executable?: string;
  packaged: boolean;
}> {
  const [packaged, exe] = await Promise.all([
    options.packaged !== undefined ? Promise.resolve(options.packaged) : appIsPackaged(),
    resolveUserCodexExecutableAsync(options)
  ]);
  if (exe) return { ok: true, executable: exe, packaged };
  return { ok: false, packaged };
}

/**
 * dev 与打包版都只认明确发现的用户原生 CLI，找不到返回 ok:false。
 */
export async function resolveCodexExecutable(
  options: CodexExecutableAsyncDiscoveryOptions & { packaged?: boolean } = {}
): Promise<{
  ok: boolean;
  executable?: string;
  packaged: boolean;
}> {
  return resolveCodexExecutableAsync(options);
}
