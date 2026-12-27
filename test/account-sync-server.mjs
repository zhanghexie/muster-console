import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createAccountServer } from '../apps/account-sync/server.mjs';
import { exportAccounts } from '../apps/account-sync/backup.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

const token = () => randomBytes(32).toString('base64url');
const hash = s => createHash('sha256').update(s).digest('base64url');
const publicKey = generateKeyPairSync('rsa', { modulusLength: 3072 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
const email = 'fixture@example.test';
async function service(t, overrides = {}, backupFrom) {
  let time = Date.now();
  const codes = new Map();
  const fixture = createTemporaryFixture('muster-sync-');
  t.after(() => fixture[Symbol.asyncDispose]());
  const database = path.join(fixture.path, 'sync.sqlite');
  // Each server owns its files, even when another server is restored from its live backup.
  if (backupFrom) await exportAccounts(backupFrom, database);
  const config = { database, pepper: token(), now: () => time,
    sendCode: (address, code) => { if (address.startsWith('fail')) throw new Error(code); codes.set(address, code); } };
  let server, origin;
  async function start() {
    server = createAccountServer({ ...config, ...overrides });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() { await new Promise(resolve => server.close(resolve)); }
  await start();
  fixture.defer(stop);
  async function post(route, data, session, status = 200) {
    const res = await fetch(origin + '/v1/' + route, { method: 'POST', headers: {
      'content-type': 'application/json', ...(session ? { authorization: 'Bearer ' + session } : {})
    }, body: JSON.stringify(data) });
    const json = await res.json();
    assert.equal(res.status, status, route + ' returned ' + res.status + ' ' + (json.error ?? ''));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return json;
  }
  const verify = (value, status) => post('login', { email, code: value, publicKey, challenge: token(), label: 'Computer' }, null, status);
  async function login(email) {
    await post('code', { email });
    return post('login', { email, code: codes.get(email), publicKey, challenge: token(), label: 'Computer' });
  }
  return { post, verify, codes, login, database, tick(ms = 61000) { time += ms; }, async restart(offline) {
    await stop();
    if (offline) offline(database);
    await start();
  } };
}
test('one-time codes expire, have attempt and delivery limits, survive restart and reveal no mail errors', async t => {
  const { post, verify, codes, tick, restart } = await service(t);
  assert.deepEqual(await post('code', { email: 'fail@example.test' }, null, 503), { error: 'mail' });
  await post('code', { email: email.toUpperCase() });
  const code = codes.get(email);
  await post('code', { email }, null, 429);
  await restart();
  await post('code', { email }, null, 429);
  for (let i = 0; i < 5; i++) await verify(code === '00000000' ? '11111111' : '00000000', 401);
  await verify(code, 401);
  tick();
  await post('code', { email });
  tick(300001);
  await verify(codes.get(email), 401);
  await post('code', { email });
  await verify(codes.get(email));
  await verify(codes.get(email), 401);
});
test('pilot can restrict recipients and bound mail deliveries globally across restarts', async t => {
  const next = 'second@example.test';
  const { post, codes, restart, tick } = await service(t, { dailyMailLimit: 1, allowedEmails: [email.toUpperCase(), next] });
  assert.deepEqual(await post('code', { email: 'other@example.test' }, null, 403), { error: 'invitation' });
  assert.equal(codes.size, 0);
  await post('code', { email });
  await restart();
  await post('code', { email: next }, null, 429);
  assert.equal(codes.size, 1);
  tick(86400001);
  await post('code', { email: next });
  assert.equal(codes.size, 2);
});

test('a failed resend leaves the previous unexpired code usable without extending its lifespan or attempts', async t => {
  let oldCode;
  const { post, verify, tick } = await service(t, { sendCode(_email, code) {
    if (oldCode) throw new Error('temporary SMTP failure');
    oldCode = code;
  } });
  await post('code', { email });
  tick();
  await post('code', { email }, null, 503);
  await verify(oldCode);
  await verify(oldCode, 401);
  oldCode = undefined;
  tick();
  await post('code', { email });
  tick(240000);
  await post('code', { email }, null, 503);
  tick();
  await verify(oldCode, 401);
});

test('the pilot lifetime limit includes failed sends and survives restarts, clock changes and sanitized backup', async t => {
  let attempts = 0;
  const { post, restart, tick, database } = await service(t, { totalMailLimit: 2, sendCode() {
    if (++attempts === 1) throw new Error('rejected');
  } });
  await post('code', { email }, null, 503);
  tick(86400001);
  await post('code', { email });
  tick(2 * 86400000);
  await restart();
  assert.deepEqual(await post('code', { email }, null, 429), { error: 'quota' });
  assert.equal(attempts, 2);
  const mirror = await service(t, { totalMailLimit: 2, sendCode() { attempts++; } }, database);
  assert.notEqual(path.dirname(mirror.database), path.dirname(database));
  await mirror.post('code', { email }, null, 429);
  assert.equal(attempts, 2);
});

test('sessions expire after inactivity while signed-in computers can keep syncing', async t => {
  const { post, login, tick } = await service(t);
  const a = await login(email);
  tick();
  const b = await login(email);
  tick(60 * 86400000);
  await post('read', {}, a.session);
  tick(31 * 86400000);
  await post('read', {}, b.session, 401);
  const snapshot = await post('read', {}, a.session);
  assert.deepEqual(snapshot.devices.map(d => d.id), [a.device]);
});

test('authenticated snapshots, conditional writes, account isolation, stale device, rotation, deletion', async t => {
  const { post, login, database, tick, restart, codes } = await service(t);
  const a = await login(email);
  tick();
  const b = await login(email);
  const c = await login('else@example.test');
  const proof = token();
  const grant = d => ({ device: d.device, wrapped: randomBytes(384).toString('base64url') });
  const vault = { id: token(), sealed: token(), grants: [grant(a), grant(b)] };
  const body = { revision: 0, verifier: hash(proof), vault };
  await post('read', {}, null, 401);
  await post('write', { ...body, vault: { ...vault, apiKey: 'mock' } }, a.session, 400);
  await post('write', { ...body, vault: { ...vault, grants: [grant(a), grant(c)] } }, a.session, 400);
  const saved = await post('write', body, a.session);
  assert.equal(saved.revision, 1);
  assert.equal(saved.session, undefined);
  await restart();
  assert.deepEqual((await post('read', {}, b.session)).vault, vault);
  const unchanged = await post('read', { revision: 1 }, b.session);
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.vault, undefined);
  assert.equal(unchanged.devices.length, 2);
  assert.deepEqual((await post('read', { revision: 0 }, b.session)).vault, vault);
  assert.equal((await post('read', {}, c.session)).vault, null);
  await post('write', body, b.session, 409);
  await post('write', { ...body, revision: 1, proof: token() }, a.session, 403);
  const next = { ...body, revision: 1, proof, vault: { ...vault, sealed: token() } };
  await post('write', next, a.session);
  await post('write', next, b.session, 409);
  const rotate = { ...next, revision: 2, remove: b.device, vault: { ...vault, grants: [grant(a)] } };
  await post('write', rotate, a.session, 400);
  await post('read', {}, b.session);
  await post('write', { ...rotate, verifier: hash(token()) }, a.session);
  await post('read', {}, b.session, 401);
  await post('write', { ...rotate, remove: undefined, revision: 3 }, a.session, 403);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM history').get().n, 0);
    assert.equal(db.prepare('SELECT session FROM devices WHERE id=?').get(a.device).session, hash(a.session));
    await post('delete', { revision: 3, code: '00000000' }, a.session, 401);
    tick();
    await post('code', { email });
    await post('delete', { revision: 3, code: codes.get(email) }, a.session, 401);
    tick();
    await post('code', { email }, a.session);
    await post('delete', { revision: 3, code: codes.get(email) }, a.session);
    await post('read', {}, a.session, 401);
    assert.equal(db.prepare('SELECT count(*) AS n FROM accounts WHERE email=?').get(email).n, 0);
    await post('read', {}, c.session);
    tick(91 * 86400000);
    await post('read', {}, c.session, 401);
  } finally { db.close(); }
});

const fixtureCredential = () => ({ kdf: 'scrypt-v1', auth: token(), salt: token(), wrapped: randomBytes(60).toString('base64url') });
const fields = () => ({ email, publicKey, label: 'Isolated desktop', challenge: token() });
async function registration(api) {
  await api.post('code', { email, purpose: 'register' });
  const credential = fixtureCredential(), proof = token();
  const request = { ...fields(), method: 'register', code: api.codes.get(email), verifier: hash(proof), credential };
  await api.verify(request.code, 401); // A registration code cannot start a legacy session.
  await api.post('login', { ...request, credential: { ...credential, kdf: 'unknown' } }, null, 400);
  const account = await api.post('login', request);
  const { auth, ...envelope } = credential;
  assert.deepEqual(account.password, envelope);
  assert.ok(!JSON.stringify(account).includes(auth));
  const vault = { id: token(), sealed: token(), grants: [{ device: account.device, wrapped: randomBytes(384).toString('base64url') }] };
  const body = { vault, verifier: request.verifier, proof, revision: 0 };
  await api.post('write', { ...body, proof: undefined }, account.session, 403);
  await api.post('write', body, account.session);
  return { account, body: { ...body, revision: 1 }, login: { ...fields(), method: 'password', salt: credential.salt, auth } };
}

test('password account rejects legacy login, unauthenticated changes, OTP reuse and implicit reset', async t => {
  const api = await service(t, { allowedEmails: [email] });
  const { post, codes, tick } = api;
  const parameters = () => post('login', { email, method: 'parameters' });
  const missing = await parameters();
  assert.deepEqual(missing, await parameters());
  assert.deepEqual(Object.keys(missing), ['salt']);
  await post('code', { email, purpose: 'legacy' }, null, 409);
  const { account: a, body, login } = await registration(api);
  assert.notEqual((await parameters()).salt, missing.salt);
  await api.restart();
  assert.deepEqual(await parameters(), { salt: login.salt });
  assert.deepEqual(await post('code', { email }, null, 403), { error: 'password_required' });
  await post('code', { email, purpose: 'legacy' }, null, 403);
  await api.verify(codes.get(email), 403);
  await post('code', { email, purpose: 'register' }, null, 409);
  await post('code', { email, purpose: 'change' }, null, 400);
  await post('login', { ...login, email: 'uninvited@example.test' }, null, 401);
  await post('write', { ...body, verifier: token() }, a.session, 403);
  const b = await post('login', login);
  const credential = fixtureCredential();
  const change = { ...body, verifier: token(), credential };
  await post('write', { ...change, remove: b.device }, a.session, 403);
  tick();
  await post('code', { email, purpose: 'reset' });
  const code = codes.get(email);
  await post('write', { ...change, changeCode: code }, a.session, 401);
  await post('delete', { code, revision: 1 }, a.session, 401);
  const reset = { ...fields(), method: 'reset', credential, verifier: token(), code };
  await post('login', reset, null, 400);
  await post('login', { ...reset, discardCloud: false }, null, 400);
  assert.deepEqual((await post('read', {}, b.session)).vault, body.vault);
  await post('write', body, a.session);
  await post('login', { ...reset, discardCloud: true }, null, 401); // stale revision
  tick();
  await post('code', { email, purpose: 'reset' });
  const result = await post('login', { ...reset, discardCloud: true, code: codes.get(email) });
  assert.notEqual(result.account, a.account);
  assert.equal(result.vault, null);
  await post('login', login, null, 401);
  await post('read', {}, a.session, 401);
  await post('read', {}, b.session, 401);
  const db = new DatabaseSync(api.database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM account_passwords').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM history').get().n, 0);
  } finally { db.close(); }
});

test('password throttle survives restart and clears on valid device-bound password change', async t => {
  const api = await service(t);
  const { post, codes, tick } = api;
  const { account: a, body, login } = await registration(api);
  const b = await post('login', login);
  const invalid = { ...login, auth: token() };
  for (let i = 0; i < 12; i++) await post('login', invalid, null, 401);
  await api.restart();
  assert.deepEqual(await post('login', login, null, 429), { error: 'rate' });
  tick();
  await post('code', { email, purpose: 'change' }, a.session);
  const credential = fixtureCredential();
  const change = { ...body, changeCode: codes.get(email), verifier: token(), credential };
  await post('write', change, b.session, 401);
  await post('delete', { code: change.changeCode, revision: 1 }, a.session, 401);
  const saved = await post('write', change, a.session);
  assert.equal(saved.devices.length, 1);
  assert.deepEqual((await post('read', {}, a.session)).password, saved.password);
  await post('read', {}, b.session, 401);
  await post('login', login, null, 401);
  const next = await post('login', { ...login, auth: credential.auth, salt: credential.salt });
  assert.equal(next.account, a.account);
  await post('write', { ...change, revision: 2 }, a.session, 401);
});

test('upgrading a legacy database adds password storage without changing sessions, vaults or mail counters', async t => {
  const api = await service(t, { totalMailLimit: 1 });
  const a = await api.login(email);
  const vault = { id: token(), sealed: token(), grants: [{ device: a.device, wrapped: randomBytes(384).toString('base64url') }] };
  const original = await api.post('write', { revision: 0, verifier: hash(token()), vault }, a.session);
  await api.restart(database => {
    // Recreate the pre-password schema only inside the disposable test directory.
    const legacy = new DatabaseSync(database);
    try { legacy.exec('DROP TABLE account_passwords'); } finally { legacy.close(); }
  });
  assert.deepEqual(await api.post('read', {}, a.session), original);
  api.tick();
  assert.deepEqual(await api.post('code', { email, purpose: 'change' }, a.session, 429), { error: 'quota' });
  const db = new DatabaseSync(api.database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM account_passwords').get().n, 0);
    assert.equal(db.prepare('SELECT attempts FROM mail_usage').get().attempts, 1);
  } finally { db.close(); }
});
