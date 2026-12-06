import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'minimax-code-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const load = entry => import(pathToFileURL(compile(entry)).href);
const originalEnv = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, MCODE_INSTALL_DIR: process.env.MCODE_INSTALL_DIR };

try {
  const { miniMaxCodeDataDir, readMiniMaxCodeAccountQuota } = await load('main/usage/minimaxCodeQuota.ts');
  const { miniMaxCodeInstallDirectories, manifestLaunch } = await load('main/runtime/manifestLaunch.ts');
  const { RuntimeHost } = await load('main/runtime/host.ts');
  const { RuntimeAvailabilityReader } = await load('main/runtime/availability.ts');
  const { getAcpPresets, defaultAcpAgentId, resolveAcpLaunch } = await load('main/agentSession/drivers/acp/agents.ts');
  const { workerProducts } = await load('renderer/src/components/settings/workerCatalog.ts');
  const { extractCliToken } = await load('shared/runtimePreflight.ts');

  const windowsDataDir = 'C:\\Users\\Fixture\\.minimax';
  const windowsProject = 'C:\\some project';
  const windowsHome = 'C:\\Users\\Fixture';
  assert.equal(miniMaxCodeDataDir(windowsProject, windowsHome, {}, 'win32'), windowsDataDir);
  assert.equal(miniMaxCodeDataDir(windowsProject, windowsHome, { MINIMAX_DATA_DIR: 'profile' }, 'win32'), `${windowsProject}\\profile`);
  assert.equal(miniMaxCodeDataDir(windowsProject, windowsHome, { MINIMAX_DATA_DIR: ' D:\\minimax ', MAVIS_DATA_DIR: 'other' }, 'win32'), 'D:\\minimax');
  assert.equal(miniMaxCodeDataDir('/project', '/home/fixture', { MAVIS_DATA_DIR: 'profiles' }, 'linux'), '/project/profiles');
  assert.equal(miniMaxCodeDataDir('/project', '/Users/fixture', { __MAVIS_RUNTIME_PROFILE: 'ignored' }, 'darwin'), '/Users/fixture/.minimax');
  assert.equal(miniMaxCodeDataDir('/project', '/Users/fixture', { __MAVIS_ALLOW_LEGACY_RUNTIME_ENV: '1', __MAVIS_RUNTIME_PROFILE: 'other' }, 'darwin'), '/Users/fixture/.minimax-other');
  assert.equal(miniMaxCodeDataDir('/project', '/Users/fixture', { __MAVIS_ALLOW_LEGACY_RUNTIME_ENV: '1', __MAVIS_RUNTIME_PROFILE: '../other' }, 'darwin'), undefined);

  assert.deepEqual(miniMaxCodeInstallDirectories('win32', windowsHome, 'D:\\Agent Tools'), ['D:\\Agent Tools', `${windowsHome}\\.minimax-code`]);
  assert.deepEqual(miniMaxCodeInstallDirectories('darwin', '/Users/fixture', '/opt/mcode'), ['/opt/mcode/bin', '/Users/fixture/.minimax-code/bin']);
  assert.deepEqual(miniMaxCodeInstallDirectories('linux', '/home/fixture'), ['/home/fixture/.minimax-code/bin']);
  const windowsShim = 'D:\\Agent Tools\\mcode.cmd';
  const windowsLaunch = manifestLaunch(windowsShim, ['acp'], 'win32');
  assert.equal(path.win32.basename(windowsLaunch.command), 'cmd.exe');
  assert.deepEqual(windowsLaunch.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
  assert.match(windowsLaunch.args[4], /"D:\\Agent Tools\\mcode\.cmd" acp$/);
  assert.equal(windowsLaunch.windowsVerbatimArguments, true);
  assert.throws(() => manifestLaunch('C:\\%mydir%\\mcode.cmd', ['acp'], 'win32'), /cannot safely pass/);

  const install = path.join(tmp, 'MiniMax install');
  const bin = process.platform === 'win32' ? install : path.join(install, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const executable = path.join(bin, process.platform === 'win32' ? 'mcode.cmd' : 'mcode');
  fs.writeFileSync(executable, '', { mode: 0o755 });
  process.env.PATH = path.join(tmp, 'empty-path');
  process.env.PATHEXT = '.PS1';
  process.env.MCODE_INSTALL_DIR = install;
  const userDataDir = path.join(tmp, 'userdata');
  const builtinsDir = path.join(root, 'src/main/runtime/builtins');
  const host = new RuntimeHost({ userDataDir, builtinsDir });
  await host.ensureSeeded();
  const terminal = host.get('minimax-code-cli');
  assert.deepEqual(terminal.manifest.terminal, { command: 'mcode', args: [] });
  const start = await host.resolveLaunch(terminal.id, 'start', 'fixture', tmp, ['--mode', 'lightweight']);
  const samePath = (actual, expected) => process.platform === 'win32'
    ? assert.equal(actual?.toLowerCase(), expected.toLowerCase()) : assert.equal(actual, expected);
  samePath(extractCliToken(start), executable);
  assert.match(start.args.at(-1), /lightweight$/);
  assert.deepEqual(await host.checkTerminalResume(terminal.id, tmp, 'fixture'), { status: 'unsupported' });

  const presets = getAcpPresets(userDataDir);
  const preset = presets.find(item => item.id === 'minimax-code');
  assert.deepEqual(preset.commands, ['mcode']);
  assert.deepEqual(preset.args, ['acp']);
  samePath(resolveAcpLaunch(preset.id, undefined, presets).executable, executable);
  assert.match(resolveAcpLaunch(preset.id, undefined, [{ ...preset, commands: ['fixture-no-mcode'] }]).error, /Cannot find MiniMax Code/);
  assert.equal(defaultAcpAgentId(undefined, [preset]), 'opencode');
  assert.equal(defaultAcpAgentId(preset.id, presets), preset.id);
  const config = { get: () => ({}) };
  const availability = await new RuntimeAvailabilityReader({ runtimes: host, config, agentSessions: null }, { presets: () => [] }).read();
  assert.equal(availability.cliPrograms[terminal.id].status, 'found', 'native installer fallback survives catalog availability scan');
  const products = workerProducts(host.list(), config.get(), availability).filter(item => item.terminal?.id === terminal.id);
  assert.equal(products.length, 1, 'settings shows a single product with ACP and terminal entry points');
  assert.equal(products[0].acpPresetId, preset.id);
  assert.equal(products[0].mine, true);

  const home = path.join(tmp, 'home');
  const dataDir = path.join(home, '.minimax');
  const configPath = path.join(dataDir, 'config.yaml');
  fs.mkdirSync(dataDir, { recursive: true });
  const signal = new AbortController().signal;
  const planKey = 'sk-cp-fixture-only';
  const chinaUrl = 'https://www.minimax.cn/v1/token_plan/remains';
  const globalUrl = 'https://www.minimax.io/v1/token_plan/remains';
  const windows = [{ period: 'five-hour', remainingPercent: 0 }, { period: 'week', remainingPercent: 50 }];
  const fixture = { base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general', current_interval_remaining_percent: 0,
    current_weekly_total_count: 100, current_weekly_usage_count: 50 }] };
  const selected = (properties = '') => `minimaxModelSource: minimax_api_key\n${properties}minimax_api:\n  apiKey: ${planKey}\n`;
  const configure = value => fs.writeFileSync(configPath, value);
  let requested = [];
  const request = async (url, options) => {
    requested.push([url, options]);
    return Response.json(fixture);
  };
  const read = options => readMiniMaxCodeAccountQuota(tmp, signal, { home, env: {}, request, ...options });
  const status = async (expected, options) => {
    requested = [];
    assert.deepEqual(await read(options), { status: expected });
    assert.deepEqual(requested, []);
  };
  const quota = async (expectedUrl, options) => {
    requested = [];
    const result = await read(options);
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.windows.map(({ period, remainingPercent }) => ({ period, remainingPercent })), windows);
    assert.deepEqual(requested, [[expectedUrl, { signal, redirect: 'error', headers: { Authorization: `Bearer ${planKey}`, Accept: 'application/json' } }]]);
  };

  await status('manual');
  configure(`minimaxModelSource: token_plan\nminimax_api:\n  apiKey: ${planKey}\n`);
  await status('manual', { env: { MCODE_PROVIDER_API_KEY: planKey } });
  configure(selected('defaultModel: custom_provider:relay/MiniMax-M3\n'));
  await status('other-route');
  configure(`${selected()}  baseURL: https://api.minimax.io.example.net/anthropic\n`);
  await status('other-route');
  configure(`${selected()}  baseURL: https://api.minimax.io/anthropic?proxy=1\n`);
  await status('other-route');
  configure(selected().replace(planKey, 'sk-pay-as-you-go-fixture'));
  await status('other-route');
  configure(selected().replace(planKey, '${FIXTURE_MINIMAX_KEY}'));
  await status('not-configured', { env: { MCODE_PROVIDER_API_KEY: planKey } });
  await quota(globalUrl, { env: { FIXTURE_MINIMAX_KEY: planKey, MAVIS_REGION: 'en' } });

  configure(selected('defaultModel: minimax/MiniMax-M3\n'));
  await quota(chinaUrl);
  configure(selected('defaultModel: MiniMax-M3\n'));
  await quota(chinaUrl);
  fs.mkdirSync(path.join(dataDir, 'preferences'));
  fs.writeFileSync(path.join(dataDir, 'preferences', 'mcode-region.json'), JSON.stringify({ version: 1, regions: { prod: 'en' } }));
  await quota(globalUrl);
  await quota(chinaUrl, { env: { MAVIS_REGION: 'cn' } });
  configure(`${selected('defaultModel: minimax_api/MiniMax-M3\n')}  baseURL: https://api.minimax.cn/anthropic\n`);
  await quota(chinaUrl);
  configure(`${selected()}  baseURL: https://api.minimaxi.com/anthropic\n`);
  await quota(chinaUrl);
  configure(`${selected()}  baseURL: https://api.minimax.io/anthropic\n`);
  await quota(globalUrl, { env: { MAVIS_REGION: 'cn' } });
  await quota(globalUrl, { terminalArgs: ['--mode', 'lightweight'] });
  for (const terminalArgs of [['--profile', 'other'], ['--data-dir=other'], ['--region', 'global'], ['--model=other/m'], ['-mother/m']]) {
    await status('manual', { terminalArgs });
  }

  const profile = path.join(home, '.minimax-work');
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, 'config.yaml'), selected());
  configure('minimaxModelSource: token_plan\n');
  await quota(chinaUrl, { env: { __MAVIS_ALLOW_LEGACY_RUNTIME_ENV: '1', __MAVIS_RUNTIME_PROFILE: 'work' } });
  await quota(chinaUrl, { env: { MINIMAX_DATA_DIR: path.relative(tmp, profile) } });

  configure(selected());
  for (const [code, expected] of [[401, 'sign-in'], [403, 'sign-in'], [429, 'rate-limited'], [503, 'failed'], [302, 'failed']]) {
    assert.deepEqual(await read({ request: async () => new Response(null, { status: code }) }), { status: expected });
  }
  assert.deepEqual(await read({ request: async () => { throw new Error(`redirected ${planKey}`); } }), { status: 'failed' });
  assert.deepEqual(await read({ request: async () => new Response('x'.repeat(256 * 1024 + 1)) }), { status: 'failed' });
  assert.deepEqual(await readMiniMaxCodeAccountQuota(tmp, AbortSignal.abort(), { home, env: {}, request }), { status: 'failed' });
  configure('minimaxModelSource: [\n');
  await status('failed');
  configure('x'.repeat(256 * 1024 + 1));
  await status('failed');
  fs.unlinkSync(configPath);
  fs.mkdirSync(configPath);
  await status('failed');

  console.log('ok: MiniMax Code ACP/PTY discovery, model source, regional quota, cross-platform paths and error handling');
} finally {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
