import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HARNESS_CATALOG } from '../../src/shared/harnessCatalog';

const requireNode = createRequire(__filename);
const root = path.resolve(__dirname, '../..');
const npmPackage = '@google/gemini-cli';
const windows = process.platform === 'win32';
const binDir = (prefix: string): string => windows ? prefix : path.join(prefix, 'bin');
const shellQuote = (text: string): string => "'" + text.replaceAll("'", "'\\''") + "'";

/** The fake executable honors only the fixture's package and prefixes. All desktop IPC and spawning are real. */
const npmFixture = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { prefix, other, controls, calls, name } = JSON.parse(fs.readFileSync(__dirname + '/fixture.json', 'utf8'));
const argv = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(controls, 'utf8'));
fs.appendFileSync(calls, JSON.stringify(argv) + '\n');
const target = argv[argv.indexOf('--prefix') + 1];
if (argv[0] === 'config' && argv.includes('--global')) {
  console.log('prefix=' + prefix + '\noffline=false');
} else if (argv[0] === 'view' && argv[1] === name + '@latest' && [prefix, other].includes(target)) {
  console.log(JSON.stringify({ version: state.latest, bin: { gemini: 'cli.js' } }));
} else if (argv[0] === 'install' && argv.includes('--global') && argv.includes(name + '@' + state.latest) && [prefix, other].includes(target)) {
  console.log('npm fixture: preparing ' + name + '@' + state.latest);
  setTimeout(() => {
    const windows = process.platform === 'win32';
    const modules = path.join(target, ...(windows ? [] : ['lib']), 'node_modules');
    const runtime = path.join(modules, name);
    if (state.fail === 'partial') {
      fs.mkdirSync(path.join(runtime, 'node_modules', 'better-sqlite3'), { recursive: true });
      console.error("npm warn cleanup   code: 'EPERM'\nnpm error code EINTEGRITY");
      process.exitCode = 1;
      return;
    }
    if (state.fail) {
      console.error('npm error code EACCES\nnpm error syscall mkdir\nnpm error fixture: write permission denied');
      process.exitCode = 1;
      return;
    }
    const bin = windows ? target : path.join(target, 'bin');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ name, version: state.latest, bin: { gemini: 'cli.js' } }));
    fs.writeFileSync(path.join(runtime, 'cli.js'), '#!/usr/bin/env node\n', { mode: 0o755 });
    if (windows) fs.writeFileSync(path.join(bin, 'gemini.cmd'), '@echo off\r\nnode "%~dp0node_modules\\@google\\gemini-cli\\cli.js" %*\r\n');
    else if (!fs.existsSync(path.join(bin, 'gemini'))) fs.symlinkSync(path.join(runtime, 'cli.js'), path.join(bin, 'gemini'));
    console.log('added 1 package');
  }, 300);
} else {
  console.error('Unexpected npm fixture arguments: ' + JSON.stringify(argv));
  process.exitCode = 2;
}
`;

test('Settings retries a partial npm install and updates at the original prefix through desktop IPC', async ({}, testInfo) => {
  const inheritedPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  const gitBin = inheritedPath.split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1'))
    .find(dir => path.isAbsolute(dir) && fs.existsSync(path.join(dir, windows ? 'git.exe' : 'git')));
  if (!gitBin) throw new Error('Git is required to seed the isolated Electron workspace');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-npm-tools-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const workspace = path.join(cwd, 'workspace');
  const home = path.join(cwd, 'test home');
  const appData = windows ? path.join(home, 'AppData', 'Roaming') : home;
  const localAppData = windows ? path.join(home, 'AppData', 'Local') : home;
  const tools = path.join(cwd, 'fake npm');
  const prefix = path.join(cwd, 'Original npm prefix');
  const other = path.join(cwd, 'New npm default');
  const controls = path.join(tools, 'controls.json');
  const calls = path.join(tools, 'calls.jsonl');
  const fixtureDirs = [userData, workspace, appData, localAppData, path.join(home, 'Documents'), tools, binDir(prefix), binDir(other)];
  for (const dir of fixtureDirs) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', defaultRuntime: 'acp', activeWorkspaceId: 'npm-settings',
    workspace, workspaces: [{ id: 'npm-settings', name: 'npm tools fixture', path: workspace }],
    disabledAcpAgents: HARNESS_CATALOG.flatMap(entry => entry.acpPresetId ? [entry.acpPresetId] : []),
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), '[]');
  const state = (latest: string, fail: boolean | 'partial' = false, activePrefix = prefix): void => {
    fs.writeFileSync(controls, JSON.stringify({ latest, fail }));
    fs.writeFileSync(path.join(tools, 'fixture.json'), JSON.stringify({ prefix: activePrefix,
      other: activePrefix === prefix ? other : prefix, controls, calls, name: npmPackage }));
  };
  const script = path.join(tools, 'npm-fixture.cjs');
  fs.writeFileSync(script, npmFixture);
  fs.writeFileSync(path.join(tools, windows ? 'npm.cmd' : 'npm'), windows
    ? '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n'
    : '#!/bin/sh\nexec ' + shellQuote(process.execPath) + ' ' + shellQuote(script) + ' "$@"\n', { mode: 0o755 });
  state('1.1.0', 'partial');
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd),
    HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData } as Record<string, string>;
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' || /^npm_config_/i.test(key) ||
        ['ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX'].includes(key)) delete env[key];
  }
  env.PATH = [tools, binDir(prefix), binDir(other), gitBin, ...(windows
    ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')]
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(path.delimiter);
  if (!windows) env.SHELL = '/bin/false';

  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({ executablePath: requireNode('electron'), cwd, env,
      args: [root, '--disable-gpu', '--in-process-gpu'], timeout: 60_000 });
    const win = await app.firstWindow();
    const errors: string[] = [];
    win.on('pageerror', error => errors.push(error.message));
    const ready = await win.evaluate(() => window.api.app.bootWait());
    expect(ready.ok, ready.ok ? undefined : ready.error).toBe(true);
    await win.locator('.app-shell').waitFor({ timeout: 60_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1320, 900));
    await win.getByRole('button', { name: '设置', exact: true }).click();
    await win.getByRole('button', { name: 'Harness 接入', exact: true }).click();
    await win.getByRole('button', { name: '全部支持', exact: true }).click();
    await win.getByRole('button', { name: '配置 Gemini CLI', exact: true }).click();
    const section = win.getByRole('region', { name: 'npm 安装与更新' });
    const capture = async (stage: string): Promise<void> => {
      await win.mouse.move(280, 96);
      for (const theme of ['light', 'dark'] as const) {
        await win.evaluate(id => window.api.themes.activate(id), theme);
        await expect(win.locator('html')).toHaveAttribute('data-theme', theme);
        await section.scrollIntoViewIfNeeded();
        await win.screenshot({ path: testInfo.outputPath(theme + '-' + stage + '.png'), animations: 'disabled' });
      }
    };
    const install = section.getByRole('button', { name: '安装', exact: true });
    await expect(install).toBeEnabled({ timeout: 15_000 });
    await expect(section.getByText(prefix, { exact: true })).toBeVisible();
    await capture('install');
    await install.focus();
    await install.press('Enter');
    await expect(section.getByRole('progressbar')).toBeVisible();
    await expect(section.getByRole('alert')).toContainText('npm 执行失败');
    await expect(section.getByLabel('npm 执行日志')).toContainText('npm error code EINTEGRITY');
    await expect(install).toBeEnabled();
    state('1.1.0');
    await install.click();
    await expect(section.getByText('安装完成', { exact: true })).toBeVisible();
    await expect(section.getByRole('button', { name: '已是最新版本' })).toBeDisabled();
    await expect(win.getByTestId('confirm-mask')).toHaveCount(0);

    state('1.2.0', false, other);
    const refresh = section.getByRole('button', { name: '检查版本', exact: true });
    await refresh.click();
    const update = section.getByRole('button', { name: '更新', exact: true });
    await expect(update).toBeEnabled();
    await expect(section.getByText(prefix, { exact: true })).toBeVisible();
    await expect(section.getByText(other, { exact: true })).toHaveCount(0);
    await capture('update');
    await update.click();
    await expect(section.getByText('更新完成', { exact: true })).toBeVisible();

    state('1.3.0', true, other);
    await refresh.click();
    await expect(update).toBeEnabled();
    await update.click();
    await expect(section.getByRole('alert')).toContainText('修复原目录的写入权限');
    await expect(section.getByLabel('npm 执行日志')).toContainText('npm error code EACCES');
    await expect(section.getByText('1.2.0', { exact: true })).toBeVisible();
    await capture('permission-failure');
    await section.evaluate(node => {
      const pane = node.closest<HTMLElement>('.worker-pane')!;
      pane.style.width = '395px';
      pane.style.maxWidth = '100%';
    });
    await expect(win.locator('.worker-pane')).toHaveClass(/is-narrow/);
    await section.scrollIntoViewIfNeeded();
    const dimensions = await section.evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
    await win.screenshot({ path: testInfo.outputPath('dark-narrow-permission-failure.png'), animations: 'disabled' });
    const commands: string[][] = fs.readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const installs = commands.filter(args => args[0] === 'install');
    expect(installs.map(args => [args[args.indexOf('--prefix') + 1], args.find(arg => arg.startsWith(npmPackage + '@'))]))
      .toEqual(['1.1.0', '1.1.0', '1.2.0', '1.3.0'].map(version => [prefix, npmPackage + '@' + version]));
    const caches = commands.filter(args => args[0] === 'view').map(args => args[args.indexOf('--cache') + 1]);
    expect(caches.every(cache => path.basename(cache).startsWith('muster-npm-view-') && !fs.existsSync(cache))).toBe(true);
    expect(new Set(caches).size).toBe(caches.length);
    expect(errors).toEqual([]);
  } catch (error) {
    const page = await app?.firstWindow().catch(() => undefined);
    const section = await page?.getByRole('region', { name: 'npm 安装与更新' }).ariaSnapshot({ timeout: 1_000 }).catch(() => '');
    if (section) await testInfo.attach('npm settings', { body: section, contentType: 'text/plain' });
    if (fs.existsSync(calls)) await testInfo.attach('npm fixture calls', { path: calls, contentType: 'text/plain' });
    throw error;
  } finally {
    if (app) {
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await app.close().catch(() => {});
    }
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
