import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

// A disposable loopback SMTP endpoint. No test key, certificate or SMTP password is checked in.
function disposableCertificate(t, dir) {
  const config = path.join(dir, 'localhost.cnf');
  writeFileSync(config, '[req]\ndistinguished_name=subject\nprompt=no\nx509_extensions=ext\n[subject]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n');
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-config', config, '-keyout', 'fixture.key', '-out', 'fixture.pem'], { cwd: dir, windowsHide: true, timeout: 10000 });
  if (result.error?.code === 'ENOENT') {
    t.skip('Install OpenSSL and add it to PATH to run the TLS mail integration test.');
    return;
  }
  assert.equal(result.status, 0, 'Could not generate an ephemeral loopback certificate');
  return { cert: readFileSync(path.join(dir, 'fixture.pem')), key: readFileSync(path.join(dir, 'fixture.key')) };
}

for (const flow of ['login', 'register']) test(
  'account service CLI verifies SMTP without delivery and sends one usable TLS code for ' + flow,
  { timeout: 30000 }, async t => {
  // Dispose the CLI and SMTP server before removing the working directory and SQLite files.
  await using fixture = createTemporaryFixture('muster-smtp-');
  const dir = fixture.path;
  const identity = disposableCertificate(t, dir);
  if (!identity) return;
  const password = randomBytes(24).toString('hex');
  const email = 'probe@example.test';
  const messages = [];
  const recipients = [];
  const sockets = new Set();
  let authentications = 0;
  const smtp = tls.createServer(identity, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let buffer = '', content, authorized = false;
    const reply = line => socket.write(line + '\r\n');
    reply('220 localhost ESMTP');
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n'), line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (content !== undefined) {
          if (line === '.') { messages.push(content); content = undefined; reply('250 accepted'); }
          else content += line + '\r\n';
        } else if (line.startsWith('EHLO ')) reply('250-localhost\r\n250 AUTH PLAIN');
        else if (line.startsWith('AUTH PLAIN ')) {
          authorized = Buffer.from(line.slice(11), 'base64').toString() === '\0fixture\0' + password;
          if (authorized) authentications++;
          reply(authorized ? '235 ok' : '535 Rejected ' + password);
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else if (!authorized) reply('530 authenticate first');
        else if (line.startsWith('MAIL FROM:')) reply('250 ok');
        else if (line.startsWith('RCPT TO:')) { recipients.push(line); reply('250 accepted'); }
        else if (line === 'DATA') { content = ''; reply('354 send data'); }
        else reply('500 unsupported');
      }
    });
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  fixture.defer(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => smtp.close(resolve));
  });
  const reserve = net.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const database = path.join(dir, 'probe.sqlite');
  const cli = fileURLToPath(new URL('../apps/account-sync/start.mjs', import.meta.url));
  const env = {
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
    HOME: dir, USERPROFILE: dir, MUSTER_SYNC_DATABASE: database, MUSTER_SYNC_PORT: String(port),
    MUSTER_SYNC_SMTP_HOST: '127.0.0.1', MUSTER_SYNC_SMTP_PORT: String(smtp.address().port),
    MUSTER_SYNC_FROM: 'noreply@example.test', MUSTER_SYNC_ALLOWED_EMAILS: email + ',other@example.test',
    MUSTER_SYNC_DAILY_MAIL_LIMIT: '5', MUSTER_SYNC_TOTAL_MAIL_LIMIT: '1',
    MUSTER_SYNC_SMTP_USER: 'fixture', MUSTER_SYNC_SMTP_PASSWORD: password,
    MUSTER_SYNC_PEPPER: randomBytes(32).toString('base64url')
  };
  const logs = [];
  function run(args) {
    const child = spawn(process.execPath, [cli, ...args], { env, cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => logs.push(chunk.toString()));
    child.stderr.on('data', chunk => logs.push(chunk.toString()));
    return child;
  }
  const verify = async () => (await once(run(['--verify-mail']), 'close'))[0];
  assert.equal(await verify(), 1, 'untrusted certificate must fail');
  assert.equal(authentications, 0);
  env.NODE_EXTRA_CA_CERTS = path.join(dir, 'fixture.pem');
  env.MUSTER_SYNC_SMTP_PASSWORD = 'wrong-fixture-value';
  assert.equal(await verify(), 1);
  env.MUSTER_SYNC_SMTP_PASSWORD = password;
  assert.equal(await verify(), 0);
  assert.equal(authentications, 1);
  assert.equal(messages.length, 0);
  assert.equal(existsSync(database), false);
  const instance = run([]);
  fixture.defer(async () => {
    if (instance.exitCode === null && instance.signalCode === null) {
      const closed = once(instance, 'close');
      instance.kill('SIGTERM');
      await closed;
    }
  });
  const first = await Promise.race([once(instance.stdout, 'data'), once(instance, 'exit')]);
  assert.match(String(first[0]), /listening on loopback/);
  const post = address => fetch('http://127.0.0.1:' + port + '/v1/code', { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: address, ...(flow === 'register' && { purpose: 'register' }) }) });
  assert.equal((await post('uninvited@example.test')).status, 403);
  assert.deepEqual(await (await post(email)).json(), {});
  assert.equal((await post(email)).status, 429);
  const blocked = await post('other@example.test');
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), { error: 'quota' });
  assert.equal(authentications, 2);
  assert.deepEqual(recipients, ['RCPT TO:<' + email + '>']);
  assert.equal(messages.length, 1);
  const [headers, ...body] = messages[0].split('\r\n\r\n');
  const text = /Content-Transfer-Encoding: base64/i.test(headers)
    ? Buffer.from(body.join(''), 'base64').toString('utf8')
    : body.join('\r\n\r\n').replace(/=\r\n/g, '');
  assert.match(text, flow === 'register' ? /Create account/i : /Sign in/i);
  const code = text.match(/code is (\d{8})/i)?.[1];
  assert.ok(code, 'message includes an eight-digit code');
  assert.match(text, /5 minutes/);
  const publicKey = generateKeyPairSync('rsa', { modulusLength: 3072 }).publicKey
    .export({ format: 'der', type: 'spki' }).toString('base64url');
  const token = (length = 32) => randomBytes(length).toString('base64url');
  const credential = { kdf: 'scrypt-v1', auth: token(), salt: token(), wrapped: token(60) };
  const login = await fetch('http://127.0.0.1:' + port + '/v1/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ email, code, publicKey, challenge: token(), label: 'CLI',
      ...(flow === 'register' && { method: 'register', verifier: token(), credential }) })
  });
  assert.equal(login.status, 200);
  const { session, password: envelope } = await login.json();
  if (flow === 'register') {
    assert.equal(envelope.salt, credential.salt);
    assert.equal(envelope.auth, undefined);
  } else assert.equal(envelope, undefined);
  assert.equal(session?.length, 43);
  for (const secret of [password, 'wrong-fixture-value', email, code, env.MUSTER_SYNC_PEPPER, session, credential.auth, credential.wrapped]) {
    assert.equal(logs.join('').includes(secret), false, 'CLI logs contain a verification or delivery secret');
  }
});
