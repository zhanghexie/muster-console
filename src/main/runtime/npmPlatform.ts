import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { findOnPath } from '../../shared/runtimePreflight';
import type { RuntimeNpmIssueCode } from '../../shared/runtimeNpmTools';
import { spawnOwnedProcess } from '../agentSession/process/owner';
import { boundedAcpRequest } from '../agentSession/processReclamation';
import { manifestLaunch } from './manifestLaunch';

export class NpmToolError extends Error {
  constructor(readonly code: RuntimeNpmIssueCode, detail?: string) {
    super(detail ?? '');
  }
}

export function isMissingFile(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '');
}

function readFile(file: string, limit: number): string | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > limit) throw new NpmToolError('location', file);
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export interface NpmFiles {
  read: typeof readFile;
  realpath(file: string): string | undefined;
  directory(file: string): boolean;
  executable(file: string): boolean;
}

export function npmPlatform(platform = process.platform, env = process.env, home = os.homedir(), files?: NpmFiles) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const envValue = (name: string): string | undefined => env[name] ?? (windows
    ? Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] : undefined);
  const isAbsolute = (file: string): boolean => paths.isAbsolute(file) && (!windows || paths.parse(file).root.length > 1);
  const key = (file: string): string => {
    const normalized = paths.resolve(file);
    return windows ? normalized.toLowerCase() : normalized;
  };
  const prefixOfBin = (dir: string): string | undefined =>
    windows ? dir : paths.basename(dir) === 'bin' ? paths.dirname(dir) : undefined;
  const within = (directory: string, file: string): boolean => {
    const relative = paths.relative(key(directory), key(file));
    return relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative);
  };
  const unique = (dirs: string[]): string[] => [...new Map(dirs.map(dir => [key(dir), dir])).values()];
  const fsAccess: NpmFiles = files ?? {
    read: readFile,
    realpath(file) {
      try { return fs.realpathSync(file); }
      catch (error) { if (!isMissingFile(error)) throw error; return undefined; }
    },
    directory: file => fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === true,
    executable(file) {
      try {
        if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
        if (!windows) fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch (error) {
        if (isMissingFile(error) || (error as NodeJS.ErrnoException).code === 'EACCES') return false;
        throw error;
      }
    }
  };

  const pathDirs = (envValue('PATH') ?? '').split(paths.delimiter)
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(isAbsolute);
  // Electron in development inherits npm's project .bin folders. They neither
  // select the user's npm executable nor prove a user runtime is installed.
  const userPathDirs = pathDirs.filter(dir => !/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir));
  const npmDir = envValue('APPDATA') && paths.join(envValue('APPDATA')!, 'npm');
  const systemNode = envValue('ProgramFiles') && paths.join(envValue('ProgramFiles')!, 'nodejs');
  const programBins = unique([...userPathDirs, ...(windows ? [npmDir, paths.join(home, '.local', 'bin')]
    : [paths.join(home, '.npm-global', 'bin'), paths.join(home, '.local', 'bin'), '/usr/local/bin',
      ...(platform === 'darwin' ? ['/opt/homebrew/bin'] : ['/home/linuxbrew/.linuxbrew/bin']), '/usr/bin'])]
    .filter((dir): dir is string => !!dir && isAbsolute(dir)));
  const find = (names: readonly string[], dirs = programBins, npm = false): string | null => findOnPath(names, {
    platform, pathEnv: dirs.join(paths.delimiter), join: paths.join, exists: fsAccess.executable,
    pathExt: windows ? (npm ? '.exe;.cmd;.bat' : (envValue('PATHEXT') || '.exe;.cmd;.bat;.com').toLowerCase()) : ''
  });
  const executable = find(['npm'], unique([...programBins, ...(windows && systemNode && isAbsolute(systemNode) ? [systemNode] : [])]), true);
  const childEnv = { ...env };
  const pathKey = Object.keys(childEnv).find(name => windows && name.toLowerCase() === 'path') ?? 'PATH';
  childEnv[pathKey] = unique(executable ? [paths.dirname(executable), ...userPathDirs] : userPathDirs).join(paths.delimiter);

  return {
    platform, windows, home, paths, files: fsAccess, executable, childEnv, isAbsolute, key, within, find, unique,
    configPrefix: envValue('npm_config_prefix') ?? envValue('NPM_CONFIG_PREFIX'),
    prefixCandidates: programBins.map(prefixOfBin).filter((prefix): prefix is string => !!prefix),
    prefixOfBin,
    onPath: (dir: string): boolean => userPathDirs.some(entry => key(entry) === key(dir)),
    binDir: (prefix: string): string => windows ? prefix : paths.join(prefix, 'bin'),
    modulesDir: (prefix: string): string => windows ? paths.join(prefix, 'node_modules') : paths.join(prefix, 'lib', 'node_modules')
  };
}

export type NpmPlatform = ReturnType<typeof npmPlatform>;
export const npmConfigArgs = ['config', 'get', 'prefix', 'offline', '--global'];
export const npmLatestArgs = (name: string, prefix: string): string[] =>
  ['view', String(name) + '@latest', 'version', 'bin', '--json', '--global', '--prefix', prefix, '--prefer-online',
    '--prefer-offline=false', '--fetch-retries=0', '--fetch-timeout=8000'];
export const npmInstallArgs = (name: string, version: string, prefix: string): string[] =>
  ['install', '--global', '--prefix', prefix, '--foreground-scripts', '--no-audit', '--no-fund', name + '@' + version];

export function npmCommand(platform: NpmPlatform, args: string[]) {
  if (!platform.executable) throw new NpmToolError('npmMissing');
  try {
    return manifestLaunch(platform.executable, [...args, '--color=false', '--no-update-notifier'], platform.platform);
  } catch (error) {
    throw new NpmToolError('windowsPath', (error as Error).message);
  }
}

export const npmLogLimit = 24_000;

export function npmErrorCode(error: unknown): RuntimeNpmIssueCode {
  if (error instanceof NpmToolError) return error.code;
  const detail = error instanceof Error ? error.message : String(error);
  // npm can emit cleanup warnings while rolling back an unrelated fatal error.
  const fatalCode = /^npm (?:error|ERR!) code (\S+)/im.exec(detail)?.[1];
  const fatalLines = detail.match(/^npm (?:error|ERR!) .*/gim);
  const cause = fatalCode ?? fatalLines?.join('\n') ?? (/^npm warn\b/im.test(detail) ? '' : detail);
  if (/\b(?:EACCES|EPERM|EROFS)\b/i.test(cause)) return 'permission';
  if (/\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTCACHED)\b/i.test(cause)) return 'offline';
  return 'command';
}

export type RunNpm = (platform: NpmPlatform, args: string[], signal: AbortSignal, output?: (text: string) => void) => Promise<string>;

const runNpmProcess: RunNpm = async (platform, args, signal, report) => {
  signal.throwIfAborted();
  const launch = npmCommand(platform, args);
  const owner = spawnOwnedProcess<ChildProcessByStdio<null, Readable, Readable>>({
    command: launch.command, args: launch.args,
    spawnOptions: { cwd: platform.home, env: platform.childEnv, windowsVerbatimArguments: launch.windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe'] },
    windows: { kind: 'taskkill' }, monitor: { businessLabel: 'npm' }
  });
  const { child } = owner;
  let stdout = '', output = '';
  const append = (text: string): void => {
    output = (output + text).slice(-npmLogLimit);
    report?.(text);
  };
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    stdout = (stdout + text).slice(-npmLogLimit);
    append(text);
  });
  child.stderr.setEncoding('utf8').on('data', append);
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  let code: number | null;
  try {
    code = await boundedAcpRequest(closed, report ? 300_000 : 12_000, 'npm', signal);
  } catch (error) {
    if (child.pid) {
      try { await owner.reclaim(); }
      catch (cleanup) { throw new NpmToolError('cleanup', [output.trim(), (error as Error).message, (cleanup as Error).message].filter(Boolean).join('\n')); }
    }
    throw error;
  }
  if (code !== 0) throw new Error(output.trim() || (await owner.exited).error?.message || 'npm exited with code ' + code);
  return stdout;
};

export const runNpm: RunNpm = async (platform, args, signal, report) => {
  if (args[0] !== 'view') return runNpmProcess(platform, args, signal, report);
  // npm can return stale cached data when revalidation fails, including with --prefer-online.
  // A fresh cache keeps a registry outage distinguishable from an up-to-date installation.
  const cache = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'muster-npm-view-'));
  try { return await runNpmProcess(platform, [...args, '--cache', cache], signal, report); }
  finally { await fs.promises.rm(cache, { recursive: true, force: true, maxRetries: 2 }); }
};
