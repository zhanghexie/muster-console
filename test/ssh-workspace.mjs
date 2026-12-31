/** Real SSH + HTTP/WS, all addresses owned by this disposable fixture. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { WebSocket, WebSocketServer } from 'ws';
import ssh2 from 'ssh2';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
await using fixture = createTemporaryFixture('ssh-workspace-', { workspaceRoot: root });
const output = path.join(fixture.path, 'test.mjs');
const renderer = path.join(fixture.path, 'renderer');
fs.mkdirSync(path.join(renderer, 'assets'), { recursive: true });
fs.writeFileSync(path.join(renderer, 'index.html'), '<html>Local Workbench</html>');
fs.writeFileSync(path.join(renderer, 'assets', 'entry.js'), '/* local renderer */');
buildSync({
  define: { __dirname: JSON.stringify(path.join(fixture.path, 'main')) },
  stdin: { resolveDir: root, contents: [
    'src/main/sshWorkspace/service.ts', 'src/main/sshWorkspace/transport.ts',
    'src/main/sshWorkspace/profiles.ts', 'src/main/sshWorkspace/bridge.ts',
    'src/main/sshWorkspace/registration.ts', 'src/shared/productIdentity.ts',
    'src/main/ipc/accessPolicy.ts', 'test/helpers/ssh-workspace-server.ts'
  ].map(file => "export * from './" + file + "'").join(';\n') },
  bundle: true, format: 'esm', platform: 'node', packages: 'external', outfile: output
});
const { agentSocket, SshProfiles, parseInput, parseGatewayLink, sshWorkspaceServer, isWebIpcAllowed,
  SshWorkspaces, SshRegistration, discoveryEnabled, PRODUCT_SSH_HOME_DIR, LINK_HEADER } = await import(pathToFileURL(output).href);
const token = randomBytes(24).toString('base64url');
const input = { requestId: randomUUID(), host: '127.0.0.1', port: 22, username: 'demo', auth: 'password',
  link: 'http://192.0.2.20:7950/?token=' + token, rememberLink: false, secret: 'temporary' };
assert.equal(parseInput({ ...input, host: '[::1]' }).host, '::1');
assert.equal(parseInput({ ...input, host: 'My-PC.local', username: 'DOMAIN\\user' }).host, 'my-pc.local');
for (const bad of [{ host: '-oTest' }, { host: 'u@host' }, { host: 'a\nb' }, { keyPath: '/fake' },
  { username: 'a\nb' }, { port: 65536 }, { port: 0 }, { port: 22.5 }, { auth: 'other' }]) {
  assert.throws(() => parseInput({ ...input, ...bad }));
}
assert.deepEqual(parseGatewayLink(input.link), { webPort: 7950, token });
assert.deepEqual(parseGatewayLink(input.link.replace('192.0.2.20:7950', '[::1]:80')), { webPort: 80, token });
for (const bad of [input.link + '&token=another', input.link + '&ws=bad', 'file:///tmp', input.link.replace('7950','0'),
  input.link.replace(':7950', ''), input.link.replace('/?', '/other/../?'), input.link.replace('http://', 'http:/'),
  input.link.replace('/?', '/hook/?'), input.link.replace('192', 'user:pass@192'), input.link + '#unsafe', 'http://x/?token=short']) {
  assert.throws(() => parseGatewayLink(bad));
}
for (const method of ['list', 'connect', 'focus', 'forget', 'disconnect', 'cancel', 'chooseKey', 'hosting', 'discover', 'select']) {
  assert.equal(isWebIpcAllowed('sshWorkspace:' + method, []), false);
}
const pin = 'SHA256:' + randomBytes(32).toString('base64').replace(/=+$/, '');
for (const platform of ['win32', 'darwin', 'linux']) {
  const socket = platform === 'win32' ? '\\\\.\\pipe\\test-ssh-agent' : '/tmp/demo-agent';
  assert.equal(agentSocket(platform, { SSH_AUTH_SOCK: socket }), socket);
  if (platform === 'win32') assert.equal(agentSocket(platform, {}), '\\\\.\\pipe\\openssh-ssh-agent');
  else assert.throws(() => agentSocket(platform, {}), /Agent/);
  const file = path.join(fixture.path, platform + '.json');
  let saved;
  const cipher = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => { saved = value; return Buffer.from('opaque'); },
    decryptString: data => { assert.equal(data.toString(), 'opaque'); return saved; } };
  const store = new SshProfiles(file, cipher, platform);
  const login = store.prepare(input);
  store.save(login, pin, true);
  const list = store.list();
  assert.equal(list[0].hasSavedLink, true);
  assert.ok(!JSON.stringify(list).includes('opaque'));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
  const reload = { ...input, link: undefined, profileId: login.profile.id };
  assert.equal(store.prepare(reload).token, token);
  assert.throws(() => store.prepare({ ...reload, username: 'other' }));
  assert.throws(() => store.prepare({ ...reload, link: input.link.replace(':7950', ':7951') }), /端口/);
  const locked = new SshProfiles(file, { ...cipher, isEncryptionAvailable: () => false }, platform);
  assert.throws(() => locked.save(login, pin, true));
  assert.throws(() => locked.prepare(reload));
  if (platform === 'linux') {
    for (const backend of ['basic_text', 'unknown']) {
      const plain = new SshProfiles(file, { ...cipher, getSelectedStorageBackend: () => backend }, platform);
      assert.throws(() => plain.save(login, pin, true));
      assert.throws(() => plain.prepare(reload));
    }
  }
  const altered = JSON.parse(fs.readFileSync(file, 'utf8'));
  altered[0].webPort++;
  fs.writeFileSync(file, JSON.stringify(altered));
  assert.throws(() => store.prepare(reload));
  fs.writeFileSync(file, '{');
  assert.throws(() => store.save(login, pin, false));
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
}
console.log('ok  SSH/DNS, pasted links, web denial, platform agent and credential rules');

const requests = [];
const gateway = http.createServer((req, res) => {
  requests.push({ url: req.url, headers: req.headers });
  if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401).end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'unsafe=1' }).end('remote media');
});
const ws = new WebSocketServer({ server: gateway, path: '/ws' });
let rejectAccess = false;
ws.on('connection', (peer, req) => {
  requests.push({ url: req.url, headers: req.headers });
  if (req.headers.authorization !== 'Bearer ' + token || rejectAccess) { peer.close(4001); return; }
  peer.on('error', () => {});
  peer.on('message', bytes => {
    const frame = JSON.parse(String(bytes));
    peer.send(JSON.stringify({ t: 'result', ok: true, id: frame.id, result: frame.channel === 'workspaces:list'
      ? { workspaces: [{ id: 'remote' }] } : { activeId: 'remote-session' } }));
  });
});
gateway.listen(0, '127.0.0.1');
await once(gateway, 'listening');
fixture.defer(async () => {
  for (const peer of ws.clients) peer.terminate();
  ws.close();
  gateway.closeAllConnections();
  await new Promise(resolve => gateway.close(resolve));
});
const port = gateway.address().port;
const ssh = await sshWorkspaceServer(port);
fixture.defer(() => ssh.close());
const settings = { ...input, port: ssh.port, secret: ssh.facts.password, link: input.link.replace('7950', String(port)) };
const file = path.join(fixture.path, 'profiles.json');
const profiles = new SshProfiles(file, { isEncryptionAvailable: () => false });
let windowCount = 0, bridge, local, views = 0;
let pageLoading;
async function join(view) {
  local = new WebSocket(view.origin.replace('http:', 'ws:') + '/ws?token=' + view.cookie,
    { origin: view.origin, headers: { [LINK_HEADER]: view.windowKey } });
  local.on('error', () => {});
  await once(local, 'open');
}
const surface = new SshWorkspaces(profiles, (view, _profile, closed) => {
  bridge = view;
  windowCount++;
  return {
    async load() {
      const response = await fetch(view.origin, { headers: { [LINK_HEADER]: view.windowKey } });
      if (response.status !== 200) throw new Error('Renderer did not load');
      assert.equal(response.headers.get('set-cookie'), null);
      assert.match(await response.text(), /Local Workbench/);
      await join(view);
      if (pageLoading) {
        pageLoading.entered.resolve();
        await pageLoading.release.promise;
      }
    },
    interrupted() {},
    focus() { views++; },
    close() { windowCount--; closed(); }
  };
}, () => {});
fixture.defer(() => surface.dispose());
const first = await surface.connect(settings);
assert.equal(first.ok, false);
assert.equal(first.fingerprint, ssh.fingerprint);
assert.equal(ssh.facts.attempts, 0, 'unconfirmed host must not receive credentials');
assert.equal(fs.existsSync(file), false);
const checked = { ...settings, trust: first.fingerprint };
const entryPath = path.join(renderer, 'index.html');
fs.renameSync(entryPath, entryPath + '.old');
const missingEntry = await surface.connect(checked);
assert.match(missingEntry.error, /npm run build/);
assert.equal(windowCount, 0);
assert.deepEqual(surface.list().profiles, []);
fs.renameSync(entryPath + '.old', entryPath);
const wrong = await surface.connect({ ...checked, secret: 'wrong' });
assert.equal(wrong.ok, false);
assert.ok(!JSON.stringify(wrong).includes(settings.secret));
assert.equal(windowCount, 0);
const unavailable = await surface.connect({ ...checked, link: settings.link.replace(token, 'x'.repeat(32)) });
assert.equal(unavailable.ok, false);
assert.match(unavailable.error, /网址/);
assert.equal(windowCount, 0);
ssh.facts.reject = true;
const refused = await surface.connect(checked);
assert.equal(refused.ok, false);
assert.match(refused.error, /AllowTcpForwarding/);
ssh.facts.reject = false;
rejectAccess = true;
const revoked = await surface.connect(checked);
assert.equal(revoked.ok, false);
assert.match(revoked.error, /网址/);
assert.equal(windowCount, 0);
rejectAccess = false;
// The gateway can authenticate its WebSocket before the browser finishes loading assets.
pageLoading = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
const slowRequest = surface.connect(checked);
await pageLoading.entered.promise;
surface.cancel(checked.requestId);
const resultDuringLoad = await Promise.race([slowRequest, delay(1_000, null, { ref: false })]);
pageLoading.release.resolve();
pageLoading = undefined;
assert.ok(resultDuringLoad, 'cancel must not wait for slow page assets after WebSocket authentication');
assert.match(resultDuringLoad.error, /取消/);
assert.equal(windowCount, 0);
assert.deepEqual(surface.list().profiles, []);
const opened = await surface.connect(checked);
assert.equal(opened.ok, true, JSON.stringify(opened));
assert.equal(views, 1);
assert.equal(surface.list().profiles[0].state, 'connected');
assert.equal(surface.device(opened.id), undefined, 'a manual URL cannot grant device access');
assert.equal(surface.forget(opened.id).ok, false);
assert.equal((await surface.connect(settings)).ok, true);
assert.equal(windowCount, 1);
assert.equal(views, 2);
assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
assert.ok(!fs.readFileSync(file, 'utf8').includes(settings.secret));
const address = bridge.origin;
const validHeaders = { [LINK_HEADER]: bridge.windowKey };
const count = ssh.facts.forwards;
assert.equal((await fetch(address)).status, 403);
assert.equal((await fetch(address + '/hook/not-allowed', { headers: validHeaders })).status, 403);
assert.equal(await (await fetch(address + '/assets/entry.js', { headers: validHeaders })).text(), '/* local renderer */');
assert.equal(ssh.facts.forwards, count);
const media = await fetch(address + '/media/ws/demo?token=fake&x=1', { headers: { ...validHeaders, Range: 'bytes=0-1' } });
assert.equal(await media.text(), 'remote media');
assert.equal(media.headers.get('set-cookie'), null);
assert.equal(requests.at(-1).url, '/media/ws/demo?x=1');
assert.equal(requests.at(-1).headers.range, 'bytes=0-1');
assert.ok(!requests.some(r => r.url.includes(token) || r.headers[LINK_HEADER]));
local.send(JSON.stringify({ t: 'invoke', id: 9, channel: 'sessions:list', args: [] }));
const [result] = await once(local, 'message');
assert.equal(JSON.parse(String(result)).result.activeId, 'remote-session');
console.log('ok  host approval before auth, errors, real loopback SSH, protected HTTP and authenticated WS');
const lost = once(local, 'close');
ssh.drop();
await lost;
assert.equal(surface.list().profiles[0].state, 'interrupted');
const reconnect = surface.connect({ ...settings, profileId: opened.id });
// Emulate bounded browser retries against the previous view, independent of handshake timing.
async function retryView(view) {
  const deadline = Date.now() + 4_000;
  while ((await fetch(view.origin, { method: 'HEAD', headers: { [LINK_HEADER]: view.windowKey } })).status !== 200) {
    assert.ok(Date.now() < deadline, 'reconnect did not accept HTTP');
    await delay(10);
  }
  await join(view);
}
await retryView(bridge);
assert.deepEqual(await reconnect, opened);
assert.equal(surface.list().profiles[0].state, 'connected');
assert.equal(bridge.origin, address);
assert.equal(windowCount, 1);
surface.disconnect(opened.id);
assert.equal(windowCount, 0);
assert.equal(surface.list().profiles[0].state, 'offline');
await assert.rejects(fetch(address, { headers: validHeaders }));
const keyPath = path.join(fixture.path, 'id_test');
const invalidKey = surface.picked(fixture.path);
const unreadable = await surface.connect({ ...settings, auth: 'key', keyId: invalidKey.key.id });
assert.match(unreadable.error, /私钥/);
fs.writeFileSync(keyPath, 'unrecognized identity', { mode: 0o600 });
const badKey = surface.picked(keyPath);
const malformed = await surface.connect({ ...settings, auth: 'key', keyId: badKey.key.id });
assert.match(malformed.error, /口令/);
fs.writeFileSync(keyPath, ssh.identity.private, { mode: 0o600 });
const picked = surface.picked(keyPath);
const keyInput = { ...settings, secret: undefined, auth: 'key', keyId: picked.key.id };
assert.deepEqual(await surface.connect(keyInput), opened);
assert.equal(surface.list().profiles[0].keyName, 'id_test');
assert.ok(!JSON.stringify(surface.list()).includes(keyPath));
assert.ok(!fs.readFileSync(file, 'utf8').includes('PRIVATE KEY'));
surface.disconnect(opened.id);
assert.equal((await surface.connect(keyInput)).ok, false, 'an expired key picker handle cannot be reused');
assert.deepEqual(await surface.connect({ ...keyInput, keyId: undefined, profileId: opened.id }), opened);
surface.disconnect(opened.id);

const passphrase = randomBytes(18).toString('hex');
const secured = await sshWorkspaceServer(port, passphrase);
fixture.defer(() => secured.close());
const securedPath = path.join(fixture.path, 'protected_key');
fs.writeFileSync(securedPath, secured.identity.private, { mode: 0o600 });
const securedInput = { ...keyInput, port: secured.port, trust: secured.fingerprint, keyId: surface.picked(securedPath).key.id };
assert.match((await surface.connect({ ...securedInput, secret: 'wrong' })).error, /口令/);
assert.equal(secured.facts.attempts, 0);
const unlocked = await surface.connect({ ...securedInput, secret: passphrase });
assert.equal(unlocked.ok, true);
assert.ok(!fs.readFileSync(file, 'utf8').includes(passphrase));
surface.disconnect(unlocked.id);
surface.forget(unlocked.id);
console.log('ok  password-protected private key, wrong passphrase and local entry unavailable');

// Exercise the agent protocol without consulting the user's actual SSH agent or personal keys.
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\muster-ssh-' + randomUUID()
  : path.relative(process.cwd(), path.join(fixture.path, 'agent.sock'));
const identity = ssh2.utils.parseKey(ssh.identity.private);
let signed = 0;
const agent = net.createServer(socket => {
  const protocol = new ssh2.AgentProtocol(false);
  protocol.on('error', () => socket.destroy());
  socket.on('error', () => socket.destroy());
  protocol.on('identities', request => protocol.getIdentitiesReply(request, [identity]));
  protocol.on('sign', (request, key, data) => {
    assert.ok(key.getPublicSSH().equals(identity.getPublicSSH()));
    signed++;
    protocol.signReply(request, identity.sign(data));
  });
  socket.pipe(protocol).pipe(socket);
});
agent.listen(socketPath);
await once(agent, 'listening');
const previousAgent = process.env.SSH_AUTH_SOCK;
try {
  process.env.SSH_AUTH_SOCK = socketPath;
  const agentLogin = { ...settings, auth: 'agent', secret: undefined };
  assert.deepEqual(await surface.connect(agentLogin), opened);
  assert.equal(signed, 1);
  surface.disconnect(opened.id);
  await new Promise(resolve => agent.close(resolve));
  assert.match((await surface.connect(agentLogin)).error, /Agent/);
} finally {
  if (agent.listening) agent.close();
  if (previousAgent === undefined) delete process.env.SSH_AUTH_SOCK;
  else process.env.SSH_AUTH_SOCK = previousAgent;
}
console.log('ok  native key handles, SSH agent protocol and unavailable agent failure');
const altered = JSON.parse(fs.readFileSync(file, 'utf8'));
altered[0].fingerprint = pin;
fs.writeFileSync(file, JSON.stringify(altered));
const attempts = ssh.facts.attempts;
const mismatch = await surface.connect(checked);
assert.equal(mismatch.previous, pin);
assert.equal(mismatch.fingerprint, ssh.fingerprint);
assert.equal(ssh.facts.attempts, attempts);
surface.forget(opened.id);
assert.deepEqual(surface.list().profiles, []);
console.log('ok  connection loss, retained remote window, reconnect, disconnect, private key, changed host block');

const silent = net.createServer(socket => { socket.resume(); socket.on('error', () => {}); });
silent.listen(0, '127.0.0.1');
await once(silent, 'listening');
fixture.defer(() => new Promise(resolve => silent.close(resolve)));
const waiting = surface.connect({ ...settings, port: silent.address().port });
await once(silent, 'connection');
assert.equal((await surface.connect(settings)).ok, false);
surface.cancel(settings.requestId);
assert.match((await waiting).error, /取消/);
assert.equal(windowCount, 0);
assert.doesNotThrow(() => surface.cancel(undefined));
console.log('ok  cancellation releases a real in-flight handshake');

assert.equal(discoveryEnabled(true, {}), true);
assert.equal(discoveryEnabled(false, {}), false);
assert.equal(discoveryEnabled(true, { MUSTER_SANDBOX: '1' }), false);
assert.equal(discoveryEnabled(false, {}, true), true);
assert.equal(discoveryEnabled(true, { MUSTER_SSH_DISCOVERY: '0' }, true), false);
assert.equal(discoveryEnabled(true, {}, false), false);
// Native Windows cannot supply POSIX uid/mode semantics for a simulated filesystem.
for (const platform of process.platform === 'win32' ? ['win32'] : ['win32', 'darwin', 'linux']) {
  const home = path.join(fixture.path, 'home-' + platform);
  const publisher = new SshRegistration(home, 'id-for-fixture', 7000, platform);
  publisher.publish();
  const dir = path.join(home, PRODUCT_SSH_HOME_DIR);
  const filepath = path.join(dir, fs.readdirSync(dir)[0]);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(filepath).mode & 0o777, 0o600);
  }
  const registration = JSON.parse(fs.readFileSync(filepath, 'utf8'));
  const headers = { authorization: 'Bearer ' + registration.ticket };
  const socket = { remoteAddress: '127.0.0.1' };
  assert.deepEqual(Object.keys(registration).sort(), ['instance', 'port', 'ticket', 'version']);
  assert.equal(publisher.accepts({ headers, socket }), true);
  assert.equal(publisher.accepts({ headers, socket: { remoteAddress: '192.0.2.99' } }), false);
  assert.equal(publisher.accepts({ headers: { ...headers, origin: 'http://127.0.0.1' }, socket }), false);
  assert.equal(publisher.accepts({ headers: { cookie: 'ma_web_token=' + registration.ticket }, socket }), false);
  publisher.publish();
  assert.equal(publisher.accepts({ headers, socket }), false, 'old registration revoked on rotation');
  publisher.revoke();
  assert.deepEqual(fs.readdirSync(dir), []);
}
if (process.platform !== 'win32') {
  const home = path.join(fixture.path, 'shared-home');
  fs.mkdirSync(path.join(home, PRODUCT_SSH_HOME_DIR), { recursive: true });
  fs.chmodSync(path.join(home, PRODUCT_SSH_HOME_DIR), 0o755);
  assert.throws(() => new SshRegistration(home, 'public', 8000).publish(), /directory/);
}
console.log('ok  per-user registration, loopback-only headers, rotation and revocation');

const autoHome = path.join(fixture.path, 'two-instances');
const advertisements = path.join(autoHome, PRODUCT_SSH_HOME_DIR);
async function automaticHost(id) {
  const httpServer = http.createServer();
  const endpoint = new WebSocketServer({ server: httpServer, path: '/ws' });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const webPort = httpServer.address().port;
  const publisher = new SshRegistration(autoHome, id, webPort);
  const list = [
    { id: 'private-' + id + '1', name: '工作', path: '/' + id + '/first', secret: 'not-projected' },
    { id: 'private-' + id + '2', name: '工作', path: '/' + id + '/second' }
  ];
  const state = { workspaces: list, activeWorkspaceId: list[0].id, switches: 0, rejectSwitch: false };
  publisher.publish();
  endpoint.on('connection', (peer, req) => {
    if (!publisher.accepts(req)) { peer.close(4001); return; }
    peer.on('error', () => {});
    peer.on('message', bytes => {
      const frame = JSON.parse(String(bytes));
      if (frame.channel === 'workspaces:switch') {
        state.switches++;
        if (!state.rejectSwitch) state.activeWorkspaceId = frame.args[0];
      } else assert.equal(frame.channel, 'workspaces:list');
      peer.send(JSON.stringify({ t: 'result', id: frame.id, ok: true, result: {
        ...state, ok: !state.rejectSwitch
      } }));
    });
  });
  fixture.defer(async () => {
    publisher.revoke();
    for (const peer of endpoint.clients) peer.terminate();
    endpoint.close();
    await new Promise(resolve => httpServer.close(resolve));
  });
  return { publisher, state, webPort, list };
}
const alpha = await automaticHost('alpha'), beta = await automaticHost('beta');
const descriptors = () => new Map(fs.readdirSync(advertisements).map(name => [name, fs.readFileSync(path.join(advertisements, name))]));
const expiredId = '9'.repeat(32);
const fakeFile = Buffer.from(JSON.stringify({ instance: expiredId, version: 1, port: 9, ticket: 'muster-ssh.' + 'a'.repeat(43) }));
let source = () => new Map([...descriptors(),
  ['file.txt', fakeFile], ['../outside', fakeFile], ['a'.repeat(32) + '.json', Buffer.alloc(2048)],
  ['b'.repeat(32) + '.json', Buffer.from('{')], [expiredId + '.json', fakeFile]]);
const system = await sshWorkspaceServer([alpha.webPort, beta.webPort], undefined, () => source());
fixture.defer(() => system.close());
const base = { requestId: randomUUID(), host: '127.0.0.1', port: system.port, username: 'demo', auth: 'password', secret: system.facts.password };
assert.equal((await surface.discover(base)).fingerprint, system.fingerprint);
assert.equal(system.facts.attempts, 0);
assert.equal(system.facts.sftp, 0);
assert.equal((await surface.discover({ ...base, trust: system.fingerprint, link: input.link })).ok, false);
const autoInput = () => ({ ...base, requestId: randomUUID(), trust: system.fingerprint });
const discover = async () => {
  const auth = autoInput();
  const found = await surface.discover(auth);
  assert.equal(found.ok, true, JSON.stringify(found));
  assert.equal(found.choices.length, 4);
  const choice = found.choices.find(c => c.path === '/beta/second');
  return { auth, found, pick: () => surface.select(auth.requestId, choice.choiceId) };
};
const firstList = await discover();
assert.ok(firstList.found.warning);
assert.equal(firstList.found.choices.filter(item => item.active).length, 2);
assert.equal(system.facts.denied, 1);
assert.ok(system.facts.reads.every(name => name === PRODUCT_SSH_HOME_DIR || name.startsWith(PRODUCT_SSH_HOME_DIR + '/')));
assert.ok(!system.facts.reads.some(name => name.includes('outside') || name.includes('.txt')));
assert.ok(!['private-', 'not-projected', 'muster-ssh.', base.secret].some(value => JSON.stringify(firstList.found).includes(value)));
assert.deepEqual(surface.list().profiles, []);
assert.equal(alpha.state.switches + beta.state.switches, 0);
assert.equal((await surface.select(firstList.auth.requestId, 'bad-handle')).ok, false);
surface.cancel(firstList.auth.requestId);
assert.equal((await firstList.pick()).ok, false);
assert.equal(windowCount, 0);
source = descriptors;
const vanished = await discover();
beta.state.workspaces = [beta.list[0]];
assert.match((await vanished.pick()).error, /所选工作区/);
assert.equal(beta.state.switches, 0);
assert.equal(windowCount, 0);
beta.state.workspaces = beta.list;
beta.state.rejectSwitch = true;
assert.match((await (await discover()).pick()).error, /切换/);
assert.equal(windowCount, 0);
beta.state.rejectSwitch = false;
const next = await discover();
const authenticated = system.facts.authenticated;
const selection = await next.pick();
assert.equal(selection.ok, true, JSON.stringify(selection));
assert.equal(system.facts.authenticated, authenticated, 'select reuses the authenticated SSH connection');
assert.equal(beta.state.activeWorkspaceId, beta.list[1].id);
assert.equal(alpha.state.switches, 0);
assert.equal(windowCount, 1);
assert.equal((await next.pick()).ok, false, 'selection handle is single use');
assert.equal(surface.list().profiles[0].automatic, true);
assert.equal(surface.list().profiles[0].webPort, beta.webPort);
assert.ok(!['/beta', 'muster-ssh.', 'private-', base.secret].some(value => fs.readFileSync(file, 'utf8').includes(value)));
const refocus = await discover();
assert.deepEqual(await refocus.pick(), selection);
assert.equal(windowCount, 1);
assert.equal(beta.state.switches, 2, 'selecting the current workspace does not re-activate it');
const original = bridge;
const interrupted = once(local, 'close');
system.drop();
await interrupted;
const resume = () => surface.discover({ ...autoInput(), profileId: selection.id });
const priorRecord = [...descriptors().values()].map(data => JSON.parse(data)).find(item => item.port === beta.webPort);
const changed = record => new Map([[record.instance + '.json', Buffer.from(JSON.stringify(record))]]);
const previousForwards = system.facts.forwards;
source = () => changed({ ...priorRecord, instance: 'a'.repeat(32) });
assert.match((await resume()).error, /原集序实例/, 'a different instance cannot inherit an existing window on the same port');
source = () => changed({ ...priorRecord, port: alpha.webPort });
assert.match((await resume()).error, /端口已变更/);
assert.equal(system.facts.forwards, previousForwards);
assert.equal(surface.list().profiles[0].state, 'interrupted');
source = descriptors;
beta.publisher.publish();
beta.state.activeWorkspaceId = beta.list[0].id;
const restored = resume();
await retryView(original);
assert.deepEqual(await restored, selection);
assert.equal(bridge, original);
assert.equal(beta.state.activeWorkspaceId, beta.list[0].id, 'do not replay an obsolete switch on reconnection');
assert.equal(beta.state.switches, 2);
assert.equal(windowCount, 1);
surface.disconnect(selection.id);
const pair = await discover();
const permit = await surface.select(pair.auth.requestId, pair.found.choices.find(c => c.path === '/beta/second').choiceId, true);
assert.deepEqual(permit, selection);
assert.equal(windowCount, 0);
assert.equal(beta.state.switches, 2, 'pairing cannot change the remote workspace');
const savedLink = surface.device(selection.id);
const savedLogins = system.facts.authenticated;
const request = randomUUID();
const picker = await surface.browse(selection.id, request);
assert.deepEqual(picker.choices.map(c => c.path), ['/beta/first', '/beta/second']);
surface.cancel(request);
assert.equal(surface.device(selection.id), savedLink, 'cancelling a picker must not terminate the device');
assert.equal(system.facts.authenticated, savedLogins);
let grantRevoked = false;
assert.equal(surface.forget(selection.id, () => { grantRevoked = true; }).ok, false);
assert.equal(grantRevoked, false, 'failed forget must not revoke permission');
surface.disconnect(selection.id);
const again = await discover();
assert.deepEqual(await surface.select(again.auth.requestId, again.found.choices.find(c => c.path === '/beta/first').choiceId, true), selection);
surface.invalidateDevice(selection.id, savedLink);
assert.equal(surface.list().profiles[0].state, 'connected', 'stale responses cannot revoke a newer login');
beta.publisher.revoke();
assert.equal((await surface.browse(selection.id, randomUUID())).ok, false);
assert.equal(surface.list().profiles[0].state, 'offline', 'a revoked ticket must release the windowless device');
beta.publisher.publish();
assert.equal(beta.state.switches, 2);
surface.forget(selection.id);
console.log('ok  SFTP discovery, multiple verified instances, explicit switch, refusal, single-use selection and focus');

source = () => new Map();
assert.match((await surface.discover(autoInput())).error, /未找到/);
source = descriptors;
alpha.state.workspaces = beta.state.workspaces = [];
assert.match((await surface.discover(autoInput())).error, /没有打开/);
assert.match((await surface.discover({ ...autoInput(), port: ssh.port, secret: ssh.facts.password, trust: ssh.fingerprint })).error, /SFTP/);
system.facts.hang = true;
const hang = autoInput();
const beforeHang = system.facts.sftp;
const busySftp = surface.discover(hang);
for (let i = 0; i < 100 && system.facts.sftp === beforeHang; i++) await delay(10);
assert.equal(system.facts.sftp, beforeHang + 1);
surface.cancel(hang.requestId);
assert.match((await busySftp).error, /取消/);
assert.deepEqual(surface.list().profiles, []);
console.log('ok  no running instance, empty workspace, SFTP unavailable and mid-discovery cancellation');
