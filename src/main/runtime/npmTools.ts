import { isNpmPackageName, type RuntimeNpmIssue, type RuntimeNpmOperation, type RuntimeNpmProgress,
  type RuntimeNpmRequest, type RuntimeNpmSnapshot, type RuntimeNpmStatus } from '../../shared/runtimeNpmTools';
import {
  npmConfigArgs, npmErrorCode, npmInstallArgs, npmLatestArgs, npmLogLimit, npmPlatform, NpmToolError, runNpm,
  type NpmPlatform, type RunNpm
} from './npmPlatform';

export interface RuntimeNpmDefinition {
  packageName: string;
  commands: readonly string[];
  /** Executables selected by the registered runtime outside ordinary PATH discovery. */
  resolved?: readonly string[];
}

function versionParts(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  const prerelease = match?.[4]?.split('.') ?? [];
  if (!match || prerelease.some(part => /^0\d+$/.test(part))) return undefined;
  return [...match.slice(1, 4), ...prerelease];
}

export function compareNpmVersions(a: string, b: string): number {
  const left = versionParts(a), right = versionParts(b);
  if (!left || !right) throw new Error('Invalid npm version');
  const numberOrder = (x: string, y: string): number => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0);
  for (let i = 0; i < 3; i++) {
    const order = numberOrder(left[i], right[i]);
    if (order) return order;
  }
  if (left.length === 3 || right.length === 3) return Number(left.length === 3) - Number(right.length === 3);
  for (let i = 3; i < Math.min(left.length, right.length); i++) {
    const x = left[i], y = right[i];
    if (x === y) continue;
    const xNumber = /^\d+$/.test(x), yNumber = /^\d+$/.test(y);
    if (xNumber && yNumber) return numberOrder(x, y);
    if (xNumber !== yNumber) return xNumber ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

type LocalStatus = Omit<RuntimeNpmStatus, 'latestVersion' | 'latestIssue' | 'action'>;
interface InstalledPackage {
  prefix: string;
  directory: string;
  linked: boolean;
  version: string;
  bins: Record<string, string>;
  platformPackages: string[];
}

function packageBins(bin: unknown, name: string): Record<string, string> {
  if (typeof bin === 'string') return { [name.split('/').at(-1)!]: bin };
  if (!bin || typeof bin !== 'object' || Array.isArray(bin)) return {};
  return Object.fromEntries(Object.entries(bin).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
}

function readMetadata(platform: NpmPlatform, root: string, name: string) {
  const file = platform.paths.join(root, 'package.json');
  const content = platform.files.read(file, 512_000);
  if (content === undefined) return undefined;
  const metadata = JSON.parse(content.replace(/^\uFEFF/, ''));
  if (metadata?.name !== name || !versionParts(metadata.version)) throw new NpmToolError('location', file);
  const platformPackages = Object.keys(metadata.optionalDependencies ?? {}).filter(dependency =>
    isNpmPackageName(dependency) && dependency.startsWith(name + '-' + platform.platform + '-'));
  return { version: metadata.version as string, bins: packageBins(metadata.bin, name), platformPackages };
}

function readInstalledPackage(platform: NpmPlatform, prefix: string, name: string, defaultPrefix?: string): InstalledPackage | undefined {
  const directory = platform.paths.join(platform.modulesDir(prefix), name);
  const metadata = readMetadata(platform, directory, name);
  const actual = platform.files.realpath(directory);
  if (!metadata && !actual) return undefined;
  const canonicalPrefix = platform.files.realpath(prefix) ?? prefix;
  const expected = platform.paths.join(platform.modulesDir(canonicalPrefix), name);
  const linked = !actual || platform.key(actual) !== platform.key(expected);
  if (!metadata) {
    // A failed npm install can leave a directory before package.json is written.
    // Let npm retry at its configured prefix; only npm should change that tree.
    if (defaultPrefix && platform.key(prefix) === platform.key(defaultPrefix) && !linked &&
        platform.files.directory(directory)) return undefined;
    throw new NpmToolError('location', directory);
  }
  return { prefix, directory, ...metadata, linked };
}

function commandName(platform: NpmPlatform, command: string): string {
  const filename = platform.paths.basename(command);
  return platform.windows ? filename.toLowerCase().replace(/\.(?:cmd|bat|exe|com)$/i, '') : filename;
}

function ownsProgram(platform: NpmPlatform, installed: InstalledPackage, program: string): boolean {
  if (installed.linked) return false;
  const real = platform.files.realpath(program);
  const root = platform.files.realpath(installed.directory);
  if (!real || !root) return false;
  if (platform.within(root, real)) return true;
  // npm can hoist a declared platform binary (e.g. Codex SDK's .exe) beside the
  // launcher package. The sibling must resolve inside this same global tree.
  const globalRoot = platform.files.realpath(platform.modulesDir(installed.prefix)) ?? platform.modulesDir(installed.prefix);
  if (installed.platformPackages.some(name => platform.within(platform.paths.join(globalRoot, name), real))) return true;
  if (!platform.windows || !/\.(?:cmd|bat)$/i.test(program) ||
      platform.key(platform.paths.dirname(program)) !== platform.key(platform.binDir(installed.prefix))) return false;
  const bin = installed.bins[commandName(platform, program)];
  if (!bin) return false;
  const target = platform.paths.resolve(installed.directory, bin);
  if (!platform.within(installed.directory, target)) return false;
  const relative = platform.paths.relative(installed.prefix, target).toLowerCase();
  return (platform.files.read(program, 16_000) ?? '').replaceAll('/', '\\').toLowerCase().split('"')
    .some(part => (part.startsWith('%dp0%\\') || part.startsWith('%~dp0\\') || part.startsWith('%~dp0')) &&
      part.replace(/^%(?:dp0%|~dp0)\\?/, '') === relative);
}

function prefixFromProgram(platform: NpmPlatform, program: string, name: string): string | undefined {
  const relativeRoot = platform.paths.relative(platform.paths.parse(program).root, program);
  const parts = relativeRoot.split(platform.paths.sep);
  const layout = [...(platform.windows ? [] : ['lib']), 'node_modules', ...name.split('/')];
  const index = parts.findIndex((_, i) => layout.every((part, j) => {
    const actual = parts[i + j];
    return platform.windows ? actual?.toLowerCase() === part : actual === part;
  }));
  return index < 0 ? undefined : platform.paths.join(platform.paths.parse(program).root, ...parts.slice(0, index));
}

export function inspectNpmLocation(platform: NpmPlatform, definition: RuntimeNpmDefinition, defaultPrefix?: string): LocalStatus {
  const { packageName, commands, resolved = [] } = definition;
  const bound = commands.filter(platform.isAbsolute);
  const names = commands.map(command => commandName(platform, command));
  const searchDirs = defaultPrefix ? [platform.binDir(defaultPrefix)] : [];
  const selected = bound.length ? bound.filter(platform.files.executable) : [
    platform.find(names) ?? platform.find(names, searchDirs),
    ...resolved
  ].filter((program): program is string => !!program && platform.isAbsolute(program) && platform.files.executable(program));
  const programs = platform.unique(selected);
  const candidates = [defaultPrefix, platform.configPrefix, ...programs.flatMap(program => [
    prefixFromProgram(platform, program, packageName), platform.prefixOfBin(platform.paths.dirname(program))
  ]),
    ...platform.prefixCandidates].filter((prefix): prefix is string => !!prefix && platform.isAbsolute(prefix));
  const canonical = new Set<string>();
  const installations = platform.unique(candidates).flatMap(prefix => {
    const installed = readInstalledPackage(platform, prefix, packageName, defaultPrefix);
    if (!installed) return [];
    const key = platform.key(platform.files.realpath(prefix) ?? prefix);
    if (canonical.has(key)) return [];
    canonical.add(key);
    return [installed];
  });

  const pathsByPackage = installations.map(installed => programs.filter(program => ownsProgram(platform, installed, program)));
  const used = installations.filter((_, index) => pathsByPackage[index].length > 0);
  const foreign = programs.find(program => !pathsByPackage.some(paths => paths.includes(program)));
  if (foreign) {
    const external = installations.find(item => platform.within(item.directory, foreign) ||
      platform.key(platform.binDir(item.prefix)) === platform.key(platform.paths.dirname(foreign)));
    return {
      installed: 'yes', ...(external?.linked ? { installedVersion: external.version } : {}),
      location: { kind: 'external', path: foreign }, localIssue: { code: used.length ? 'conflict' : 'external' }
    };
  }
  const matching = used.length ? used : installations;
  if (matching.length > 1) return {
    installed: 'yes', localIssue: { code: 'conflict', detail: matching.map(item => item.prefix).join('\n') }
  };
  const installed = matching[0] as InstalledPackage | undefined;
  if (installed?.linked) return {
    installed: 'yes', installedVersion: installed.version,
    location: { kind: 'external', path: installed.directory }, localIssue: { code: 'external' }
  };
  const target = installed?.prefix ?? defaultPrefix;
  const unbound = target && bound.find(program => !platform.files.executable(program) &&
      platform.key(platform.paths.dirname(program)) !== platform.key(platform.binDir(target)) &&
      (!installed || !platform.within(installed.directory, program)));
  if (unbound) {
    return { installed: installed ? 'yes' : 'no', installedVersion: installed?.version,
      location: { kind: 'external', path: unbound }, localIssue: { code: 'external' } };
  }
  const output: LocalStatus = installed ? { installed: 'yes', installedVersion: installed.version } : { installed: 'no' };
  if (!target) return output;
  const binDir = platform.binDir(target);
  const missingLauncher = installed && names.some(name => {
    const launcher = platform.find([name], [binDir]);
    return !launcher || !ownsProgram(platform, installed, launcher);
  });
  return { ...output, location: { kind: 'global', path: target }, needsPath: !platform.onPath(binDir),
    ...(missingLauncher ? { missingLauncher: true } : {}) };
}

function parseConfig(platform: NpmPlatform, output: string): { prefix: string; offline: boolean } {
  const config = /^prefix=([^\r\n]+)\r?\noffline=(true|false)\r?\n?$/.exec(output);
  if (!config || !platform.isAbsolute(config[1])) throw new NpmToolError('location', output.trim());
  return { prefix: platform.paths.normalize(config[1]), offline: config[2] === 'true' };
}

function parseLatest(platform: NpmPlatform, definition: RuntimeNpmDefinition, output: string): string {
  const data = JSON.parse(output);
  const bins = packageBins(data?.bin, definition.packageName);
  if (!versionParts(data?.version) || definition.commands.some(command => !Object.hasOwn(bins, commandName(platform, command)))) {
    throw new NpmToolError('registry', output.trim());
  }
  return data.version;
}

function withLatest(local: LocalStatus, latestVersion: string): RuntimeNpmStatus {
  const status: RuntimeNpmStatus = { ...local, latestVersion };
  if (local.localIssue || local.location?.kind !== 'global') return status;
  if (local.installed === 'no') return { ...status, action: 'install' };
  if (!local.installedVersion) return status;
  const order = compareNpmVersions(local.installedVersion, latestVersion);
  return { ...status, action: order < 0 ? 'update' : order === 0 ? 'current' : 'newer' };
}

interface NpmToolsOptions {
  getDefinition(id: string): RuntimeNpmDefinition | undefined;
  redact(text: string): string;
  platform?: () => NpmPlatform;
  run?: RunNpm;
}

/** Settings-only package operations, serialized because npm can change shared prefix state. */
export class RuntimeNpmTools {
  private readonly controller = new AbortController();
  private readonly run: RunNpm;
  private readonly platform: () => NpmPlatform;
  private active?: RuntimeNpmProgress;
  private readonly finished = new Map<string, RuntimeNpmOperation>();
  private cleanupFailure?: RuntimeNpmIssue;

  constructor(private readonly options: NpmToolsOptions) {
    this.platform = options.platform ?? npmPlatform;
    this.run = options.run ?? runNpm;
  }

  close(): void { this.controller.abort(); }

  private definition(id: unknown): RuntimeNpmDefinition {
    const definition = typeof id === 'string' && id.length <= 96 ? this.options.getDefinition(id) : undefined;
    if (!definition || !isNpmPackageName(definition.packageName) || !definition.commands.length) {
      throw new Error('No registered npm distribution for this runtime');
    }
    return definition;
  }

  private issue(error: unknown, fallback?: RuntimeNpmIssue['code']): RuntimeNpmIssue {
    const code = npmErrorCode(error);
    const detail = this.options.redact(error instanceof Error ? error.message : String(error));
    return { code: code === 'command' ? fallback ?? code : code, ...(detail ? { detail } : {}) };
  }

  private localStatus(platform: NpmPlatform, definition: RuntimeNpmDefinition, prefix?: string): LocalStatus {
    try { return inspectNpmLocation(platform, definition, prefix); }
    catch (error) { return { installed: 'unknown', localIssue: this.issue(error, 'location') }; }
  }

  private async probe(id: string, definition: RuntimeNpmDefinition, platform: NpmPlatform) {
    const signal = this.controller.signal;
    let prefix: string | undefined;
    let latestIssue: RuntimeNpmIssue | undefined;
    let latestVersion: string | undefined;
    try {
      const config = parseConfig(platform, await this.run(platform, npmConfigArgs, signal));
      prefix = config.prefix;
      if (config.offline) latestIssue = { code: 'offline' };
    } catch (error) { latestIssue = this.issue(error, 'location'); }
    let local = this.localStatus(platform, definition, prefix);
    if (!latestIssue && prefix) {
      const registryPrefix = local.location?.kind === 'global' ? local.location.path : prefix;
      try {
        latestVersion = parseLatest(platform, definition, await this.run(platform,
          npmLatestArgs(definition.packageName, registryPrefix), signal));
        // The network check can take several seconds. Re-read before offering or performing a write.
        const current = this.definition(id);
        if (current.packageName !== definition.packageName || current.commands.join('\0') !== definition.commands.join('\0')) {
          throw new NpmToolError('changed');
        }
        local = this.localStatus(platform, current, prefix);
        if (local.location?.kind === 'global' && platform.key(local.location.path) !== platform.key(registryPrefix)) {
          throw new NpmToolError('changed');
        }
      } catch (error) { latestIssue = this.issue(error, 'registry'); latestVersion = undefined; }
    }
    return { prefix, status: latestVersion ? withLatest(local, latestVersion) : { ...local, latestIssue } };
  }

  async read(id: string): Promise<RuntimeNpmSnapshot> {
    const definition = this.definition(id);
    if (this.active?.id === id) return this.active;
    const { status } = await this.probe(id, definition, this.platform());
    if (this.active?.id === id) return this.active;
    const operation = this.finished.get(id);
    if (operation?.issue?.code === 'changed') {
      this.finished.delete(id);
      return { status };
    }
    return { status, operation };
  }

  async apply(request: RuntimeNpmRequest, publish: (progress: RuntimeNpmProgress) => void): Promise<RuntimeNpmSnapshot> {
    const definition = this.definition(request?.id);
    const { id, action, prefix, version } = request;
    if ((action !== 'install' && action !== 'update') || typeof prefix !== 'string' || !versionParts(version)) {
      throw new Error('Invalid npm operation');
    }
    if (this.active?.id === id) return this.active;
    if (this.active || this.cleanupFailure) return {
      operation: { action, phase: 'failed', output: '', issue: this.cleanupFailure ?? { code: 'busy' } }
    };
    let operation: RuntimeNpmOperation = { action, phase: 'checking', output: '' };
    let status: RuntimeNpmStatus | undefined;
    const send = (): void => {
      const progress = { id, operation: { ...operation }, status };
      this.active = progress;
      publish(progress);
    };
    let pendingLog: ReturnType<typeof setTimeout> | undefined;
    let output = '';
    const flush = (complete = true): void => {
      clearTimeout(pendingLog);
      pendingLog = undefined;
      operation = { ...operation, output: this.options.redact(complete ? output : output.slice(0, output.lastIndexOf('\n') + 1)) };
      send();
    };
    const onLog = (text: string): void => {
      output = (output + text).slice(-npmLogLimit);
      // Redact the assembled output so credentials split across chunks are never streamed verbatim.
      pendingLog ??= setTimeout(() => flush(false), 100);
    };
    send();
    let attempted = false;
    let defaultPrefix: string | undefined;
    let platform: NpmPlatform | undefined;
    try {
      platform = this.platform();
      const probe = await this.probe(id, definition, platform);
      status = probe.status;
      defaultPrefix = probe.prefix;
      if (status.latestIssue || status.localIssue) throw new NpmToolError(
        (status.localIssue ?? status.latestIssue)!.code, (status.localIssue ?? status.latestIssue)!.detail);
      const location = status.location;
      if (status.action !== action || status.latestVersion !== version || location?.kind !== 'global' ||
          platform.key(location.path) !== platform.key(prefix) || !platform.isAbsolute(prefix)) throw new NpmToolError('changed');
      operation = { ...operation, phase: 'running' };
      send();
      attempted = true;
      await this.run(platform, npmInstallArgs(definition.packageName, version, location.path), this.controller.signal, onLog);
      operation = { ...operation, phase: 'verifying' };
      flush();
      status = withLatest(this.localStatus(platform, this.definition(id), defaultPrefix), version);
      if (status.action !== 'current' || status.installedVersion !== version || status.location?.kind !== 'global' ||
          platform.key(status.location.path) !== platform.key(location.path) || status.missingLauncher) {
        throw new NpmToolError('verification');
      }
      operation = { ...operation, phase: 'succeeded' };
    } catch (error) {
      const issue = this.issue(error);
      if (attempted && issue.code === 'cleanup') this.cleanupFailure = issue;
      if (attempted && platform && status?.latestVersion) {
        status = withLatest(this.localStatus(platform, this.options.getDefinition(id) ?? definition, defaultPrefix), status.latestVersion);
      }
      operation = { ...operation, phase: 'failed', issue };
    } finally {
      flush();
      this.active = undefined;
      this.finished.delete(id);
      this.finished.set(id, operation);
      if (this.finished.size > 32) this.finished.delete(this.finished.keys().next().value!);
    }
    return { status, operation };
  }
}
