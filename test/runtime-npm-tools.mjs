import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-npm-tools-'));
const compile = createSharedCompiler(root, tmp);
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const load = entry => import(pathToFileURL(compile(entry)).href);
const { npmPlatform, npmCommand, npmConfigArgs, npmInstallArgs, npmLatestArgs, npmErrorCode, runNpm } = await load('main/runtime/npmPlatform.ts');
const { RuntimeNpmTools, compareNpmVersions, inspectNpmLocation } = await load('main/runtime/npmTools.ts');
const definition = { packageName: '@fixture/tool', commands: ['fixture-tool'] };
const id = 'product:fixture';

function fixture(system) {
  const windows = system === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const home = windows ? 'C:\\Users\\Fixture User' : '/home/Fixture User';
  const global = paths.join(home, 'Default npm');
  const other = paths.join(home, 'Other npm');
  const node = paths.join(home, 'Node Tools');
  const npm = paths.join(node, windows ? 'npm.cmd' : 'npm');
  const bin = prefix => windows ? prefix : paths.join(prefix, 'bin');
  const modules = prefix => paths.join(prefix, ...(windows ? [] : ['lib']), 'node_modules');
  const launcher = prefix => paths.join(bin(prefix), windows ? 'fixture-tool.cmd' : 'fixture-tool');
  const pathsEnv = { [windows ? 'Path' : 'PATH']: [node, '"' + bin(other) + '"', bin(global)].join(paths.delimiter) };
  const executables = new Set([npm]);
  const readable = new Map();
  const canonical = new Map();
  const directories = new Set();
  const files = {
    read: file => readable.get(file),
    realpath: file => canonical.get(file) ?? (executables.has(file) ? file : undefined),
    directory: file => directories.has(file),
    executable: file => executables.has(file)
  };
  const packageDir = prefix => paths.join(modules(prefix), definition.packageName);
  const install = (prefix, version, registerLauncher = true) => {
    const directory = packageDir(prefix);
    canonical.set(directory, directory);
    directories.add(directory);
    const target = paths.join(directory, 'cli.js');
    readable.set(paths.join(directory, 'package.json'), JSON.stringify({
      name: definition.packageName, version, bin: { 'fixture-tool': 'cli.js' }
    }));
    if (registerLauncher) {
      executables.add(launcher(prefix));
      if (windows) readable.set(launcher(prefix), '@node "%~dp0node_modules\\@fixture\\tool\\cli.js" %*');
      else canonical.set(launcher(prefix), target);
    }
  };
  const platform = () => npmPlatform(system, pathsEnv, home, files);
  return { home, platform, global, other, npm, executables, install, launcher, paths, pathsEnv, files, canonical, readable,
    directories, packageDir };
}

for (const system of ['win32', 'darwin', 'linux']) test(system + ' discovers the active package and updates its original prefix', async () => {
  const f = fixture(system);
  f.install(f.global, '0.9.0');
  f.install(f.other, '1.0.0-rc.2');
  const platform = f.platform();
  assert.equal(platform.executable, f.npm);
  assert.deepEqual(inspectNpmLocation(platform, definition, f.global), {
    installed: 'yes', installedVersion: '1.0.0-rc.2', location: { kind: 'global', path: f.other }, needsPath: false
  });
  const args = npmInstallArgs(definition.packageName, '1.0.0', f.other);
  const launch = npmCommand(platform, args);
  if (system === 'win32') {
    assert.equal(path.win32.basename(launch.command), 'cmd.exe');
    assert.deepEqual(launch.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
    assert.ok(launch.args[4].includes('"' + f.npm + '" install --global --prefix "' + f.other + '"'));
    assert.match(launch.args[4], /"@fixture\/tool@1\.0\.0"/);
    assert.equal(launch.windowsVerbatimArguments, true);
    assert.throws(() => npmCommand(platform, npmInstallArgs(definition.packageName, '1.0.0', 'C:\\Users\\%NAME%\\npm')),
      error => error.code === 'windowsPath');
  } else {
    assert.equal(launch.command, f.npm);
    assert.deepEqual(launch.args, [...args, '--color=false', '--no-update-notifier']);
    assert.deepEqual(npmCommand(platform, npmInstallArgs(definition.packageName, '1.0.0', "/path with ' $ &")).args[3], "/path with ' $ &");
  }
  const calls = [];
  const phases = [];
  let fail = true;
  const service = new RuntimeNpmTools({
    platform: f.platform, getDefinition: key => key === id ? definition : undefined, redact: text => text,
    run: async (_platform, argv, _signal, log) => {
      calls.push(argv);
      if (argv[0] === 'config') return 'prefix=' + f.global + '\r\noffline=false\r\n';
      if (argv[0] === 'view') return JSON.stringify({ version: '1.0.0', bin: { 'fixture-tool': 'cli.js' } });
      assert.deepEqual(argv, args);
      if (fail) throw new Error('npm error code EACCES\nnpm error permission denied');
      log('added package\n');
      f.install(f.other, '1.0.0');
      return '';
    }
  });
  const state = await service.read(id);
  assert.equal(state.status.action, 'update');
  assert.deepEqual(calls, [npmConfigArgs, npmLatestArgs(definition.packageName, f.other)]);
  const request = { id, action: 'update', version: '1.0.0', prefix: f.other };
  const wrongPrefix = await service.apply({ ...request, prefix: f.global }, () => {});
  assert.equal(wrongPrefix.operation.issue.code, 'changed');
  assert.equal(calls.some(call => call[0] === 'install'), false);
  const failed = await service.apply(request, () => {});
  assert.equal(failed.operation.issue.code, 'permission');
  assert.equal(failed.operation.issue.detail, 'npm error code EACCES\nnpm error permission denied');
  assert.equal(failed.status.installedVersion, '1.0.0-rc.2');
  fail = false;
  const updated = await service.apply(request, progress => phases.push(progress.operation.phase));
  assert.deepEqual(phases, ['checking', 'running', 'verifying', 'succeeded']);
  assert.equal(updated.operation.output, 'added package\n');
  assert.equal(updated.status.action, 'current');
  const installCount = calls.filter(call => call[0] === 'install').length;
  await assert.rejects(service.apply({ ...request, id: 'arbitrary-package' }, () => {}), /No registered npm distribution/);
  f.install(f.other, '1.0.1');
  const newer = await service.apply(request, () => {});
  assert.equal(newer.operation.phase, 'failed', 'a newer local installation must never be downgraded');
  assert.equal(newer.status.action, 'newer');
  assert.equal(newer.operation.issue.code, 'changed');
  f.install(f.other, '1.0.0');
  const stale = await service.apply(request, () => {});
  assert.equal(stale.operation.issue.code, 'changed');
  const refreshed = await service.read(id);
  assert.equal(refreshed.status.action, 'current');
  assert.equal(refreshed.operation, undefined, 'fresh detection must clear the stale-plan failure');
  assert.equal(calls.filter(call => call[0] === 'install').length, installCount);
});

for (const system of ['win32', 'darwin', 'linux']) test(system + ' retries an incomplete install at the same npm prefix', async () => {
  const f = fixture(system);
  const residual = f.packageDir(f.global);
  const output = "npm warn cleanup Failed to remove some directories\n" +
    "npm warn cleanup   code: 'EPERM', syscall: 'rmdir'\n" +
    'npm error code EINTEGRITY\nnpm error integrity checksum failed';
  let attempts = 0;
  const service = new RuntimeNpmTools({
    platform: f.platform, getDefinition: () => definition, redact: text => text,
    run: async (_platform, args, _signal, log) => {
      if (args[0] === 'config') return 'prefix=' + f.global + '\noffline=false';
      if (args[0] === 'view') return '{"version":"1.0.0","bin":{"fixture-tool":"cli.js"}}';
      assert.deepEqual(args, npmInstallArgs(definition.packageName, '1.0.0', f.global));
      if (++attempts === 1) {
        f.canonical.set(residual, residual);
        f.directories.add(residual);
        log(output);
        throw new Error(output);
      }
      f.install(f.global, '1.0.0');
      return '';
    }
  });
  const request = { id, action: 'install', version: '1.0.0', prefix: f.global };
  const failed = await service.apply(request, () => {});
  assert.equal(failed.operation.issue.code, 'command');
  assert.equal(failed.operation.output, output);
  assert.equal(failed.status.action, 'install');
  assert.equal((await service.read(id)).status.action, 'install');
  const retried = await service.apply(request, () => {});
  assert.equal(retried.operation.phase, 'succeeded');
  assert.equal(retried.status.installedVersion, '1.0.0');
});

test('retry leaves foreign launchers, linked directories, files and invalid package metadata protected', () => {
  const f = fixture('win32');
  const residual = f.packageDir(f.global);
  const status = () => inspectNpmLocation(f.platform(), definition, f.global);
  f.canonical.set(residual, residual);
  assert.throws(status, error => error.code === 'location', 'a regular file at the package path is not a residual directory');
  f.directories.add(residual);
  f.canonical.set(residual, f.paths.join(f.home, 'another checkout'));
  assert.throws(status, error => error.code === 'location', 'a linked scope cannot be adopted');
  f.canonical.set(residual, residual);
  const metadata = f.paths.join(residual, 'package.json');
  f.readable.set(metadata, '{"name":"other","version":"1.0.0"}');
  assert.throws(status, error => error.code === 'location');
  f.readable.delete(metadata);
  f.executables.add(f.launcher(f.global));
  assert.equal(status().localIssue.code, 'external');
  f.executables.delete(f.launcher(f.global));
  assert.throws(() => inspectNpmLocation(f.platform(), definition, f.other), error => error.code === 'location');
});

test('foreign, linked, ambiguous and off-PATH installs are identified without switching directories', () => {
  const f = fixture('darwin');
  f.install(f.global, '1.0.0');
  f.executables.add(f.launcher(f.other));
  assert.deepEqual(inspectNpmLocation(f.platform(), definition, f.global), {
    installed: 'yes', location: { kind: 'external', path: f.launcher(f.other) }, localIssue: { code: 'external' }
  });
  f.executables.delete(f.launcher(f.other));
  f.pathsEnv.PATH = f.paths.dirname(f.npm);
  assert.equal(inspectNpmLocation(f.platform(), definition, f.global).needsPath, true);
  const linkedDirectory = f.paths.join(f.global, 'lib/node_modules', definition.packageName);
  f.canonical.set(linkedDirectory, '/a/local/checkout');
  assert.equal(inspectNpmLocation(f.platform(), definition, f.global).localIssue.code, 'external');
  const multiple = fixture('linux');
  multiple.install(multiple.global, '1.0.0', false);
  multiple.install(multiple.other, '2.0.0', false);
  assert.equal(inspectNpmLocation(multiple.platform(), definition, multiple.global).localIssue.code, 'conflict');
});

test('Windows recognizes a hoisted npm platform executable beside the package that declares it', () => {
  const f = fixture('win32');
  f.install(f.other, '1.0.0');
  const modules = f.paths.join(f.other, 'node_modules');
  const metadata = f.paths.join(modules, definition.packageName, 'package.json');
  const native = f.paths.join(modules, '@fixture/tool-win32-x64', 'vendor', 'fixture-tool.exe');
  const resolved = { ...definition, resolved: [native] };
  f.executables.add(native);
  assert.equal(inspectNpmLocation(f.platform(), resolved, f.global).localIssue.code, 'conflict');
  const installed = JSON.parse(f.readable.get(metadata));
  installed.optionalDependencies = { '@fixture/tool-win32-x64': 'npm:@fixture/tool@1.0.0-win32-x64' };
  f.readable.set(metadata, JSON.stringify(installed));
  assert.equal(inspectNpmLocation(f.platform(), resolved, f.global).location.path, f.other);
  f.executables.delete(f.launcher(f.other));
  assert.equal(inspectNpmLocation(f.platform(), resolved, f.global).missingLauncher, true);
});

test('offline and invalid registry responses leave the detected version visible', async () => {
  const f = fixture('linux');
  f.install(f.other, '1.0.0');
  for (const failure of ['offline config', 'ENETUNREACH', 'malformed JSON', 'missing launcher']) {
    let lookups = 0;
    const service = new RuntimeNpmTools({
      platform: f.platform, getDefinition: () => definition, redact: text => text,
      run: async (_platform, args) => {
        if (args[0] === 'config') return 'prefix=' + f.global + '\noffline=' + (failure === 'offline config');
        lookups++;
        if (failure === 'ENETUNREACH') throw new Error('npm error code ENETUNREACH');
        return failure === 'malformed JSON' ? '{' : '{"version":"2.0.0","bin":{"other":"bin.js"}}';
      }
    });
    const { status } = await service.read(id);
    assert.equal(status.installedVersion, '1.0.0');
    assert.equal(status.action, undefined);
    assert.equal(status.latestIssue.code, ['offline config', 'ENETUNREACH'].includes(failure) ? 'offline' : 'registry');
    assert.equal(lookups, failure === 'offline config' ? 0 : 1);
  }
  f.executables.delete(f.npm);
  const withoutNpm = new RuntimeNpmTools({ platform: f.platform, getDefinition: () => definition, redact: text => text });
  const { status } = await withoutNpm.read(id);
  assert.equal(status.installedVersion, '1.0.0');
  assert.equal(status.latestIssue.code, 'npmMissing');
  await assert.rejects(runNpm(f.platform(), npmConfigArgs, new AbortController().signal), error => error.code === 'npmMissing');
});

test('a multiline npm prefix cannot silently become a different installation directory', async () => {
  const f = fixture('darwin');
  let registryReads = 0;
  const service = new RuntimeNpmTools({
    platform: f.platform, getDefinition: () => definition, redact: text => text,
    run: async (_platform, args) => {
      if (args[0] === 'config') return 'prefix=' + f.global + '\ncontinued\n' + 'offline=false\n';
      registryReads++;
      return '{"version":"1.0.0","bin":{"fixture-tool":"cli.js"}}';
    }
  });
  const { status } = await service.read(id);
  assert.equal(registryReads, 0, 'the partial prefix must not be used');
  assert.equal(status.action, undefined);
  assert.equal(status.latestIssue.code, 'location');
});

test('a failed verification or a concurrent attempt cannot report an installation as complete', async () => {
  const f = fixture('linux');
  let start, exit;
  const invoked = new Promise(resolve => { start = resolve; });
  const pending = new Promise(resolve => { exit = resolve; });
  const service = new RuntimeNpmTools({
    platform: f.platform, getDefinition: () => definition, redact: text => text.replaceAll('private-key', '[REDACTED]'),
    run: async (_platform, args, _signal, log) => {
      if (args[0] === 'config') return 'prefix=' + f.global + '\noffline=false';
      if (args[0] === 'view') return '{"version":"1.0.0","bin":{"fixture-tool":"cli.js"}}';
      start();
      log('npm raw private-');
      log('key\n');
      return pending;
    }
  });
  const request = { id, action: 'install', version: '1.0.0', prefix: f.global };
  const collected = [];
  const first = service.apply(request, event => collected.push(event));
  await invoked;
  assert.equal((await service.read(id)).operation.phase, 'running');
  assert.equal((await service.apply({ ...request, id: 'product:other' }, () => {})).operation.issue.code, 'busy');
  exit('');
  const result = await first;
  assert.equal(result.operation.phase, 'failed');
  assert.equal(result.operation.issue.code, 'verification');
  assert.equal(result.status.installed, 'no');
  assert.match(result.operation.output, /\[REDACTED\]/);
  assert.ok(collected.every(event => !event.operation.output.includes('private-key')));
});

test('semantic version ordering blocks downgrades including newer prereleases', () => {
  const versions = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.2', '1.0.0-alpha.10', '1.0.0-alpha.beta',
    '1.0.0-beta', '1.0.0', '1.0.1-rc.1', '1.0.1', '1.10.0', '2.0.0'];
  for (let i = 1; i < versions.length; i++) assert.ok(compareNpmVersions(versions[i - 1], versions[i]) < 0);
  assert.equal(compareNpmVersions('1.2.3+build.1', '1.2.3+build.2'), 0);
  for (const value of ['01.2.3', '1.2.3-01', '1.2.3;anything', 'latest']) {
    assert.throws(() => compareNpmVersions('1.0.0', value), /Invalid npm version/);
  }
  assert.equal(npmErrorCode(new Error('npm error code EPERM')), 'permission');
  assert.equal(npmErrorCode(new Error('npm error code EROFS')), 'permission');
  const cleanupWarning = "npm WARN cleanup Failed to remove some directories\nnpm WARN cleanup   code: 'EPERM'";
  assert.equal(npmErrorCode(new Error(cleanupWarning)), 'command');
  assert.equal(npmErrorCode(new Error(cleanupWarning + '\nnpm ERR! code EACCES')), 'permission');
  assert.equal(npmErrorCode(new Error(cleanupWarning + '\nnpm ERR! code ECONNRESET')), 'offline');
});
