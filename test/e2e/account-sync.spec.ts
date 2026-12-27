import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { LlmConfig } from '../../src/shared/types';
import { PRODUCT_STORAGE_DIR } from '../../src/shared/productIdentity';

const root = path.resolve(__dirname, '../..');
const { createAccountServer } = require('../../apps/account-sync/server.mjs') as {
  createAccountServer(options: { database: string; pepper: string; now: () => number; sendCode(email: string, code: string): void }): Server;
};
const fixtureKey = 'sk-local-fixture-only-' + randomUUID();
const model = 'deepseek-v4-pro';
const relayKey = 'sk-isolated-relay-' + randomUUID();
const relayUrl = 'https://relay.example.test:8443/office/v1';
const relayModel = 'custom/chat-pro';
const relayName = '团队中转';
const modelName = '写作助手';
const email = 'muster-account-e2e@example.test';

async function launch(cwd: string, origin: string, mode: 'source' | 'fresh' | 'restart') {
  const first = mode === 'source';
  const home = path.join(cwd, 'home');
  const documents = path.join(home, 'Documents');
  const userData = first ? path.join(cwd, '.dev-sandbox', 'userData') : path.join(home, PRODUCT_STORAGE_DIR);
  fs.mkdirSync(documents, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  const configPath = path.join(userData, 'config.json');
  if (!fs.existsSync(configPath)) {
    const llm: LlmConfig = first ? { activeProviderId: 'custom', activeModelId: relayModel, providers: [{
      id: 'deepseek', name: 'DeepSeek', apiKey: fixtureKey, baseUrl: 'https://api.deepseek.com', enabled: true,
      models: [{ id: model, name: 'DeepSeek V4 Pro' }]
    }, {
      id: 'custom', name: relayName, apiKey: relayKey, api: 'openai-completions', baseUrl: relayUrl, enabled: true,
      compat: { supportsDeveloperRole: false },
      models: [{ id: relayModel, name: modelName, contextWindow: 16384, maxTokens: 4096 }]
    }] } : { activeProviderId: '', activeModelId: '', providers: [] };
    fs.writeFileSync(configPath, JSON.stringify({ locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: first ? 'demo-playground' : '',
      workspaces: [], webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }, llm }));
  }
  const bootstrap = path.join(cwd, 'desktop.cjs');
  fs.writeFileSync(bootstrap, `
const { app, safeStorage } = require('electron');
const home = ${JSON.stringify(home)};
require('node:os').homedir = () => home;
require('node:module').syncBuiltinESMExports();
app.setPath('home', home);
app.setPath('documents', ${JSON.stringify(documents)});
app.setPath('appData', home);
app.setPath('userData', ${JSON.stringify(userData)});
app.setAppPath(${JSON.stringify(root)});
// Use an isolated test cipher. Never read the user's keychain or call a live LLM.
Object.assign(safeStorage, {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: text => Buffer.from(text).reverse(),
  decryptString: data => Buffer.from(data).reverse().toString(),
});
const network = global.fetch;
global.fetch = async (request, options) => {
  const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
  // Exercise the installed default without ever sending fixture data to a public endpoint.
  if (url.origin === ${JSON.stringify(first ? origin : 'https://signal.musterconsole.cn')} && url.pathname.startsWith('/v1/')) {
    return network(${JSON.stringify(origin)} + url.pathname, options);
  }
  if (url.hostname === 'api.deepseek.com' && url.pathname.endsWith('/chat/completions')) {
    const ok = new Headers(options.headers).get('authorization') === 'Bearer ' + ${JSON.stringify(fixtureKey)};
    return new Response('{}', { status: ok ? 200 : 401 });
  }
  if (url.href === ${JSON.stringify(relayUrl + '/chat/completions')}) {
    const ok = new Headers(options.headers).get('authorization') === 'Bearer ' + ${JSON.stringify(relayKey)}
      && JSON.parse(options.body).model === ${JSON.stringify(relayModel)};
    return new Response('{}', { status: ok ? 200 : 401 });
  }
  throw new Error('External service unavailable in fixture');
};
require(${JSON.stringify(path.join(root, 'out/main/index.js'))});
`);
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
      typeof entry[1] === 'string' && !/^(?:MUSTER_|ELECTRON_|NODE_ENV_ELECTRON_VITE|PI_|OPENAI_|ANTHROPIC_|DEEPSEEK_)/.test(entry[0]))),
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'),
    LOCALAPPDATA: path.join(home, 'Local'), XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'), XDG_STATE_HOME: path.join(home, 'state'),
    CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'),
    // No sandbox flag on the source. Default dev launches still have to use a sandbox.
    ...(!first && { MUSTER_NO_SANDBOX: '1' }), MUSTER_WEB: '0', MUSTER_INSTANCE_ID: randomUUID()
  };
  const app = await _electron.launch({ executablePath: require('electron'), cwd, env,
    args: [bootstrap, '--disable-gpu', '--use-mock-keychain', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const paths = await app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('appData'), app.getPath('documents')]);
    expect(paths.map(p => fs.realpathSync(p))).toEqual([userData, home, documents].map(p => fs.realpathSync(p)));
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.locator('.app-shell').waitFor();
    await page.setViewportSize({ width: 1190, height: 880 });
    if (mode !== 'source') {
      if (mode === 'fresh') {
        expect((await page.evaluate(() => window.api.config.get())).llm?.providers).toHaveLength(0);
        await expect(page.getByRole('button', { name: '继续', exact: true })).toBeEnabled({ timeout: 45000 });
        await page.getByRole('button', { name: '继续', exact: true }).click();
      } else {
        await expect(page.getByRole('heading', { name: '在工作台创建工作区' })).toBeVisible();
        await page.locator('[data-setup-coachmark]').getByRole('button', { name: '上一步' }).click();
        await expect(page.getByText('已配置模型，可随时继续调整。')).toBeVisible();
      }
      await page.getByRole('button', { name: '从账号恢复', exact: true }).click();
    } else {
      await page.getByRole('button', { name: '设置', exact: true }).first().click();
      await page.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name: '账号与同步', exact: true }).click();
    }
    return { app, page, userData };
  } catch (error) { await app.close(); throw error; }
}

function button(page: Page, name: string) {
  return page.locator('.account-sync').getByRole('button', { name, exact: true });
}
async function checkProtected(page: Page, userData: string, password: string) {
  const config = await page.evaluate(() => window.api.config.get());
  expect(config.llm?.activeProviderId).toBe('custom');
  expect(config.llm?.activeModelId).toBe(relayModel);
  const preset = config.llm?.providers.find(p => p.id === 'deepseek');
  expect(preset?.apiKey).toMatch(/^muster-key:v1:/);
  expect(preset?.models[0].id).toBe(model);
  const relay = config.llm?.providers.find(p => p.id === 'custom');
  expect(relay).toMatchObject({ name: relayName, baseUrl: relayUrl, api: 'openai-completions',
    compat: { supportsDeveloperRole: false },
    models: [{ id: relayModel, name: modelName, contextWindow: 16384, maxTokens: 4096 }] });
  expect(relay?.apiKey).toMatch(/^muster-key:v1:/);
  expect(JSON.stringify(config)).not.toContain(fixtureKey);
  expect(JSON.stringify(config)).not.toContain(relayKey);
  for (const file of ['config.json', 'account-sync.json', 'muster-core/models.json', 'muster-core/auth.json']) {
    const value = fs.readFileSync(path.join(userData, file), 'utf8');
    expect(value).not.toContain(fixtureKey);
    expect(value).not.toContain(relayKey);
    expect(value).not.toContain(password);
  }
  const probe = await page.evaluate(async () => {
    const config = await window.api.config.get();
    const p = config.llm!.providers.find(x => x.id === 'deepseek')!;
    return window.api.config.testLlm({ apiKey: p.apiKey, baseUrl: p.baseUrl, model: p.models[0].id });
  });
  expect(probe.ok).toBe(true);
  const relayProbe = await page.evaluate(async () => {
    const p = (await window.api.config.get()).llm!.providers.find(x => x.id === 'custom')!;
    return window.api.config.testLlm({ apiKey: p.apiKey, baseUrl: p.baseUrl, api: p.api, model: p.models[0].id });
  });
  expect(relayProbe.ok).toBe(true);
}

test('restore keys on an empty desktop with only a password after closing the source, including after restart', async () => {
  test.setTimeout(90000);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-account-e2e-'));
  const password = 'isolated test ' + randomUUID();
  const codes: string[] = [];
  const server = createAccountServer({ database: path.join(tmp, 'server.db'), pepper: randomBytes(32).toString('base64url'),
    now: Date.now, sendCode(to, code) { if (to !== email) throw new Error('unexpected recipient'); codes.push(code); } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const signIn = async (page: Page, label: string, register = false) => {
    const form = page.locator('.account-sync');
    if (register) await button(page, '注册').click();
    await form.getByLabel('登录邮箱', { exact: true }).fill(email);
    await form.getByLabel('这台电脑的名称').fill(label);
    if (register) {
      await button(page, '发送验证码').click();
      await expect(form.getByText(/验证码已发送/)).toBeVisible();
      expect(codes).toHaveLength(1);
      await form.getByLabel('邮箱验证码').fill(codes[0]);
      await form.getByLabel('新密码', { exact: true }).fill(password);
      await form.getByLabel('确认新密码').fill(password);
      await button(page, '创建账号').click();
    } else {
      await expect(form.getByLabel('邮箱验证码')).toHaveCount(0);
      await form.getByLabel('账号密码').fill(password);
      await button(page, '登录并恢复').click();
    }
  };
  let running: ElectronApplication | undefined;
  try {
    const source = await launch(path.join(tmp, 'old'), origin, 'source');
    running = source.app;
    const old = source.page;
    const serviceInput = old.getByLabel('账号服务地址', { exact: true });
    await expect(serviceInput).toHaveValue('');
    await serviceInput.fill(origin);
    await signIn(old, 'Source', true);
    const outgoing = old.getByRole('checkbox', { name: 'DeepSeek · API Key' });
    await expect(outgoing).not.toBeChecked();
    await outgoing.check();
    const outgoingRelay = old.getByRole('checkbox', { name: relayName + ' · API Key' });
    await expect(outgoingRelay).not.toBeChecked();
    await expect(old.locator('.account-sync').getByText(new URL(relayUrl).host, { exact: true })).toBeVisible();
    await outgoingRelay.check();
    await button(old, '预览同步').click();
    const relayPreview = old.locator('.account-sync bdi').filter({ hasText: relayUrl });
    await expect(relayPreview).toContainText(modelName);
    await expect(old.locator('.account-sync')).not.toContainText(relayKey);
    await expect(button(old, '确认同步')).toBeEnabled();
    await expect(old.locator('.account-code')).toHaveCount(0);
    await button(old, '确认同步').click();
    await expect(old.getByText(/已同步，后续/)).toBeVisible();
    await checkProtected(old, source.userData, password);
    await running.close(); running = undefined;
    const target = await launch(path.join(tmp, 'new'), origin, 'fresh');
    running = target.app;
    const fresh = target.page;
    await expect(fresh.locator('.account-sync').getByText('https://signal.musterconsole.cn', { exact: true })).toBeVisible();
    await signIn(fresh, 'Destination');
    await expect(fresh.getByText(/已恢复云端设置/)).toBeVisible();
    await expect(fresh.locator('.account-code')).toHaveCount(0);
    await expect(fresh.getByRole('checkbox', { name: 'DeepSeek · API Key' })).toBeChecked();
    expect(codes).toHaveLength(1);
    await expect(fresh.getByRole('checkbox', { name: relayName + ' · API Key' })).toBeChecked();
    await checkProtected(fresh, target.userData, password);
    await fresh.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name: '模型与输入', exact: true }).click();
    await expect(fresh.getByPlaceholder('已安全保存，输入新 Key 可替换')).toHaveValue('');
    await fresh.getByRole('button', { name: /^返回引导/ }).click();
    await expect(fresh.getByRole('heading', { name: '在工作台创建工作区' })).toBeVisible();
    expect((await fresh.evaluate(() => window.api.workspaces.list())).workspaces).toHaveLength(0);
    await running.close(); running = undefined;
    const restarted = await launch(path.join(tmp, 'new'), origin, 'restart');
    running = restarted.app;
    await expect(restarted.page.getByText(/Destination · 自动同步已开启/)).toBeVisible();
    await checkProtected(restarted.page, restarted.userData, password);
    expect(codes).toHaveLength(1);
  } finally {
    await running?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
});
