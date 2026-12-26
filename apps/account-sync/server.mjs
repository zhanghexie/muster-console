import { createServer } from 'node:http';
import { createHash, createHmac, createPublicKey, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isIP } from 'node:net';

const minute = 60_000;
const day = minute * 1440;
const token = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('base64url');
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isId = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => isObject(value) && Object.keys(value).every(key => keys.includes(key));
class Reject extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function check(ok, status = 400, code = 'invalid') { if (!ok) throw new Reject(status, code); }
function emailAddress(raw) {
  check(typeof raw === 'string' && raw.length <= 254);
  const email = raw.trim().toLowerCase();
  check(/^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) && !email.includes('..'));
  return email;
}
function isDeviceKey(value) {
  if (typeof value !== 'string' || !/^[\w-]{500,600}$/.test(value)) return false;
  try {
    const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(value, 'base64url') });
    return key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails?.modulusLength === 3072 &&
      key.asymmetricKeyDetails.publicExponent === 65537n && key.export({ format: 'der', type: 'spki' }).toString('base64url') === value;
  } catch { return false; }
}
function validateVault(vault, ids, self) {
  check(only(vault, ['id', 'sealed', 'grants']) && isId(vault.id));
  check(typeof vault.sealed === 'string' && vault.sealed.length <= 1024 * 1024 && /^[\w-]{40,}$/.test(vault.sealed));
  check(Array.isArray(vault.grants) && vault.grants.length <= ids.size);
  for (const grant of vault.grants) {
    check(only(grant, ['device', 'wrapped']) && ids.delete(grant.device) &&
      typeof grant.wrapped === 'string' && /^[\w-]{512}$/.test(grant.wrapped));
  }
  check(!ids.has(self));
}

function checkCredential(value) {
  check(only(value, ['kdf', 'salt', 'wrapped', 'auth']) && value.kdf === 'scrypt-v1' && isId(value.salt) &&
    isId(value.auth) && typeof value.wrapped === 'string' && /^[\w-]{80}$/.test(value.wrapped));
}
const authDigest = (salt, auth) => hash('muster/account-auth/v1/' + salt + '/' + auth);

async function readJson(request, limit) {
  check(request.headers['content-type']?.split(';')[0].trim() === 'application/json', 415);
  check(!request.headers['content-encoding'], 415);
  check(!(Number(request.headers['content-length']) > limit), 413, 'too_large');
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    check(size <= limit, 413, 'too_large');
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString()); }
  catch { throw new Reject(400, 'invalid'); }
}

/** Passwords and unwrapped vault keys stay in the desktop app. sendCode is mandatory even in development. */
export function createAccountServer({
  database, pepper, sendCode, now = Date.now, trustLocalProxy = false, dailyMailLimit = 100, totalMailLimit = 100, allowedEmails
}) {
  if (!database || !isId(pepper) || typeof sendCode !== 'function') throw new Error('Account server requires a database, random pepper and mail transport.');
  if (!Number.isSafeInteger(dailyMailLimit) || dailyMailLimit < 1) throw new Error('Invalid daily mail budget.');
  if (!Number.isSafeInteger(totalMailLimit) || totalMailLimit < 0) throw new Error('Invalid cumulative mail budget.');
  const recipients = allowedEmails && new Set(allowedEmails.map(emailAddress));
  const sending = new Set();
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL DEFAULT 0, vault TEXT, verifier TEXT
    );
    CREATE TABLE IF NOT EXISTS account_passwords (
      account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      salt TEXT NOT NULL, wrapped TEXT NOT NULL, authDigest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      label TEXT NOT NULL, publicKey TEXT NOT NULL, challenge TEXT NOT NULL, session TEXT UNIQUE NOT NULL, seen INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS devices_owner ON devices(account);
    CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, digest TEXT NOT NULL, sent INTEGER NOT NULL, remaining INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS budgets (id TEXT PRIMARY KEY, until INTEGER NOT NULL, remaining INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mail_usage (
      id INTEGER PRIMARY KEY CHECK(id = 1), attempts INTEGER NOT NULL CHECK(attempts >= 0)
    );
    INSERT OR IGNORE INTO mail_usage VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS history (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, revision INTEGER NOT NULL, sealed TEXT NOT NULL,
      saved INTEGER NOT NULL, PRIMARY KEY(account,revision)
    );`);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  let lastPrune = -Infinity;
  function prune(time) {
    if (time - lastPrune < minute) return;
    run('DELETE FROM codes WHERE sent <= ?', time - 5 * minute);
    run('DELETE FROM budgets WHERE until <= ?', time);
    run('DELETE FROM history WHERE saved <= ?', time - 7 * day);
    run('DELETE FROM devices WHERE expires <= ?', time);
    lastPrune = time;
  }
  function budget(id, count, interval, time) {
    const passed = get(`INSERT INTO budgets VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
      remaining = CASE WHEN until <= ? THEN excluded.remaining ELSE remaining - 1 END,
      until = CASE WHEN until <= ? THEN excluded.until ELSE until END
      WHERE remaining > 0 OR until <= ? RETURNING remaining`, hash(id), time + interval, count - 1, time, time, time);
    check(passed, 429, 'rate');
  }
  const codeDigest = (email, code, context) => createHmac('sha256', pepper)
    .update(context + '\0' + email + '\0' + code).digest('base64url');
  function consume(email, code, time, context) {
    check(typeof code === 'string' && /^\d{8}$/.test(code), 401, 'code');
    // Attempt counters must survive a failed match.
    const record = get('UPDATE codes SET remaining=remaining-1 WHERE email=? AND sent>? AND remaining>0 RETURNING digest',
      email, time - 5 * minute);
    check(record && equal(record.digest, codeDigest(email, code, context)), 401, 'code');
    run('DELETE FROM codes WHERE email=?', email);
  }
  function authenticate(request, time) {
    const bearer = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? '');
    check(bearer, 401, 'session');
    const columns = request.url === '/v1/write' ? 'accounts.*' : 'accounts.id,accounts.email,accounts.revision';
    const row = get(`SELECT ${columns}, devices.id AS device, devices.seen FROM devices
      JOIN accounts ON accounts.id=devices.account WHERE session=? AND expires>?`, hash(bearer[1]), time);
    check(row, 401, 'session');
    if (time - row.seen >= minute) run('UPDATE devices SET seen=?, expires=? WHERE id=?', time, time + 90 * day, row.device);
    return row;
  }
  const passwordRow = id => get('SELECT salt,wrapped,authDigest FROM account_passwords WHERE account=?', id);
  function saveCredential(id, credential) {
    run('INSERT OR REPLACE INTO account_passwords(account,salt,wrapped,authDigest) VALUES (?,?,?,?)',
      id, credential.salt, credential.wrapped, authDigest(credential.salt, credential.auth));
  }
  function snapshot(account, device, time, current) {
    const { revision } = get('SELECT revision FROM accounts WHERE id=?', account);
    const devices = db.prepare('SELECT id,label,publicKey,challenge,seen FROM devices WHERE account=? AND expires>? ORDER BY seen DESC').all(account, time);
    // Adding a pending device or signing out changes the device list independently of the vault.
    if (current === revision) return { account, device, revision, devices, unchanged: true };
    const { vault } = get('SELECT vault FROM accounts WHERE id=?', account);
    const password = passwordRow(account);
    return { account, device, revision, vault: vault ? JSON.parse(vault) : null, devices,
      ...(password && { password: { kdf: 'scrypt-v1', salt: password.salt, wrapped: password.wrapped } }) };
  }
  function update(owner, data, time) {
    const { id, device, revision, verifier } = owner;
    check(data.revision === revision, 409, 'changed');
    if (verifier) check(isId(data.proof) && equal(hash(data.proof), verifier), 403, 'locked');
    else check(!data.proof);
    const password = passwordRow(id);
    // Changing credentials requires a separate, device-bound email code and an
    // authenticated write. A normal sync must never drop the password envelope.
    if (data.changeCode !== undefined) {
      check(data.remove === undefined && data.verifier !== verifier && data.credential.salt !== password?.salt);
      run('DELETE FROM devices WHERE account=? AND id<>?', id, device);
      saveCredential(id, data.credential);
      // A verified change must not leave the new password locked out by old attempts.
      run('DELETE FROM budgets WHERE id=?', hash('password/' + owner.email));
    } else if (data.credential !== undefined) {
      checkCredential(data.credential);
      check(password && data.remove !== undefined && data.verifier !== verifier &&
        password.salt === data.credential.salt &&
        equal(password.authDigest, authDigest(password.salt, data.credential.auth)), 403, 'credentials');
      saveCredential(id, data.credential);
    } else if (password) {
      check(data.verifier === verifier, 403, 'locked');
    }
    if (data.remove !== undefined) {
      check(data.remove !== device && isId(data.remove));
      check(run('DELETE FROM devices WHERE id=? AND account=?', data.remove, id).changes === 1, 409, 'changed');
      check(data.verifier !== verifier || !owner.vault ||
        !JSON.parse(owner.vault).grants.some(grant => grant.device === data.remove));
    }
    const ids = new Set(db.prepare('SELECT id FROM devices WHERE account=? AND expires>?').all(id, time).map(d => d.id));
    validateVault(data.vault, ids, device);
    check(isId(data.verifier));
    check(data.discardHistory === undefined || typeof data.discardHistory === 'boolean');
    if (owner.vault && verifier && data.verifier === verifier && !data.discardHistory) {
      const previous = JSON.parse(owner.vault);
      check(data.vault.id === previous.id);
      run('INSERT INTO history VALUES (?, ?, ?, ?)', id, revision, previous.sealed, time);
      run('DELETE FROM history WHERE account=? AND revision<=?', id, revision - 5);
    } else {
      run('DELETE FROM history WHERE account=?', id);
    }
    check(run('UPDATE accounts SET vault=?, verifier=?, revision=revision+1 WHERE id=? AND revision=?',
      JSON.stringify(data.vault), data.verifier, id, revision).changes === 1, 409, 'changed');
    return snapshot(id, device, time);
  }

  async function handle(request) {
    if (request.method === 'GET' && request.url === '/health') return { ok: true };
    check(request.method === 'POST' && !request.headers.origin, 403, 'invalid');
    const route = request.url;
    const peer = request.socket.remoteAddress;
    const real = request.headers['x-real-ip'];
    const ip = trustLocalProxy && (peer === '127.0.0.1' || peer === '::1') && typeof real === 'string' && isIP(real) ? real : peer;
    const login = route === '/v1/login' || route === '/v1/code';
    check(login || ['/v1/read', '/v1/write', '/v1/logout', '/v1/delete'].includes(route), 404);
    const data = await readJson(request, route === '/v1/write' ? 1100000 : 4096);
    const time = now();
    prune(time);
    if (login) {
      budget('auth/' + ip, 50, 10 * minute, time);
      const email = emailAddress(data?.email);
      const permitted = !recipients || recipients.has(email);
      const account = get('SELECT id,revision FROM accounts WHERE email=?', email);
      const password = account && passwordRow(account.id);
      if (route === '/v1/login' && data.method === 'parameters') {
        check(only(data, ['method', 'email']));
        // Do not reveal whether a password account exists before authentication.
        const placeholder = createHmac('sha256', pepper).update('unregistered/' + email).digest('base64url');
        return { salt: permitted && password ? password.salt : placeholder };
      }
      if (route === '/v1/code') {
        check(permitted, 403, 'invitation');
        check(only(data, ['email', 'purpose']));
        const owner = request.headers.authorization ? authenticate(request, time) : null;
        check(!owner || owner.email === email, 403, 'invalid');
        const purpose = data.purpose === undefined ? (owner ? 'delete' : 'login') : data.purpose;
        check(owner ? ['change', 'delete'].includes(purpose) : ['register', 'reset', 'login', 'legacy'].includes(purpose));
        if (purpose === 'register') check(!account, 409, 'registered');
        if (purpose === 'reset') check(account, 401, 'credentials');
        if (purpose === 'login' || purpose === 'legacy') {
          check(!password, 403, 'password_required');
          if (purpose === 'legacy') check(account, 409, 'legacy');
        }
        const context = purpose === 'delete' ? 'delete/' + owner.device :
          purpose === 'change' ? 'change/' + owner.device + '/' + owner.revision :
          purpose === 'reset' ? 'reset/' + account.id + '/' + account.revision :
          purpose === 'legacy' ? 'login' : purpose;
        check(sending.size < 4 && !sending.has(email), 429, 'rate');
        budget('mail/' + ip, 15, 10 * minute, time);
        budget('mailbox/' + email, 1, minute, time);
        budget('daily/' + email, 20, day, time);
        budget('mail/all', dailyMailLimit, day, time);
        // Reserve before SMTP. A timeout can happen after the upstream has accepted a message.
        check(run('UPDATE mail_usage SET attempts=attempts+1 WHERE id=1 AND attempts<?', totalMailLimit).changes, 429, 'quota');
        const code = String(randomInt(100000000)).padStart(8, '0');
        sending.add(email);
        try { await sendCode(email, code, purpose === 'legacy' ? 'login' : purpose); }
        catch { throw new Reject(503, 'mail'); }
        finally { sending.delete(email); }
        // Leave the previous code's expiry and attempt counter untouched on delivery failure.
        run('INSERT OR REPLACE INTO codes VALUES (?, ?, ?, 5)', email, codeDigest(email, code, context), time);
        return {};
      }
      check(isId(data.challenge) && isDeviceKey(data.publicKey));
      check(typeof data.label === 'string' && /^[^\p{C}]{1,60}$/u.test(data.label) && data.label.trim());
      const fields = ['email', 'label', 'publicKey', 'challenge'];
      if (data.method === 'password') {
        check(only(data, [...fields, 'method', 'salt', 'auth']) && isId(data.salt) && isId(data.auth));
        budget('password/' + email, 12, 10 * minute, time);
        const matches = equal(password?.authDigest ?? hash('missing'), authDigest(data.salt, data.auth));
        check(permitted && password && password.salt === data.salt && matches, 401, 'credentials');
        run('DELETE FROM budgets WHERE id=?', hash('password/' + email));
      } else if (data.method === 'register' || data.method === 'reset') {
        check(permitted, 403, 'invitation');
        check(only(data, [...fields, 'method', 'code', 'credential', 'verifier', 'discardCloud']) && isId(data.verifier));
        checkCredential(data.credential);
        if (data.method === 'register') {
          check(!account && data.discardCloud === undefined, 409, 'registered');
          consume(email, data.code, time, 'register');
        } else {
          check(account && data.discardCloud === true);
          consume(email, data.code, time, 'reset/' + account.id + '/' + account.revision);
        }
      } else {
        check(permitted, 403, 'invitation');
        check(only(data, [...fields, 'code']));
        check(!password, 403, 'password_required');
        consume(email, data.code, time, 'login');
      }
      return transaction(() => {
        if (data.method === 'reset') {
          check(run('DELETE FROM accounts WHERE id=? AND revision=?', account.id, account.revision).changes === 1, 409, 'changed');
        }
        if (data.method === 'register' || data.method === 'reset') {
          const id = token();
          run('INSERT INTO accounts(id,email,verifier) VALUES (?,?,?)', id, email, data.verifier);
          saveCredential(id, data.credential);
          run('DELETE FROM budgets WHERE id=?', hash('password/' + email));
        } else if (!account) {
          // Preserve the original protocol for clients which predate passwords.
          run('INSERT INTO accounts(id,email) VALUES (?,?)', token(), email);
        }
        const { id } = get('SELECT id FROM accounts WHERE email=?', email);
        check(get('SELECT count(*) AS n FROM devices WHERE account=? AND expires>?', id, time).n < 24, 409, 'devices');
        const device = token(), session = token();
        run('INSERT INTO devices VALUES (?,?,?,?,?,?,?,?)', device, id, data.label.trim(), data.publicKey, data.challenge, hash(session), time, time + 90 * day);
        return { ...snapshot(id, device, time), session };
      });
    }
    const owner = authenticate(request, time);
    budget('session/' + owner.device, 80, minute, time);
    if (route === '/v1/read') {
      check(only(data, ['revision']) && (data.revision === undefined || Number.isSafeInteger(data.revision) && data.revision >= 0));
      return snapshot(owner.id, owner.device, time, data.revision);
    }
    if (route === '/v1/logout') {
      check(only(data, []));
      run('DELETE FROM devices WHERE id=?', owner.device);
      return {};
    }
    if (route === '/v1/delete') {
      check(only(data, ['revision', 'code']) && owner.revision === data.revision, 409, 'changed');
      consume(owner.email, data.code, time, 'delete/' + owner.device);
      run('DELETE FROM accounts WHERE id=? AND revision=?', owner.id, owner.revision);
      return {};
    }
    check(only(data, ['revision', 'proof', 'verifier', 'vault', 'remove', 'discardHistory', 'credential', 'changeCode']));
    if (data.changeCode !== undefined) {
      checkCredential(data.credential);
      check(data.revision === owner.revision, 409, 'changed');
      consume(owner.email, data.changeCode, time, 'change/' + owner.device + '/' + owner.revision);
    }
    return transaction(() => update(owner, data, time));
  }

  const server = createServer({ requestTimeout: 20_000, headersTimeout: 10_000, maxHeaderSize: 8192 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try { response.end(JSON.stringify(await handle(request))); }
    catch (error) {
      response.statusCode = error instanceof Reject ? error.status : 500;
      response.end(JSON.stringify({ error: error instanceof Reject ? error.message : 'server' }));
    }
  });
  server.once('close', () => db.close());
  return server;
}
