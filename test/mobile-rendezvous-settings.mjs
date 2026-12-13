import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const Module = require('node:module');
const previous = require.extensions['.ts'];
const originalLoad = Module._load;
let MobileRendezvousSettingsStore, WebAccessServer;
const registrations = [];
try {
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
  ({ MobileRendezvousSettingsStore } = require('../src/main/mobileRemote/rendezvousSettings.ts'));
  const rendezvous = require('../src/main/mobileRemote/rendezvousClient.ts');
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return { app: {}, ipcMain: Object.assign(new EventEmitter(), { handle() {} }) };
    }
    if (parent?.filename.endsWith(path.join('webAccess', 'server.ts'))) {
      if (['../workspaceFsProtocol', '../workspacePreview', '../workspaceRootUses'].includes(request)) return {};
      if (request === '../mobileRemote/rendezvousClient') return {
        ...rendezvous,
        startMobileRendezvousClient(options) {
          const registration = { options, stopped: false };
          registrations.push(registration);
          options.onStatus({ ready: false, reason: 'connecting' });
          return {
            connectEndpoint: `${options.baseUrl}/mobile/v1/connect`,
            stop() { registration.stopped = true; },
          };
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ WebAccessServer } = require('../src/main/webAccess/server.ts'));
} finally {
  Module._load = originalLoad;
  if (previous) require.extensions['.ts'] = previous;
  else delete require.extensions['.ts'];
}

const firstOrigin = 'https://first.example.test';
const nextOrigin = 'https://second.example.test';
const firstKey = 'test_first_key_only_this_deployment_01';
const nextKey = 'test_second_key_only_this_deployment_02';

function fixture(t, platform = 'darwin', officialOrigin) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-rendezvous-settings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'mobile-rendezvous.json');
  const accountKey = randomBytes(32);
  const storage = { available: true, backend: 'gnome_libsecret', probes: 0 };
  const cipher = {
    isEncryptionAvailable() { storage.probes++; return storage.available; },
    getSelectedStorageBackend() { return storage.backend; },
    encryptString(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', accountKey, nonce);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    },
    decryptString(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', accountKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
  const open = () => new MobileRendezvousSettingsStore(file, cipher, platform, officialOrigin);
  return { file, open, storage, store: open() };
}

test('persists a normalized origin and encrypted key, with a redacted status and no unnecessary credential probe', t => {
  const { file, open, storage, store } = fixture(t);
  assert.deepEqual(store.resolve({}), { settings: { source: 'none', hasKey: false } });
  assert.equal(storage.probes, 0);

  const saved = store.save({ origin: ' HTTPS://FIRST.EXAMPLE.TEST:443/ ', key: firstKey }, {});
  const summary = { source: 'saved', origin: firstOrigin, hasKey: true };
  assert.deepEqual(saved.settings, summary);
  const written = fs.readFileSync(file, 'utf8');
  assert.ok(!written.includes(firstKey));
  assert.deepEqual(Object.keys(JSON.parse(written)).sort(), ['encryptedKey', 'origin', 'version']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  assert.deepEqual(open().resolve({}, false), { settings: summary });
  assert.equal(storage.probes, 1);
  assert.deepEqual(open().resolve({}), { settings: summary, connection: { origin: firstOrigin, key: firstKey } });
  assert.deepEqual(store.save({ origin: 'https://FIRST.example.test/' }, {}), saved);
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  assert.throws(() => store.save({ origin: nextOrigin }, {}), /请输入该服务的密钥/);
  assert.throws(() => store.save({ origin: firstOrigin, key: '' }, {}), /32–128/);
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  assert.deepEqual(store.save({ origin: nextOrigin, key: nextKey }, {}).connection, { origin: nextOrigin, key: nextKey });

  assert.deepEqual(store.save(null, {}), { settings: { source: 'none', hasKey: false } });
  assert.equal(fs.existsSync(file), false);
});

test('does not merge a partial or invalid environment override with a saved credential', t => {
  const { file, store, storage } = fixture(t);
  store.save({ origin: firstOrigin, key: firstKey }, {});
  const written = fs.readFileSync(file, 'utf8');
  const before = storage.probes;
  const originOnly = { MUSTER_MOBILE_RENDEZVOUS_URL: nextOrigin };
  const keyOnly = { MUSTER_MOBILE_RENDEZVOUS_KEY: nextKey };
  const blankOverride = { MUSTER_MOBILE_RENDEZVOUS_URL: '' };
  const complete = { ...originOnly, ...keyOnly };

  for (const env of [originOnly, keyOnly, blankOverride]) {
    const result = store.resolve(env);
    assert.equal(result.settings.source, 'environment');
    assert.equal(result.connection, undefined);
    assert.match(result.error, /启动配置不完整/);
    assert.throws(() => store.save(null, env), /由启动环境配置/);
  }
  assert.deepEqual(store.resolve(complete), {
    settings: { source: 'environment', origin: nextOrigin, hasKey: true },
    connection: { origin: nextOrigin, key: nextKey },
  });
  assert.throws(() => store.save({ origin: firstOrigin, key: nextKey }, complete), /由启动环境配置/);
  assert.equal(store.resolve({ ...keyOnly, MUSTER_MOBILE_RENDEZVOUS_URL: `https://user:${firstKey}@first.example.test` }).settings.origin, undefined);
  assert.equal(storage.probes, before);
  assert.equal(fs.readFileSync(file, 'utf8'), written);
});

test('rejects secret redirection by changing the cleartext origin on a saved record', t => {
  const { file, open, store } = fixture(t);
  store.save({ origin: firstOrigin, key: firstKey }, {});
  const changed = JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), origin: nextOrigin });
  fs.writeFileSync(file, changed);

  assert.equal(open().resolve({}).connection, undefined);
  assert.match(open().resolve({}).error, /无法解密/);
  assert.throws(() => open().save({ origin: nextOrigin }, {}), /无法解密/);
  assert.equal(fs.readFileSync(file, 'utf8'), changed);
  assert.deepEqual(open().save({ origin: nextOrigin, key: nextKey }, {}).connection, { origin: nextOrigin, key: nextKey });
});

test('does not write credentials when an operating system cannot protect them', t => {
  for (const [platform, available, backend] of [
    ['win32', false, undefined], ['darwin', false, undefined],
    ['linux', true, 'basic_text'], ['linux', true, 'unknown'], ['linux', false, 'kwallet6'],
  ]) {
    const { file, storage, store } = fixture(t, platform);
    Object.assign(storage, { available, backend });
    assert.throws(() => store.save({ origin: firstOrigin, key: firstKey }, {}), /系统凭据存储不可用.*Secret Service/);
    assert.equal(fs.existsSync(file), false);
  }
});

test('validation and failed atomic replacement preserve the existing committed credentials', t => {
  const { file, store } = fixture(t);
  store.save({ origin: firstOrigin, key: firstKey }, {});
  const written = fs.readFileSync(file, 'utf8');
  for (const origin of ['http://first.example.test', `${firstOrigin}/path`, `${firstOrigin}/?q=1`, `${firstOrigin}/#anchor`]) {
    assert.throws(() => store.save({ origin, key: nextKey }, {}), /请输入信令服务的 HTTPS 地址/);
  }

  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === file) throw Object.assign(new Error('test publication failure'), { code: 'EIO' });
    return rename(from, to);
  };
  try {
    assert.throws(() => store.save({ origin: nextOrigin, key: nextKey }, {}), /无法保存手机公网信令配置/);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  assert.deepEqual(store.resolve({}).connection, { origin: firstOrigin, key: firstKey });
  assert.deepEqual(store.save({ origin: 'http://127.0.0.1:7951/', key: nextKey }, {}).connection,
    { origin: 'http://127.0.0.1:7951', key: nextKey });
});

test('official defaults do not require a keyring and removing an override restores official pairing on all desktop platforms', t => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { store, storage } = fixture(t, platform, firstOrigin);
    const settings = { source: 'official', hasKey: false };
    assert.deepEqual(store.resolve({}, false), { settings });
    assert.deepEqual(store.resolve({}), { settings, connection: { origin: firstOrigin, official: true } });
    assert.equal(storage.probes, 0);
    const saved = store.save({ origin: nextOrigin, key: nextKey }, {});
    assert.equal(saved.settings.source, 'saved');
    assert.deepEqual(store.resolve({}), saved);
    assert.deepEqual(store.save(null, {}), { settings, connection: { origin: firstOrigin, official: true } });
  }
});

test('an unchanged deployment retains its registration and late callbacks cannot change a new deployment', async t => {
  const { store } = fixture(t);
  const server = new WebAccessServer();
  const stunOverride = process.env.MUSTER_MOBILE_STUN_URLS;
  delete process.env.MUSTER_MOBILE_STUN_URLS;
  t.after(() => {
    if (stunOverride === undefined) delete process.env.MUSTER_MOBILE_STUN_URLS;
    else process.env.MUSTER_MOBILE_STUN_URLS = stunOverride;
  });
  server.ctx = {};
  server.rendezvousSettingsStore = () => ({ save: change => store.save(change, {}) });
  server.httpServer = { address: () => ({ address: '127.0.0.1', port: 7950 }) };
  const existing = [{ id: 'previous-grant', name: 'Test Phone', pairedAt: 1, connected: true }];
  const host = { id: 'a'.repeat(32) };
  let stun = [];
  let signalRoutes;
  const mobile = {
    host, list: () => existing,
    setStunUrls: urls => { stun = urls; },
    refreshSignalRoutes: () => { signalRoutes = { endpoints: server.mobileEndpoints('configured'), stunUrls: stun }; },
    createInvite: endpoint => ({ endpoint, stun }),
    pendingInviteId: () => undefined,
    cancelInvite: () => false,
    stopAdmission() { assert.fail('changing signaling should not stop direct mobile connections'); },
  };
  server.mobile = mobile;
  const lan = 'http://127.0.0.1:7950/mobile/v1/connect';
  const firstPublic = `${firstOrigin}/mobile/v1/connect`;
  const secondPublic = `${nextOrigin}/mobile/v1/connect`;

  assert.equal(server.saveMobileRendezvous({ origin: firstOrigin, key: firstKey }).rendezvousReady, false);
  assert.deepEqual(signalRoutes.endpoints, [lan, firstPublic], 'paired phones should learn the pending configured endpoint');
  assert.equal((await server.createMobileInvite()).endpoint, lan);
  const first = registrations[0];
  first.options.onStatus({ ready: true });
  assert.equal((await server.createMobileInvite()).endpoint, firstPublic);
  assert.equal((await server.createMobileInvite(lan)).endpoint, lan);
  await assert.rejects(server.createMobileInvite('https://other.example.test/mobile/v1/connect'));
  assert.equal(server.saveMobileRendezvous({ origin: 'https://FIRST.example.test/' }).rendezvousReady, true);
  assert.equal(registrations.length, 1);
  assert.equal(first.stopped, false);
  assert.equal(server.saveMobileRendezvous({ origin: nextOrigin, key: nextKey }).rendezvousReady, false);
  assert.equal(first.stopped, true);
  assert.equal(registrations[1].options.hostId, host.id);
  first.options.onStatus({ ready: true });
  assert.equal(server.getMobileStatus().rendezvousReady, false);
  assert.equal((await server.createMobileInvite()).endpoint, lan);
  assert.deepEqual(signalRoutes.endpoints, [lan, secondPublic]);

  registrations[1].options.onStatus({ ready: true });
  first.options.onStatus({ ready: false, reason: 'unavailable' });
  assert.equal(server.getMobileStatus().rendezvousReady, true);
  assert.equal((await server.createMobileInvite()).endpoint, secondPublic);
  const advertised = signalRoutes;
  registrations[1].options.onStatus({ ready: false, reason: 'unavailable' });
  assert.equal((await server.createMobileInvite()).endpoint, lan);
  assert.equal(signalRoutes, advertised, 'transient WSS status must not announce that the configuration was cleared');
  assert.deepEqual(server.mobileEndpoints('configured'), [lan, secondPublic]);
  assert.deepEqual(stun, ['stun:stun.cloudflare.com:3478']);
  assert.equal(server.mobile, mobile);
  assert.deepEqual(server.getMobileStatus().devices, existing);

  assert.equal(server.saveMobileRendezvous(null).rendezvousReady, false);
  assert.equal(registrations[1].stopped, true);
  registrations[1].options.onStatus({ ready: true });
  assert.equal(server.getMobileStatus().rendezvousReady, false);
  assert.deepEqual(stun, []);
  assert.deepEqual(signalRoutes, { endpoints: [lan], stunUrls: [] });
});

test('dual official registration isolates keys and readiness, and self-hosted mode removes both', async t => {
  const saved = process.env.MUSTER_MOBILE_CN_ENABLED;
  const stun = process.env.MUSTER_MOBILE_STUN_URLS;
  t.after(() => {
    if (saved === undefined) delete process.env.MUSTER_MOBILE_CN_ENABLED;
    else process.env.MUSTER_MOBILE_CN_ENABLED = saved;
    if (stun === undefined) delete process.env.MUSTER_MOBILE_STUN_URLS;
    else process.env.MUSTER_MOBILE_STUN_URLS = stun;
  });
  process.env.MUSTER_MOBILE_CN_ENABLED = '1';
  delete process.env.MUSTER_MOBILE_STUN_URLS;
  const server = new WebAccessServer();
  const orig = 'https://muster-mobile-signaling.1479406235.workers.dev';
  const cn = 'https://signal.musterconsole.cn';
  const path = '/mobile/v1/connect';
  const lan = 'http://192.168.0.2:7950' + path;
  const options = { connection: { official: true, origin: orig }, settings: { source: 'official', hasKey: false } };
  const grants = new Map();
  let ice;
  server.httpServer = { address: () => ({ address: '192.168.0.2', port: 7950 }) };
  server.mobile = {
    host: { id: 'a'.repeat(32) }, list: () => [],
    officialRegistrationKey: origin => origin === orig ? firstKey : nextKey,
    pendingInviteId: () => undefined,
    setStunUrls: urls => { ice = urls; }, refreshSignalRoutes: () => {},
    setTurnGrant: (endpoint, value) => value ? grants.set(endpoint, value) : grants.delete(endpoint),
    createInvite: (endpoint, rest = []) => [endpoint, ...rest.filter(other => other !== endpoint)]
  };
  const start = registrations.length;
  server.applyMobileRendezvous(options);
  assert.equal(registrations.length, start, 'no idle, unpaired outbound connections');
  server.applyMobileRendezvous(options, true);
  const [global, regional] = registrations.slice(start);
  assert.deepEqual(ice, ['stun:turn.musterconsole.cn:3478', 'stun:stun.cloudflare.com:3478']);
  assert.deepEqual([global.options.baseUrl, regional.options.baseUrl], [orig, cn]);
  assert.notEqual(global.options.key, regional.options.key);
  regional.options.onStatus({ ready: true });
  global.options.onStatus({ ready: false, reason: 'unavailable' });
  assert.equal(server.getMobileStatus().rendezvousReady, true);
  assert.deepEqual(server.mobileEndpoints(), [lan, cn + path]);
  assert.deepEqual(server.mobileEndpoints('configured'), [lan, orig + path, cn + path]);
  assert.deepEqual(await server.createMobileInvite(), [cn + path, orig + path, lan]);
  assert.deepEqual(await server.createMobileInvite(cn + path), [cn + path]);
  regional.options.onTurnGrant({ id: 'temp' });
  assert.equal(grants.size, 1);
  server.applyMobileRendezvous({ settings: { source: 'saved', hasKey: true }, connection: { origin: firstOrigin, key: firstKey } });
  assert.equal(grants.size, 0);
  assert.ok(global.stopped && regional.stopped);
  assert.equal(registrations.length, start + 3);
  assert.deepEqual(server.mobileEndpoints('configured'), [lan, firstOrigin + path]);
  regional.options.onTurnGrant({ id: 'stale' });
  regional.options.onStatus({ ready: true });
  assert.equal(grants.size, 0);
  assert.equal(server.getMobileStatus().rendezvousReady, false);
  // A build-time rollout can be disabled locally without touching credentials.
  process.env.MUSTER_MOBILE_CN_ENABLED = '0';
  server.applyMobileRendezvous(options, true);
  assert.deepEqual(server.mobileEndpoints('configured'), [lan, orig + path]);
  assert.deepEqual(ice, ['stun:stun.cloudflare.com:3478']);
  server.stopMobileRendezvous();
});
