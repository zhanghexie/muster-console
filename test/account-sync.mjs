import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { exportAccounts } from '../apps/account-sync/backup.mjs';
import { createAccountServer } from '../apps/account-sync/server.mjs';

const temp = mkdtempSync(path.join(os.tmpdir(), 'muster-account-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const compile = createSharedCompiler(process.cwd(), temp);
const load = name => import(pathToFileURL(compile('main/' + name + '.ts')).href);
const { isWorkbenchFrame } = await load('ipc/workbenchFrame');
const { isWebIpcAllowed } = await load('ipc/accessPolicy');
const { AccountService } = await load('accountSync/service');
const { LocalProtection, forSettings, resolveSettingsPatch, resolveKey } = await load('accountSync/protection');
const { ProfileStore } = await load('accountSync/profile');
const { accountOrigin, accountServiceOptions } = await load('accountSync/transport');
const { planSync, project, contentsSchema } = await load('accountSync/records');
const { ConfigManager } = await load('config');
const { runtimeCredentials, piProviderDigest } = await load('agent/piRuntimeCredentials');
const { app } = await import(pathToFileURL(path.join(temp, 'node_modules/electron/index.cjs')).href);
const email = 'a@example.test';
const catalog = { providers: ['openai', 'deepseek'].map(id => ({
  id, name: id, baseUrl: 'https://api.' + id + '.com/v1', api: 'openai-completions', authMethods: ['apiKey'],
  models: [{ id: 'chat', name: 'Chat' }]
})) };
const provider = (id, apiKey) => ({ id, name: id, api: 'openai-completions', apiKey, baseUrl: 'https://api.' + id + '.com/v1',
  enabled: true, models: [{ id: 'chat', name: 'Human label', contextWindow: 2000, reasoning: true }] });
const aKey = 'sk-account-fixture-only';
const bKey = 'sk-never-selected';
const prefs = { themeId: 'dark', showWaitingTips: true, uiFontScale: 'standard', locale: 'system' };
const llm = (...providers) => ({ providers, activeProviderId: providers[0]?.id || '', activeModelId: providers[0]?.models[0]?.id ?? '' });
const initial = { ...prefs, llm: llm(provider('openai', aKey), provider('deepseek', bKey)) };
const selection = { preferences: true, models: true, keys: ['openai'] };
const empty = { format: 1, records: {}, members: [] };

function systemCipher() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(data) {
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8');
    }
  };
}

test('only the committed desktop top frame can manage account data', () => {
  for (const channel of ['accountSync:editing', 'accountSync:run']) assert.equal(isWebIpcAllowed(channel, []), false);
  const previous = process.env.ELECTRON_RENDERER_URL;
  try {
    process.env.ELECTRON_RENDERER_URL = 'https://app.example.test/index.html';
    const frame = { url: 'https://app.example.test/index.html?demo=1#tab' };
    const contents = { mainFrame: frame };
    const ctx = { getWindow: () => ({ webContents: contents }) };
    const event = { sender: contents, senderFrame: frame };
    assert.equal(isWorkbenchFrame(ctx, event), true);
    assert.equal(isWorkbenchFrame(ctx, { ...event, senderFrame: { ...frame } }), false);
    assert.equal(isWorkbenchFrame(ctx, { ...event, sender: { ...contents } }), false);
    assert.equal(isWorkbenchFrame(ctx, null), false);
    for (const url of ['https://app.example.test/another.html', 'https://wrong.example.test/index.html', 'about:blank']) {
      frame.url = url;
      assert.equal(isWorkbenchFrame(ctx, event), false);
    }
  } finally {
    if (previous === undefined) delete process.env.ELECTRON_RENDERER_URL;
    else process.env.ELECTRON_RENDERER_URL = previous;
  }
});

test('desktop sign-in uses the approved HTTPS host, while sandbox tests never default to production', () => {
  const official = { origin: 'https://signal.musterconsole.cn', allowDevelopment: false };
  for (const [packaged, sandbox] of [[true, true], [true, false], [false, false]]) {
    assert.deepEqual(accountServiceOptions(packaged, sandbox), official);
    assert.deepEqual(accountServiceOptions(packaged, sandbox, '  '), official);
    assert.deepEqual(accountServiceOptions(packaged, sandbox, ' https://sync.example.test '),
      { origin: 'https://sync.example.test', allowDevelopment: false });
  }
  assert.deepEqual(accountServiceOptions(false, true), { origin: undefined, allowDevelopment: true });
  assert.deepEqual(accountServiceOptions(false, true, 'http://127.0.0.1:7952'),
    { origin: 'http://127.0.0.1:7952', allowDevelopment: true });
});

test('system protection fails closed on locked stores and Linux basic_text, all platform branches', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const cipher = systemCipher(), protection = new LocalProtection(cipher, platform);
    const payload = { keys: [aKey] };
    const encrypted = protection.seal(payload);
    assert.deepEqual(protection.open(encrypted), payload);
    assert.equal(encrypted.includes(aKey), false);
    cipher.isEncryptionAvailable = () => false;
    assert.throws(() => protection.seal(payload));
    assert.throws(() => protection.open(encrypted));
    if (platform === 'linux') {
      cipher.isEncryptionAvailable = () => true;
      for (const backend of ['basic_text', 'unknown', undefined]) {
        cipher.getSelectedStorageBackend = () => backend;
        assert.throws(() => protection.seal(payload));
      }
      cipher.getSelectedStorageBackend = () => 'kwallet6';
      assert.deepEqual(protection.open(encrypted), payload);
    }
  }
  for (const url of ['http://127.0.0.1:8888', 'http://example.test', 'https://name:pass@example.test', 'https://example.test/path', 'https://example.test/?q=abc']) {
    assert.throws(() => accountOrigin(url));
  }
  assert.equal(accountOrigin('https://sync.example.test/'), 'https://sync.example.test');
  assert.equal(accountOrigin('http://[::1]:123', true), 'http://[::1]:123');
  assert.throws(() => accountOrigin('http://example.test', true));
});
test('model protection migrates managed legacy copies, keeps login-independent keys, and binds settings handles to endpoints', async () => {
  const cipher = systemCipher(), protection = new LocalProtection(cipher);
  const manager = new ConfigManager();
  manager.attachModelProtection(protection);
  manager.update(initial);
  const dir = path.join(app.getPath('userData'), 'muster-core');
  const authPath = path.join(dir, 'auth.json');
  const modelsPath = path.join(dir, 'models.json');
  const modelFile = JSON.parse(readFileSync(modelsPath, 'utf8'));
  modelFile.providers.openai.apiKey = aKey;
  writeFileSync(modelsPath, JSON.stringify(modelFile));
  writeFileSync(authPath, JSON.stringify({ openai: { type: 'api_key', key: aKey }, external: { type: 'oauth', user: 'other' } }));
  cipher.isEncryptionAvailable = () => false;
  assert.throws(() => manager.protectModelKeys());
  assert.equal(manager.modelKeysProtected, false);
  cipher.isEncryptionAvailable = () => true;
  manager.protectModelKeys();
  const configPath = manager.filePath;
  const noSecret = () => {
    for (const file of [modelsPath, authPath, configPath]) {
      const content = readFileSync(file, 'utf8');
      for (const bad of [aKey, bKey, 'sk-fixture-replace']) assert.ok(!content.includes(bad), path.basename(file));
    }
  };
  noSecret();
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), { external: { type: 'oauth', user: 'other' } });
  const publicCfg = forSettings(manager.get());
  assert.ok(!JSON.stringify(publicCfg).includes(aKey));
  const saved = publicCfg.llm.providers[0];
  assert.equal(resolveKey(manager.get(), saved), aKey);
  assert.throws(() => resolveKey(manager.get(), { ...saved, id: 'deepseek' }));
  assert.throws(() => resolveKey(manager.get(), { ...saved, baseUrl: 'https://other.invalid' }));
  const draft = structuredClone(publicCfg.llm);
  draft.providers[0].models[0].maxTokens = 200;
  manager.update(resolveSettingsPatch(manager.get(), { llm: draft }));
  assert.equal(manager.get().openai.apiKey, aKey);
  const tampered = JSON.parse(readFileSync(configPath, 'utf8'));
  tampered.llm.providers[0].apiKey = tampered.openai.apiKey = 'sk-mixed-plaintext';
  writeFileSync(configPath, JSON.stringify(tampered));
  const restarted = new ConfigManager();
  assert.equal(restarted.modelKeysLocked, true);
  assert.equal(restarted.get().openai.apiKey, '');
  assert.throws(() => restarted.attachModelProtection(new LocalProtection(systemCipher())));
  assert.throws(() => restarted.update({ llm: llm() }));
  assert.equal(restarted.get().llm.providers[0].apiKey, '');
  restarted.update({ showWaitingTips: false });
  assert.ok(!readFileSync(configPath, 'utf8').includes('sk-mixed-plaintext'));
  restarted.attachModelProtection(protection);
  assert.equal(restarted.get().openai.apiKey, aKey);
  draft.providers[0].apiKey = 'sk-fixture-replace';
  restarted.update(resolveSettingsPatch(restarted.get(), { llm: draft }));
  assert.throws(() => resolveKey(restarted.get(), saved));
  assert.equal(restarted.reloadFromDisk().openai.apiKey, 'sk-fixture-replace');
  noSecret();
  const replaced = JSON.parse(readFileSync(configPath, 'utf8'));
  delete replaced.protectedModelKeys;
  writeFileSync(configPath, JSON.stringify(replaced));
  assert.throws(() => restarted.reloadFromDisk());
  assert.equal(restarted.get().openai.apiKey, 'sk-fixture-replace');
  const models = JSON.parse(readFileSync(modelsPath, 'utf8'));
  const credentials = runtimeCredentials('openai', { key: aKey, providerDigest: piProviderDigest(models.providers.openai) }, modelsPath);
  assert.equal((await credentials.read('openai')).key, aKey);
  models.providers.openai.baseUrl = 'https://other.invalid';
  writeFileSync(modelsPath, JSON.stringify(models));
  await assert.rejects(credentials.read('openai'));
});

test('projection, three-way merge, defaults, scope and tombstones', () => {
  const custom = { ...provider('deepseek', 'sk-custom'), baseUrl: 'http://127.0.0.1:7890' };
  const here = { ...prefs, workspaces: ['/not-synced'], mcp: 'no', llm: llm(provider('openai', aKey), custom) };
  here.llm.providers[0].models[0].requestFields = { custom: 'no-fields' };
  const first = planSync(here, empty, catalog, selection, {}).finish({});
  const json = JSON.stringify(first.records);
  for (const needle of ['sk-custom', '127.0.0.1', '/not-synced', 'mcp', 'no-fields', 'api.openai.com']) assert.equal(json.includes(needle), false, needle);
  assert.ok(json.includes(aKey));
  assert.equal(first.records['provider:openai'].value.models[0].name, 'Human label');
  assert.equal(project(here, {}, catalog).choices[1].excluded, true);
  const content = { ...empty, records: first.records };
  const next = { ...here, locale: 'en' };
  const cloud = planSync(next, content, catalog, selection, first.base).finish({});
  const separate = planSync({ ...here, themeId: 'light' }, { ...content, records: cloud.records }, catalog, selection, first.base);
  assert.deepEqual(separate.changes.map(c => c.action).sort(), ['restore', 'upload']);
  const conflict = planSync({ ...here, locale: 'zh-CN' }, { ...content, records: cloud.records }, catalog, selection, first.base);
  assert.equal(conflict.changes[0].action, 'conflict');
  assert.throws(() => conflict.finish({}));
  assert.equal(conflict.finish({ locale: 'cloud' }).patch.locale, 'en');
  const changed = planSync({ ...here, llm: llm(provider('openai', '')) }, content, catalog, selection, first.base);
  assert.equal(changed.changes.find(c => c.id === 'key:openai').action, 'deleteCloud');
  const gone = changed.finish({});
  assert.equal(gone.records['key:openai'].value, null);
  const offline = planSync(here, { ...content, records: gone.records }, catalog, selection, first.base);
  assert.equal(offline.changes.find(c => c.id === 'key:openai').action, 'deleteLocal');
  const noKeys = planSync({ ...prefs, llm: llm(provider('openai', 'mine')) }, content, catalog, { ...selection, keys: [] }, {});
  assert.equal(noKeys.changes.some(change => change.id.startsWith('key:')), false);
  const different = structuredClone(catalog);
  different.providers[0].baseUrl = 'https://other.invalid';
  const restore = planSync({ ...prefs, llm: llm() }, content, different, selection, {}).finish({});
  assert.equal(restore.patch.llm, undefined);
});

test('provider deletion cannot discard unselected local credentials or strand unselected cloud credentials', () => {
  const source = { ...prefs, llm: llm(provider('openai', aKey)) };
  const cleared = { ...prefs, llm: llm() };
  const cloud = planSync(source, empty, catalog, selection, {}).finish({});
  const content = { ...empty, records: cloud.records };
  const skipped = { ...selection, keys: [] };
  const keepRemote = planSync(cleared, content, catalog, skipped, cloud.base);
  assert.deepEqual(keepRemote.retainedProviders, ['openai']);
  const first = keepRemote.finish({});
  assert.equal(first.records['key:openai'].value.key, aKey);
  assert.equal(first.records['provider:openai'].value.id, 'openai');
  const retry = planSync(cleared, { ...empty, records: first.records }, catalog, skipped, first.base);
  assert.deepEqual(retry.retainedProviders, ['openai']);
  assert.equal(retry.finish({}).patch.llm, undefined);
  const both = planSync(cleared, content, catalog, selection, cloud.base).finish({});
  assert.equal(both.records['default'].value, null);
  assert.equal(both.records['provider:openai'].value, null);
  assert.equal(both.records['key:openai'].value, null);
  const keepLocal = planSync(source, { ...empty, records: both.records }, catalog, skipped, cloud.base);
  assert.deepEqual(keepLocal.retainedProviders, ['openai']);
  assert.equal(keepLocal.finish({}).patch.llm, undefined);
  const remove = planSync(source, { ...empty, records: both.records }, catalog, selection, cloud.base);
  assert.ok(remove.changes.some(c => c.id === 'key:openai' && c.action === 'deleteLocal'));
  assert.deepEqual(remove.finish({}).patch.llm.providers, []);
  const localKeyChanged = { ...source, llm: llm(provider('openai', 'sk-changed')) };
  const conflict = planSync(localKeyChanged, { ...empty, records: both.records }, catalog, selection, cloud.base);
  assert.throws(() => conflict.finish({ 'key:openai': 'local' }));
  const take = side => ({ 'key:openai': side, 'provider:openai': side, default: side });
  const expected = ['default', 'key:openai', 'provider:openai'];
  assert.deepEqual(conflict.changes.filter(item => item.action === 'conflict').map(item => item.id).sort(), expected);
  const keepNewKey = conflict.finish(take('local'));
  assert.equal(keepNewKey.records['key:openai'].value.key, 'sk-changed');
  assert.equal(keepNewKey.records['provider:openai'].value.id, 'openai');
  assert.equal(keepNewKey.records.default.value.model, 'chat');
  assert.deepEqual(conflict.finish(take('cloud')).patch.llm.providers, []);
  assert.throws(() => conflict.finish({ ...take('cloud'), 'key:openai': 'local' }));
  const changedCloud = planSync(localKeyChanged, content, catalog, selection, cloud.base).finish({});
  const opposite = planSync(cleared, { ...empty, records: changedCloud.records }, catalog, selection, cloud.base);
  const restored = opposite.finish(take('cloud'));
  assert.equal(restored.patch.llm.providers[0].apiKey, 'sk-changed');
  assert.equal(restored.patch.llm.activeModelId, 'chat');
  assert.equal(opposite.finish(take('local')).records['key:openai'].value, null);
  // A changed model must be recoverable together with the unchanged selected key.
  const changedModel = structuredClone(source);
  changedModel.llm.providers[0].models[0].contextWindow = 8000;
  const modelConflict = planSync(changedModel, { ...empty, records: both.records }, catalog, selection, cloud.base);
  assert.equal(modelConflict.finish(take('local')).records['key:openai'].value.key, aKey);
  // A new cloud key added since the baseline can also block an offline provider deletion.
  const keyless = { ...prefs, llm: llm(provider('openai', '')) };
  const prior = planSync(keyless, empty, catalog, selection, {}).finish({});
  const added = planSync(cleared, content, catalog, selection, prior.base);
  assert.deepEqual(added.changes.filter(item => item.action === 'conflict').map(item => item.id).sort(), expected);
  assert.equal(added.finish(take('cloud')).patch.llm.providers[0].apiKey, aKey);
});

test('two computers, device approval, offline recovery, sync, undo, revocation, server never sees keys', async t => {
  const database = path.join(temp, 'accounts.db');
  let now = Date.now(), code;
  const server = createAccountServer({ database, pepper: randomBytes(32).toString('base64url'),
    sendCode(address, value) { assert.equal(address, email); code = value; }, now: () => now });
  const wire = [];
  server.on('request', request => { request.on('data', chunk => { wire.push(chunk); }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const success = async (client, action) => {
    const result = await client.service.run(action);
    assert.equal(result.ok, true, action.type + ' ' + (result.error ?? ''));
    for (const secret of [aKey, bKey]) assert.equal(JSON.stringify(result).includes(secret), false);
    return result;
  };
  const failure = async (client, action) => {
    const result = await client.service.run(action);
    assert.equal(result.ok, false, action.type);
    return result;
  };
  async function device(label, starting, serverOrigin = origin) {
    const file = path.join(temp, label + '-sync.bin');
    const store = new ProfileStore(file, new LocalProtection(systemCipher()));
    const client = { config: structuredClone(starting), protected: false, store, file, attention: [] };
    const build = () => new AccountService({
      store, origin: serverOrigin, allowDevelopment: true, catalog: async () => catalog,
      config: {
        get() { return client.config; },
        get modelKeysProtected() { return client.protected; },
        applyAccountSettings(patch) { if (patch.llm?.providers.some(p => p.apiKey)) assert.ok(client.protected);
          client.config = { ...client.config, ...patch }; return client.config; },
        protectModelKeys() {
          if (client.broken) throw new Error('unknown library error ' + aKey);
          client.protected = true;
        },
        onChanged() { return () => {}; }
      },
      attention(reason) { client.attention.push(reason); },
      applied() { client.applied = true; }
    });
    client.service = build();
    client.restart = async () => { await client.service.dispose(); client.service = build(); };
    t.after(() => client.service.dispose());
    assert.equal((await success(client, { type: 'status' })).status.state, 'signedOut');
    now += 61000;
    await success(client, { type: 'code', email });
    const result = await success(client, { type: 'login', email, label, code });
    client.id = result.status.device;
    client.approval = result.status.approvalCode;
    return client;
  }
  const preview = async (client, options = selection) => (await success(client, { type: 'preview', selection: options })).preview;
  const apply = (client, view, conflicts = {}) => success(client, { type: 'apply', ticket: view.ticket, conflicts, savedCode: true });
  const a = await device('work', initial);
  assert.equal(a.protected, false);
  assert.equal((await success(a, { type: 'refresh' })).status.state, 'empty');
  const start = await preview(a);
  assert.ok(start.recoveryCode.startsWith('MS1-'));
  assert.ok(!start.changes.some(item => item.id === 'key:deepseek'));
  await failure(a, { type: 'apply', ticket: start.ticket, conflicts: {}, savedCode: false });
  const blocked = await preview(a);
  a.broken = true;
  const hidden = await failure(a, { type: 'apply', ticket: blocked.ticket, conflicts: {}, savedCode: true });
  assert.equal(JSON.stringify(hidden).includes(aKey), false);
  assert.equal(hidden.status.state, 'empty');
  a.broken = false;
  const offline = await preview(a);
  const originalFetch = globalThis.fetch;
  const writeFailure = t.mock.method(globalThis, 'fetch', (endpoint, init) => {
    if (String(endpoint).endsWith('/v1/write')) throw new Error('service unavailable');
    return originalFetch(endpoint, init);
  });
  try {
    const failedUpload = await failure(a, { type: 'apply', ticket: offline.ticket, conflicts: {}, savedCode: true });
    assert.equal(failedUpload.status.enabled, false);
    assert.equal(a.protected, true);
    assert.equal(a.applied, true, 'settings must re-read references immediately after the local migration');
  } finally { writeFailure.mock.restore(); }
  const enable = await preview(a);
  await apply(a, enable);
  assert.equal(a.protected, true);
  await a.restart();
  assert.equal((await success(a, { type: 'status' })).status.state, 'ready');
  const b = await device('laptop', { ...prefs, llm: llm() });
  assert.ok(b.approval);
  await failure(b, { type: 'preview', selection });
  await failure(a, { type: 'approve', device: b.id, code: '00000-00000-00000-00000' });
  await success(a, { type: 'approve', device: b.id, code: b.approval });
  const unlocked = await success(b, { type: 'refresh' });
  assert.equal(unlocked.status.state, 'ready');
  assert.deepEqual(unlocked.status.providers.filter(item => item.cloudKey).map(item => item.id), ['openai']);
  const restore = await preview(b);
  assert.deepEqual(b.config.llm, llm());
  assert.ok(restore.changes.some(c => c.action === 'restore' && c.id === 'key:openai'));
  await apply(b, restore);
  assert.equal(b.config.llm.providers[0].apiKey, aKey);
  assert.equal(b.config.llm.providers[1].apiKey, '');
  assert.equal(b.config.llm.activeModelId, 'chat');
  assert.equal(b.config.llm.providers[0].models[0].contextWindow, 2000);
  await success(b, { type: 'undo' });
  assert.deepEqual(b.config.llm, llm());
  await apply(b, await preview(b));
  a.config.themeId = 'light';
  const stale = await preview(b);
  await a.service.background();
  await failure(b, { type: 'apply', ticket: stale.ticket, savedCode: true, conflicts: {} });
  b.service.setEditing(true);
  await b.service.background();
  assert.equal(b.config.themeId, 'dark');
  b.service.setEditing(false);
  await b.service.background();
  assert.equal(b.config.themeId, 'light');
  assert.deepEqual(b.store.load().undo.before, { themeId: 'dark' });
  await success(b, { type: 'pause' });
  a.config.locale = 'en';
  await a.service.background();
  await b.service.background();
  assert.equal(b.config.locale, 'system');
  const outdated = await preview(b);
  b.config.locale = 'zh-CN';
  await failure(b, { type: 'apply', ticket: outdated.ticket, savedCode: true, conflicts: {} });
  const both = await preview(b);
  assert.ok(both.changes.some(c => c.id === 'locale' && c.action === 'conflict'));
  await apply(b, both, { locale: 'cloud' });
  assert.equal(b.config.locale, 'en');
  const c = await device('recovered', { ...prefs, llm: llm() });
  await failure(c, { type: 'recover', code: start.recoveryCode });
  await success(c, { type: 'recover', code: enable.recoveryCode });
  await apply(c, await preview(c), { themeId: 'cloud', locale: 'cloud' });
  assert.equal(c.config.llm.providers[0].apiKey, aKey);
  const remove = (await success(c, { type: 'revoke', device: b.id })).preview;
  assert.notEqual(remove.recoveryCode, enable.recoveryCode);
  await apply(c, remove);
  assert.equal((await failure(b, { type: 'refresh' })).status.state, 'signedOut');
  assert.equal(existsSync(b.file), false);
  await a.restart();
  assert.equal((await success(a, { type: 'status' })).status.state, 'ready');
  const d = await device('rotation', { ...prefs, llm: llm() });
  await failure(d, { type: 'recover', code: enable.recoveryCode });
  await success(d, { type: 'recover', code: remove.recoveryCode });
  const profile = a.store.load();
  const restoredDb = path.join(temp, 'restored.db');
  await exportAccounts(database, restoredDb);
  await assert.rejects(exportAccounts(database, restoredDb), /EEXIST/);
  assert.equal(readFileSync(restoredDb).includes(aKey), false);
  const mirror = createAccountServer({ database: restoredDb, pepper: randomBytes(32).toString('base64url'),
    sendCode(_email, value) { code = value; }, now: () => now });
  mirror.listen(0, '127.0.0.1');
  await once(mirror, 'listening');
  t.after(() => new Promise(resolve => mirror.close(resolve)));
  const restoredOrigin = 'http://127.0.0.1:' + mirror.address().port;
  const oldSession = await fetch(restoredOrigin + '/v1/read', { method: 'POST', body: '{}', headers: {
    'content-type': 'application/json', authorization: 'Bearer ' + profile.session } });
  assert.equal(oldSession.status, 401);
  const fromBackup = await device('backup', { ...prefs, llm: llm() }, restoredOrigin);
  await success(fromBackup, { type: 'recover', code: remove.recoveryCode });
  await apply(fromBackup, await preview(fromBackup), { themeId: 'cloud', locale: 'cloud' });
  assert.equal(fromBackup.config.llm.providers[0].apiKey, aKey);
  await new Promise(resolve => mirror.close(resolve));
  await failure(fromBackup, { type: 'logout' });
  await success(fromBackup, { type: 'disconnect' });
  assert.equal(existsSync(fromBackup.file), false);
  assert.equal(fromBackup.config.llm.providers[0].apiKey, aKey);
  const all = Buffer.concat([...wire, ...[database, database + '-wal', a.file, c.file].filter(existsSync).map(f => readFileSync(f))]);
  for (const secret of [profile.privateKey, profile.pin, b.approval.replaceAll('-', ''), aKey, bKey, 'api.openai.com', 'Human label',
    enable.recoveryCode, remove.recoveryCode]) assert.ok(!all.includes(secret), 'plaintext leaked to server or local account store');
  const historyLength = () => {
    const copy = new DatabaseSync(database, { readOnly: true });
    try { return copy.prepare('SELECT count(*) AS n FROM history').get().n; }
    finally { copy.close(); }
  };
  assert.ok(historyLength() > 0);
  c.config.llm.providers[0].apiKey = '';
  const eraseByMerge = await preview(c);
  assert.ok(eraseByMerge.changes.some(item => item.id === 'key:openai' && item.action === 'deleteCloud'));
  await apply(c, eraseByMerge);
  assert.equal(historyLength(), 0, 'deletions confirmed from the ordinary preview must discard online history too');
  c.config.llm.providers[0].apiKey = aKey;
  await apply(c, await preview(c));
  assert.ok(historyLength() > 0);
  await failure(c, { type: 'removeKey', provider: 'deepseek' });
  const erase = (await success(c, { type: 'removeKey', provider: 'openai' })).preview;
  assert.equal(erase.removingKey, 'openai');
  const removed = await apply(c, erase);
  assert.deepEqual(removed.status.selection.keys, []);
  assert.equal(historyLength(), 0);
  assert.equal(c.config.llm.providers[0].apiKey, aKey);
  await c.service.background();
  await a.service.background();
  assert.equal((await success(a, { type: 'status' })).status.needsReview, true);
  assert.equal(a.config.llm.providers[0].apiKey, aKey);
  await a.service.background();
  assert.deepEqual(a.attention, ['review']);
  const deletion = await preview(a);
  assert.ok(deletion.changes.some(c => c.action === 'deleteLocal' && c.id === 'key:openai'));
  await success(d, { type: 'logout' });
  assert.equal(existsSync(d.file), false);
  now += 61000;
  await success(c, { type: 'refresh' });
  await success(c, { type: 'code', email });
  assert.equal((await success(c, { type: 'delete', code })).status.state, 'signedOut');
  assert.equal((await failure(a, { type: 'refresh' })).status.state, 'signedOut');
  assert.equal(a.config.llm.providers[0].apiKey, aKey);
});

const passphrase = 'Juniper curtain 夏日露台 6835';
const nextPassphrase = '野外相机 2031 under the moon';
const freshDesktop = () => ({ ...prefs, llm: llm() });

async function passwordSetup(t, name) {
  const database = path.join(temp, name + '.db');
  const mail = [], wire = [];
  let now = Date.now();
  const server = createAccountServer({ database, pepper: randomBytes(32).toString('base64url'),
    sendCode(address, code, purpose) { assert.equal(address, email); mail.push({ code, purpose }); }, now: () => now });
  server.on('request', req => req.on('data', bytes => wire.push(bytes)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  function computer(label, settings = freshDesktop(), host = origin) {
    const file = path.join(temp, name + '-' + label + '.bin');
    const store = new ProfileStore(file, new LocalProtection(systemCipher()));
    const computer = { settings: structuredClone(settings), file, store, protected: false };
    const build = () => new AccountService({
      store, origin: host, allowDevelopment: true, catalog: async () => catalog,
      config: {
        get: () => computer.settings,
        get modelKeysProtected() { return computer.protected; },
        protectModelKeys() { computer.protected = true; },
        onChanged: () => () => {},
        applyAccountSettings(patch) {
          if (patch.llm?.providers.some(p => p.apiKey)) assert.ok(computer.protected);
          return computer.settings = { ...computer.settings, ...patch };
        }
      },
      applied() {}
    });
    let client = build();
    computer.restart = async () => { await client.dispose(); client = build(); };
    computer.background = () => client.background();
    t.after(() => client.dispose());
    computer.run = async (action, ok = true) => {
      const result = await client.run(action);
      assert.equal(result.ok, ok, action.type + ' ' + (result.error ?? ''));
      for (const secret of [passphrase, nextPassphrase, aKey, bKey]) assert.ok(!JSON.stringify(result).includes(secret));
      return result;
    };
    computer.login = (password = passphrase, ok = true) =>
      computer.run({ type: 'passwordLogin', email: email.toUpperCase(), label, password }, ok);
    computer.code = async purpose => {
      now += 61000;
      await computer.run({ type: 'code', email, purpose });
      assert.equal(mail.at(-1).purpose, purpose ?? 'login');
      return mail.at(-1).code;
    };
    computer.apply = (preview, options = {}, ok = true) => computer.run({ type: 'apply', ticket: preview.ticket,
      conflicts: {}, savedCode: false, ...options }, ok);
    computer.seed = async (legacy = false) => {
      const code = await computer.code(legacy ? undefined : 'register');
      await computer.run(legacy ? { type: 'login', email, label, code } : { type: 'register', email, label, password: passphrase, code });
      const { preview } = await computer.run({ type: 'preview', selection });
      assert.equal(!!preview.recoveryCode, legacy);
      const enabled = await computer.apply(preview, { savedCode: legacy });
      assert.equal(enabled.status.enabled, true);
      return preview.recoveryCode;
    };
    return computer;
  }
  return { computer, database, wire, mail, origin };
}

test('password-only login restores selected keys, preserves local conflicts and never mails or returns the password', async t => {
  const { computer, database, wire, mail } = await passwordSetup(t, 'password');
  const source = computer('office', { ...initial, locale: 'en', themeId: 'light' });
  await source.seed();
  const laptop = computer('laptop');
  assert.equal((await laptop.login('wrong password from fixture', false)).status.state, 'signedOut');
  assert.ok(!existsSync(laptop.file));
  const signed = await laptop.login();
  assert.equal(signed.status.passwordEnabled, true);
  assert.equal(signed.status.enabled, true);
  assert.equal(signed.status.approvalCode, undefined);
  assert.equal(signed.preview, undefined);
  assert.equal(laptop.settings.llm.providers[0].apiKey, aKey);
  assert.equal(laptop.settings.llm.providers[1].apiKey, '');
  assert.equal(laptop.settings.llm.activeModelId, 'chat');
  assert.equal(laptop.settings.locale, 'en');
  assert.equal(laptop.settings.themeId, 'light');
  await laptop.restart();
  assert.equal((await laptop.run({ type: 'status' })).status.state, 'ready');
  const local = computer('existing', { ...prefs, llm: llm(provider('openai', bKey)) });
  const review = await local.login();
  assert.ok(review.preview.changes.some(c => c.action === 'conflict' && c.id === 'key:openai'));
  assert.equal(review.status.enabled, false);
  assert.equal(local.settings.llm.providers[0].apiKey, bKey);
  await local.apply(review.preview, { conflicts: Object.fromEntries(review.preview.changes.filter(c => c.action === 'conflict').map(c => [c.id, 'cloud'])) });
  assert.equal(local.settings.llm.providers[0].apiKey, aKey);
  assert.equal(mail.length, 1);
  const profile = source.store.load();
  const persisted = Buffer.concat([database, database + '-wal', source.file, laptop.file].filter(existsSync).map(f => readFileSync(f)));
  const sent = Buffer.concat(wire);
  for (const secret of [passphrase, profile.privateKey, profile.pin, aKey, bKey]) {
    assert.ok(!sent.includes(secret));
    assert.ok(!persisted.includes(secret));
  }
  const loginCredential = JSON.parse(sent.toString().match(/"auth":"[\w-]{43}"/)[0].slice(7));
  assert.ok(!persisted.includes(loginCredential));
  assert.ok(!JSON.stringify(profile).includes(passphrase));
  assert.ok(!JSON.stringify(profile).includes(loginCredential));
  const copy = path.join(temp, 'password-portable.db');
  await exportAccounts(database, copy);
  const mirror = createAccountServer({ database: copy, pepper: randomBytes(32).toString('base64url'),
    sendCode() { assert.fail('No email needed'); }, totalMailLimit: 0, now: Date.now });
  mirror.listen(0, '127.0.0.1');
  await once(mirror, 'listening');
  t.after(() => new Promise(resolve => mirror.close(resolve)));
  const restored = computer('backup', freshDesktop(), 'http://127.0.0.1:' + mirror.address().port);
  await restored.login();
  assert.equal(restored.settings.llm.providers[0].apiKey, aKey);
});

test('password change preserves the vault and retires sessions, revocation rotates without a recovery code', async t => {
  const { computer, mail } = await passwordSetup(t, 'rotation');
  const source = computer('source', initial);
  await source.seed();
  const other = computer('other');
  const device = (await other.login()).status.device;
  const revoke = async () => (await source.run({ type: 'revoke', device })).preview;
  const pending = await revoke();
  assert.equal(pending.requirePassword, true);
  assert.equal(pending.recoveryCode, undefined);
  await source.apply(pending, { password: 'incorrect' }, false);
  await other.run({ type: 'refresh' });
  await source.apply(await revoke(), { password: passphrase });
  assert.equal((await other.run({ type: 'refresh' }, false)).status.state, 'signedOut');
  const third = computer('third');
  await third.login();
  assert.equal(third.settings.llm.providers[0].apiKey, aKey);
  await source.run({ type: 'refresh' });
  const code = await source.code('change');
  await source.run({ type: 'setPassword', password: 'weak', code }, false);
  await source.run({ type: 'setPassword', password: nextPassphrase, code });
  assert.equal((await third.run({ type: 'refresh' }, false)).status.state, 'signedOut');
  const after = computer('after');
  await after.login(passphrase, false);
  await after.login(nextPassphrase);
  assert.equal(after.settings.llm.providers[0].apiKey, aKey);
  assert.deepEqual(mail.map(m => m.purpose), ['register', 'change']);
});

test('legacy to password migration preserves keys, requires an unlocked device, and destructive reset is explicit', async t => {
  const { computer } = await passwordSetup(t, 'migration');
  const source = computer('source', initial);
  await source.seed(true);
  const locked = computer('locked');
  await locked.run({ type: 'login', email, code: await locked.code(), label: 'locked' });
  await locked.run({ type: 'setPassword', password: passphrase, code: await locked.code('change') }, false);
  await source.run({ type: 'setPassword', password: passphrase, code: await source.code('change') });
  assert.equal((await locked.run({ type: 'refresh' }, false)).status.state, 'signedOut');
  const after = computer('after');
  await after.login();
  assert.equal(after.settings.llm.providers[0].apiKey, aKey);
  const lost = computer('lost');
  const reset = { type: 'resetPassword', email, label: 'lost', password: nextPassphrase, code: await lost.code('reset') };
  await lost.run(reset, false);
  await lost.run({ ...reset, discardCloud: true });
  assert.equal(lost.settings.llm.providers.length, 0);
  assert.equal((await after.run({ type: 'refresh' }, false)).status.state, 'signedOut');
  assert.equal(after.settings.llm.providers[0].apiKey, aKey);
  const blank = computer('blank');
  await blank.login(nextPassphrase);
  assert.equal(blank.settings.llm.providers.length, 0);
});

test('two new desktops can join at the same time without losing a password grant', async t => {
  const { computer } = await passwordSetup(t, 'race');
  await computer('source', initial).seed();
  const a = computer('a'), b = computer('b');
  await Promise.all([a.login(), b.login()]);
  await a.restart(); await b.restart();
  for (const client of [a, b]) {
    assert.equal((await client.run({ type: 'refresh' })).status.devices.filter(d => d.trusted).length, 3);
    assert.equal(client.settings.llm.providers[0].apiKey, aKey);
  }
});

test('passphrases support NFC, spaces and Unicode and the envelope is bound to its owner and salt', async () => {
  const { validNewAccountPassword } = await import(pathToFileURL(compile('shared/accountSync.ts')).href);
  const { newPassword, withPassword } = await load('accountSync/password');
  const value = ' Café 日光 午后 山上的脚印 🌳 ';
  assert.ok(validNewAccountPassword(value, email));
  for (const weak of ['x'.repeat(15), '123456789012345', 'passwordpassword', 'one short', '🌳'.repeat(8),
    'abcdefghij'.repeat(26), '                    ', 'TEST@EXAMPLE.TEST']) {
    assert.equal(validNewAccountPassword(weak, 'test@example.test'), false);
  }
  const root = randomBytes(32).toString('base64url');
  const { auth, ...lock } = await newPassword(email, value, root);
  const rejected = error => error.code === 'credentials';
  await withPassword(email.toUpperCase(), value.normalize('NFD'), lock.salt, keys => {
    assert.equal(keys.auth, auth);
    assert.equal(keys.open(lock), root);
    const changed = Buffer.from(lock.wrapped, 'base64url');
    changed[changed.length - 1] ^= 1;
    assert.throws(() => keys.open({ ...lock, wrapped: changed.toString('base64url') }), rejected);
    assert.throws(() => keys.open({ ...lock, salt: root }), rejected);
  });
  await assert.rejects(withPassword('other@example.test', value, lock.salt, keys => keys.open(lock)), rejected);
  await assert.rejects(withPassword(email, value.trim(), lock.salt, keys => keys.open(lock)), rejected);
});

test('interrupted enrollment cannot create a recovery-code vault and completes on the next password login', async t => {
  const { computer, database, mail } = await passwordSetup(t, 'interrupted');
  const owner = computer('owner', initial);
  const code = await owner.code('register');
  await owner.run({ type: 'register', email, label: 'owner', password: passphrase, code });
  assert.equal(owner.protected, false);
  assert.equal(owner.store.load().enabled, false);
  // Simulate the moment after login returned a session, before the first empty vault write.
  const db = new DatabaseSync(database);
  try { db.exec('UPDATE accounts SET revision=0, vault=NULL'); } finally { db.close(); }
  owner.store.save({ ...owner.store.load(), revision: 0 });
  await owner.restart();
  const empty = await owner.run({ type: 'status' });
  assert.equal(empty.status.state, 'locked');
  assert.equal(empty.status.approvalCode, undefined);
  await owner.run({ type: 'preview', selection }, false);
  await owner.run({ type: 'logout' });
  const retry = await owner.login();
  assert.equal(retry.status.state, 'ready');
  assert.equal(retry.status.enabled, false);
  const { preview } = await owner.run({ type: 'preview', selection });
  assert.equal(preview.recoveryCode, undefined);
  await owner.apply(preview);
  assert.equal(mail.length, 1);
});

test('password login works with no remaining device and keeps the selected key in sync after subsequent saves', async t => {
  const { computer, database, mail } = await passwordSetup(t, 'no-computers');
  const original = computer('closed', initial);
  await original.seed();
  await original.run({ type: 'logout' });
  assert.ok(!existsSync(original.file));
  const db = new DatabaseSync(database, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM devices').get().n, 0); } finally { db.close(); }

  const first = computer('new');
  const joined = await first.login();
  assert.equal(joined.status.devices.length, 1);
  assert.equal(joined.status.devices[0].trusted, true);
  assert.equal(joined.status.enabled, true);
  assert.equal(joined.preview, undefined);
  assert.equal(first.settings.llm.providers[0].apiKey, aKey);
  assert.deepEqual(joined.status.selection.keys, ['openai']);
  const second = computer('another');
  await second.login();
  first.settings.llm.providers[0].apiKey = 'synthetic-updated-key';
  first.settings.llm.providers[1].apiKey = 'synthetic-private-key';
  first.settings.themeId = 'light';
  await first.background();
  await second.background();
  assert.equal(second.settings.themeId, 'light');
  assert.equal(second.settings.llm.providers[0].apiKey, 'synthetic-updated-key');
  assert.equal(second.settings.llm.providers[1].apiKey, '');
  await second.run({ type: 'logout' });
  await first.run({ type: 'logout' });
  const final = computer('last');
  await final.login();
  assert.equal(final.settings.llm.providers[0].apiKey, 'synthetic-updated-key');
  assert.equal(final.settings.llm.providers[1].apiKey, '');
  assert.deepEqual(mail.map(m => m.purpose), ['register']);
});

const relay = (id = 'custom', url = 'https://relay.example.test:8443/team/a/v1', key = aKey) => ({
  ...provider(id, key), name: '团队中转 · ' + id, baseUrl: url, api: 'openai-responses',
  models: [{ id: 'deployments/chat', name: '写作助手 · 主力', contextWindow: 16384, maxTokens: 4096, reasoning: true }],
  thinking: { levels: { high: 'high' } }
});
const modelsOnly = (...keys) => ({ preferences: false, models: true, keys });
const desktopWith = (...providers) => ({ ...prefs, llm: llm(...providers) });

test('custom HTTPS gateways, duplicate providers, catalog URL overrides and display names round-trip without unrelated fields', () => {
  const first = relay();
  const second = relay('custom_1', 'https://relay.example.test:8443/team/b/v1', bKey);
  const replacement = relay('openai', 'https://another.example.test/compatible-mode/v1', 'fixture-third');
  replacement.api = 'openai-completions';
  replacement.compat = { supportsDeveloperRole: false };
  const fixed = { ...provider('deepseek', 'fixture-extra'), name: '主账号' };
  const settings = desktopWith(first, second, replacement, fixed);
  first.headers = { Authorization: 'never-copy-header' };
  first.models[0].requestFields = { note: 'never-copy-request' };
  const scope = modelsOnly(first.id, replacement.id);
  const outgoing = planSync(settings, empty, catalog, scope, {});
  const displayed = JSON.stringify(outgoing.changes);
  assert.ok(displayed.includes(first.name) && displayed.includes('写作助手 · 主力'));
  for (const key of [aKey, bKey, 'fixture-third', 'fixture-extra']) assert.ok(!displayed.includes(key));
  const sent = outgoing.finish({});
  // Match the JSON round-trip through the encrypted vault before applying on another desktop.
  const content = contentsSchema.parse(JSON.parse(JSON.stringify({ ...empty, records: sent.records })));
  assert.equal(content.records['provider:custom'].value.baseUrl, first.baseUrl);
  assert.equal(content.records['provider:openai'].value.baseUrl, replacement.baseUrl);
  assert.equal(content.records['provider:deepseek'].value.baseUrl, undefined);
  assert.equal(content.records['provider:deepseek'].value.name, fixed.name);
  for (const secret of ['never-copy-header', 'never-copy-request', bKey, 'fixture-extra', 'api.deepseek.com']) {
    assert.ok(!JSON.stringify(content).includes(secret));
  }
  const choices = project(freshDesktop(), content.records, catalog).choices;
  assert.equal(choices.find(c => c.id === first.id).name, first.name);
  assert.equal(choices.find(c => c.id === first.id).customHost, 'relay.example.test:8443');
  assert.ok(choices.every(c => !c.excluded));
  const imported = planSync(freshDesktop(), content, catalog, scope, {}).finish({});
  const [one, two, three, four] = imported.patch.llm.providers;
  assert.deepEqual(imported.patch.llm.providers.map(p => p.id), ['custom', 'custom_1', 'openai', 'deepseek']);
  assert.equal(imported.patch.llm.activeProviderId, first.id);
  assert.equal(imported.patch.llm.activeModelId, first.models[0].id);
  assert.equal(one.apiKey, aKey);
  assert.equal(two.apiKey, '');
  assert.equal(three.apiKey, 'fixture-third');
  assert.equal(four.apiKey, '');
  for (const [from, to] of [[first, one], [second, two], [replacement, three], [fixed, four]]) {
    assert.equal(to.baseUrl, from.baseUrl);
    assert.equal(to.name, from.name);
    assert.equal(to.api, from.api);
    assert.equal(to.models[0].name, from.models[0].name);
    assert.equal(to.models[0].maxTokens, from.models[0].maxTokens);
    assert.deepEqual(to.thinking, from.thinking);
    assert.deepEqual(to.compat, from.compat);
  }
  assert.deepEqual(planSync({ ...prefs, ...imported.patch }, content, catalog, scope, imported.base).changes, []);
});

test('custom addresses validate on both send and receive, and cannot redirect a key by changing the address alone', () => {
  const unsafe = ['http://gateway.example.test', 'http://127.0.0.1:7890', 'https://127.0.0.1:7890', 'https://[::1]:8888',
    'https://localhost/chat', 'https://foo.localhost/', 'https://169.254.169.254/', 'file:///tmp/socket',
    'https://localhost../chat', 'https://[::ffff:127.0.0.1]/chat', 'https://[fe80::1]/api', 'https://0.0.0.0/v1',
    'https://@relay.example.test/', 'https://{resource}.example.test/openai/v1', 'https://relay.example.test/{account}/v1',
    'https://relay.example.test/\u202ev1', 'https://relay.example.test/%E2%80%AEv1',
    'https://user:pass@relay.example.test/v1', 'https://relay.example.test/v1?token=' + bKey, 'https://relay.example.test/#test',
    'https://relay.example.test/\nheaders', 'https://relay.example.test/' + bKey + '/v1', ''];
  const scope = modelsOnly('custom');
  const good = planSync(desktopWith(relay()), empty, catalog, scope, {}).finish({});
  for (const address of unsafe) {
    const local = desktopWith(relay('custom', address, bKey));
    assert.equal(project(local, {}, catalog).choices[0].excluded, true);
    assert.deepEqual(planSync(local, empty, catalog, scope, {}).finish({}).records, {});
    const corrupt = structuredClone(good.records);
    corrupt['provider:custom'].value.baseUrl = address;
    assert.equal(contentsSchema.safeParse({ ...empty, records: corrupt }).success, false);
  }
  const changed = structuredClone(good.records);
  changed['provider:custom'].value.baseUrl = 'https://different.example.test/v1';
  assert.equal(contentsSchema.safeParse({ ...empty, records: changed }).success, false);
  const other = planSync(desktopWith(relay('custom', 'https://different.example.test/v1', bKey)), empty, catalog, scope, {}).finish({});
  changed['provider:custom'] = other.records['provider:custom'];
  assert.equal(contentsSchema.safeParse({ ...empty, records: changed }).success, false);
  assert.throws(() => planSync(freshDesktop(), { ...empty, records: changed }, catalog, scope, {}).finish({}));
});

test('address conflicts choose one whole connection and never carry a credential across destinations', () => {
  const a = relay();
  const b = { ...relay('custom', 'https://relay.example.test:8443/team/b/v1', bKey), name: '第二个中转站' };
  b.models[0].requestFields = { local: 'this endpoint only' };
  const scope = modelsOnly('custom');
  const cloud = planSync(desktopWith(a), empty, catalog, scope, {}).finish({});
  const content = { ...empty, records: cloud.records };
  const other = desktopWith(b);
  for (const baseline of [{}, cloud.base]) {
    const plan = planSync(other, content, catalog, scope, baseline);
    assert.deepEqual(plan.changes.map(i => [i.id, i.action]), [['provider:custom', 'conflict']]);
    assert.ok(plan.changes[0].local.includes('/team/b/') && plan.changes[0].cloud.includes('/team/a/'));
    assert.ok(!JSON.stringify(plan.changes).includes(aKey) && !JSON.stringify(plan.changes).includes(bKey));
    assert.throws(() => plan.finish({}));
    const chosen = plan.finish({ 'provider:custom': 'cloud' });
    const dest = chosen.patch.llm.providers[0];
    assert.equal(dest.baseUrl, a.baseUrl);
    assert.equal(dest.apiKey, aKey);
    assert.equal(dest.models[0].requestFields, undefined);
    const preferred = plan.finish({ 'provider:custom': 'local' });
    assert.equal(preferred.records['provider:custom'].value.baseUrl, b.baseUrl);
    assert.equal(preferred.records['key:custom'].value.key, bKey);
    assert.equal(preferred.patch.llm, undefined);
    assert.equal(contentsSchema.safeParse({ ...empty, records: preferred.records }).success, true);
  }
  const retained = planSync(other, content, catalog, modelsOnly(), {});
  assert.deepEqual(retained.retainedProviders, [b.name]);
  assert.equal(retained.finish({}).patch.llm, undefined);
  assert.deepEqual(retained.finish({}).records, content.records);
  const noRemoteKey = planSync(desktopWith({ ...a, apiKey: '' }), empty, catalog, scope, {}).finish({});
  const takeNoKey = planSync(other, { ...empty, records: noRemoteKey.records }, catalog, scope, {}).finish({ 'provider:custom': 'cloud' });
  assert.equal(takeNoKey.patch.llm.providers[0].apiKey, '');
});

test('old encrypted records without aliases still restore and later name changes sync in both directions', () => {
  const source = desktopWith(provider('openai', aKey));
  const saved = planSync(source, empty, catalog, selection, {}).finish({});
  const legacy = structuredClone(saved.records);
  delete legacy['provider:openai'].value.name;
  delete legacy['provider:openai'].value.compat;
  delete legacy['provider:openai'].value.models[0].name;
  const original = contentsSchema.parse({ ...empty, records: legacy });
  const restored = planSync(freshDesktop(), original, catalog, selection, {}).finish({});
  assert.equal(restored.patch.llm.providers[0].models[0].name, 'Chat');
  const renamed = structuredClone(source);
  renamed.llm.providers[0].name = '工作专用';
  renamed.llm.providers[0].models[0].name = '讨论';
  const updated = planSync(renamed, { ...empty, records: saved.records }, catalog, selection, saved.base).finish({});
  const receiving = { ...prefs, ...restored.patch };
  const applied = planSync(receiving, { ...empty, records: updated.records }, catalog, selection, restored.base).finish({});
  assert.equal(applied.patch.llm.providers[0].name, '工作专用');
  assert.equal(applied.patch.llm.providers[0].models[0].name, '讨论');
  assert.equal(applied.patch.llm.providers[0].apiKey, aKey);
  assert.equal(applied.upload, false);
});

test('different gateways with different model sets keep the matching default and reject mixed choices', () => {
  const source = relay();
  const other = relay('custom', 'https://other.example.test/proxy/v1', bKey);
  other.models[0] = { id: 'other-chat', name: '备用对话' };
  const scope = modelsOnly('custom');
  const saved = planSync(desktopWith(source), empty, catalog, scope, {}).finish({});
  for (const base of [{}, saved.base]) {
    const plan = planSync(desktopWith(other), { ...empty, records: saved.records }, catalog, scope, base);
    assert.deepEqual(plan.changes.map(item => item.id), ['provider:custom']);
    assert.equal(plan.changes[0].differentAddress, true);
    assert.ok(plan.changes[0].local.includes(other.models[0].name));
    assert.ok(plan.changes[0].cloud.includes(source.models[0].name));
    assert.throws(() => plan.finish({ 'provider:custom': 'cloud', 'key:custom': 'local' }));
    assert.throws(() => plan.finish({ 'provider:custom': 'cloud', default: 'local' }));
    assert.equal(plan.finish({ 'provider:custom': 'local' }).records.default.value.model, other.models[0].id);
    assert.equal(plan.finish({ 'provider:custom': 'cloud' }).patch.llm.activeModelId, source.models[0].id);
  }
});

test('custom provider previews and metadata cannot smuggle their unselected key into a URL, label or model', () => {
  const key = 'only-on-this-device';
  for (const p of [ { ...relay(), name: key }, { ...relay(), name: 'test · ' + key },
    { ...relay(), models: [{ id: 'test', name: key }] }, { ...relay(), models: [{ id: key }] },
    relay('custom', 'https://relay.example.test/team/%6fnly-on-this-device/v1'),
    relay('custom', 'https://relay.example.test/team/only-on-this-device/../v1') ]) {
    p.apiKey = key;
    const cfg = desktopWith(p);
    const choices = project(cfg, {}, catalog).choices;
    assert.equal(choices[0].excluded, true);
    assert.ok(!JSON.stringify(choices).includes(key));
    const plan = planSync(cfg, empty, catalog, modelsOnly(), {});
    assert.deepEqual(plan.changes, []);
    assert.deepEqual(plan.finish({}).records, {});
  }
  const invalid = relay('custom', undefined, 'broken-surrogate-\ud800');
  assert.doesNotThrow(() => project(desktopWith(invalid), {}, catalog));
});

test('encrypted custom provider migration uses only a password and keeps background address changes pending', async t => {
  const { computer, database, wire, mail } = await passwordSetup(t, 'relay-password');
  const custom = relay();
  const secondary = relay('custom_1', 'https://relay.example.test:8443/team/b/v1', bKey);
  const scope = modelsOnly('custom');
  const original = computer('original', desktopWith(custom, secondary));
  const code = await original.code('register');
  await original.run({ type: 'register', email, label: 'original', password: passphrase, code });
  await original.apply((await original.run({ type: 'preview', selection: scope })).preview);
  await original.run({ type: 'logout' });

  const laptop = computer('laptop');
  const imported = await laptop.login();
  assert.equal(imported.preview, undefined);
  assert.equal(imported.status.enabled, true);
  assert.deepEqual(imported.status.selection, scope);
  assert.equal(imported.status.providers[0].customHost, 'relay.example.test:8443');
  assert.equal(laptop.settings.llm.activeProviderId, custom.id);
  assert.equal(laptop.settings.llm.activeModelId, custom.models[0].id);
  assert.equal(laptop.settings.llm.providers[0].name, custom.name);
  assert.equal(laptop.settings.llm.providers[0].models[0].name, custom.models[0].name);
  assert.equal(laptop.settings.llm.providers[0].baseUrl, custom.baseUrl);
  assert.deepEqual(laptop.settings.llm.providers.map(p => p.apiKey), [aKey, '']);
  assert.equal(laptop.settings.llm.providers[1].baseUrl, secondary.baseUrl);
  await laptop.restart();
  const peer = computer('peer');
  await peer.login();
  const updated = laptop.settings.llm.providers[0];
  updated.name = '别名 · 已更新';
  updated.models[0].name = '新名称 · 写作';
  await laptop.background();
  await peer.background();
  assert.equal(peer.settings.llm.providers[0].name, updated.name);
  assert.equal(peer.settings.llm.providers[0].models[0].name, updated.models[0].name);

  updated.baseUrl = 'https://relay.example.test:8443/team/c/v1';
  updated.apiKey = 'different-fake-key';
  await laptop.background();
  assert.equal((await laptop.run({ type: 'status' })).status.needsReview, true);
  await peer.background();
  assert.equal(peer.settings.llm.providers[0].baseUrl, custom.baseUrl);
  assert.equal(peer.settings.llm.providers[0].apiKey, aKey);
  const choose = (await laptop.run({ type: 'preview', selection: scope })).preview;
  assert.deepEqual(choose.changes.map(c => [c.id, c.action, c.differentAddress]), [['provider:custom', 'conflict', true]]);
  await laptop.apply(choose, { conflicts: { 'provider:custom': 'local' } });
  const db = new DatabaseSync(database, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM history').get().n, 0); } finally { db.close(); }
  await peer.background();
  assert.equal((await peer.run({ type: 'status' })).status.needsReview, true);
  assert.equal(peer.settings.llm.providers[0].apiKey, aKey);
  const review = (await peer.run({ type: 'preview', selection: scope })).preview;
  await peer.apply(review, { conflicts: { 'provider:custom': 'cloud' } });
  assert.equal(peer.settings.llm.providers[0].baseUrl, updated.baseUrl);
  assert.equal(peer.settings.llm.providers[0].apiKey, updated.apiKey);
  const stored = Buffer.concat([...wire, ...[database, database + '-wal', laptop.file, peer.file].filter(existsSync).map(f => readFileSync(f))]);
  for (const secret of ['relay.example.test', custom.name, custom.models[0].name, updated.name, updated.models[0].name,
    passphrase, aKey, bKey, updated.apiKey]) assert.ok(!stored.includes(secret), 'unexpected plaintext in sync traffic or storage');
  assert.deepEqual(mail.map(m => m.purpose), ['register']);
});

test('self-contained custom endpoints need no catalog entry and equivalent addresses retain the exact local key binding', () => {
  const source = relay('custom_1');
  const scope = modelsOnly('custom_1');
  const saved = planSync(desktopWith(source), empty, null, scope, {}).finish({});
  const content = { ...empty, records: saved.records };
  const restored = planSync(freshDesktop(), content, null, scope, {}).finish({});
  assert.equal(restored.patch.llm.providers[0].baseUrl, source.baseUrl);
  assert.equal(restored.patch.llm.providers[0].apiKey, aKey);
  const equivalent = { ...source, baseUrl: source.baseUrl + '/' };
  assert.deepEqual(planSync(desktopWith(equivalent), content, catalog, scope, {}).changes, []);
  equivalent.name = 'Old label';
  const plan = planSync(desktopWith(equivalent), content, catalog, scope, {});
  assert.equal(plan.changes[0].differentAddress, undefined);
  const same = plan.finish({ 'provider:custom_1': 'cloud' });
  assert.equal(same.patch.llm.providers[0].name, source.name);
  assert.equal(same.patch.llm.providers[0].baseUrl, equivalent.baseUrl);
  assert.equal(same.patch.llm.providers[0].apiKey, aKey);
  assert.deepEqual(planSync({ ...prefs, ...same.patch }, content, catalog, scope, same.base).changes, []);
  assert.throws(() => planSync(initial, empty, null, selection, {}));
  const directory = planSync(initial, empty, catalog, selection, {}).finish({});
  assert.throws(() => planSync(freshDesktop(), { ...empty, records: directory.records }, null, selection, {}));
  const oauth = { providers: [{ ...catalog.providers[0], authMethods: ['oauth'] }] };
  assert.equal(project(desktopWith(relay('openai')), {}, oauth).choices[0].excluded, true);
});

test('only an explicitly confirmed cloud pair may replace a protected URL when both copies have the same key', async t => {
  const { computer, origin } = await passwordSetup(t, 'same-key');
  const cloud = relay();
  const local = relay('custom', 'https://relay.example.test:8443/other/v1');
  const source = computer('original', desktopWith(cloud));
  await source.run({ type: 'register', email, label: 'original', password: passphrase, code: await source.code('register') });
  await source.apply((await source.run({ type: 'preview', selection: modelsOnly('custom') })).preview);
  // The shared compiler supplies a temporary Electron stub. Give this real ConfigManager a separate profile.
  const getPath = app.getPath;
  app.getPath = name => name === 'userData' ? path.join(temp, 'same-key-desktop') : getPath(name);
  t.after(() => { app.getPath = getPath; });
  const protection = new LocalProtection(systemCipher());
  const manager = new ConfigManager();
  manager.attachModelProtection(protection);
  manager.update(desktopWith(local));
  manager.protectModelKeys();
  const handle = forSettings(manager.get()).llm.providers[0];
  const ordinaryEdit = () => manager.update({ llm: llm(cloud) });
  assert.throws(ordinaryEdit);
  assert.throws(() => manager.applyAccountSettings({ llm: llm(cloud) }, [local]));
  assert.throws(() => manager.applyAccountSettings({ llm: llm(cloud) }, [{ ...cloud, apiKey: bKey }]));
  assert.throws(() => manager.applyAccountSettings({ llm: llm(cloud) }, [{ ...cloud, id: 'custom_1' }]));
  assert.throws(() => resolveKey(manager.get(), { ...handle, baseUrl: cloud.baseUrl }));
  const client = new AccountService({ config: manager, origin, allowDevelopment: true,
    store: new ProfileStore(path.join(temp, 'same-key-login.bin'), protection), catalog: async () => catalog, applied() {} });
  t.after(() => client.dispose());
  const login = await client.run({ type: 'passwordLogin', email, label: 'new', password: passphrase });
  assert.equal(login.ok, true, login.error);
  assert.deepEqual(login.preview.changes.map(item => item.id), ['provider:custom']);
  assert.equal(manager.get().llm.providers[0].baseUrl, local.baseUrl);
  const apply = await client.run({ type: 'apply', ticket: login.preview.ticket,
    savedCode: false, conflicts: { 'provider:custom': 'cloud' } });
  assert.equal(apply.ok, true, apply.error);
  assert.equal(manager.get().llm.providers[0].baseUrl, cloud.baseUrl);
  assert.equal(manager.get().llm.providers[0].apiKey, aKey);
  assert.throws(() => resolveKey(manager.get(), handle));
  assert.ok(!readFileSync(manager.filePath, 'utf8').includes(aKey));
  const undo = await client.run({ type: 'undo' });
  assert.equal(undo.ok, true, undo.error);
  assert.equal(manager.get().llm.providers[0].baseUrl, local.baseUrl);
  assert.equal(manager.get().llm.providers[0].apiKey, aKey);
  assert.throws(ordinaryEdit);
});
