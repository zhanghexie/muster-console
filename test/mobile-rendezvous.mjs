import assert from 'node:assert/strict';
import { createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { RTCPeerConnection } from 'werift';
import { WebSocket } from 'ws';
import { createMobileRendezvousServer } from '../scripts/mobile-rendezvous.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const previousExtension = require.extensions['.ts'];
let startMobileRendezvousClient;
let mobileStunConfig;
let MobileRemoteService;
let protocol;
let wire;
try {
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename
  }).outputText, filename);
  ({ mobileStunConfig, startMobileRendezvousClient } = require('../src/main/mobileRemote/rendezvousClient.ts'));
  ({ MobileRemoteService } = require('../src/main/mobileRemote/service.ts'));
  protocol = require('../packages/mobile-protocol/index.ts');
  wire = require('../packages/mobile-protocol/wire.ts');
} finally {
  if (previousExtension) require.extensions['.ts'] = previousExtension;
  else delete require.extensions['.ts'];
}

const KEY = 'a'.repeat(64);
const A = '1'.repeat(32);
const B = '2'.repeat(32);
const SDP = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const host = id => ({ id, name: 'Muster Desktop', platform: 'darwin' });
const offer = (hostId, fields = {}) => ({
  v: 1, hostId, credentialId: 'b'.repeat(32), deviceName: 'Phone', nonce: 'c'.repeat(64),
  sdp: SDP, proof: 'd'.repeat(64), ...fields
});
const answer = hostId => ({ v: 1, host: host(hostId), sdp: SDP, proof: 'e'.repeat(64) });

async function listen(t, options = {}) {
  const relay = createMobileRendezvousServer({ key: KEY, ...options });
  t.after(() => relay.close());
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  return { ...relay, origin: `http://127.0.0.1:${relay.server.address().port}` };
}

async function eventually(predicate) {
  const deadline = Date.now() + 4_000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('Rendezvous state did not settle');
    await sleep(20);
  }
}

async function post(origin, body) {
  return fetch(`${origin}/mobile/v1/connect`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000)
  });
}

function hostSocket(t, origin, key = KEY) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/mobile/v1/host', { headers: { Authorization: `Bearer ${key}` } });
  t.after(() => ws.terminate());
  return ws;
}

async function register(ws, hostId, resumeKey) {
  await once(ws, 'open');
  const reply = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'register', hostId, resumeKey }));
  return JSON.parse((await reply)[0]);
}

test('a proxy reset after a rejected upgrade only closes that socket', async t => {
  const relay = await listen(t);
  const ws = hostSocket(t, relay.origin);
  await register(ws, A);
  for (const [url, status] of [['/unknown', 404], ['/mobile/v1/host', 401]]) {
    const socket = new EventEmitter();
    let response, closed = false;
    socket.end = value => { response = value; };
    socket.destroy = () => { closed = true; };
    relay.server.emit('upgrade', { url, headers: {} }, socket, Buffer.alloc(0));
    assert.ok(response.startsWith(`HTTP/1.1 ${status} `));
    // A proxy can disconnect while the HTTP rejection is still being flushed.
    socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
    assert.equal(closed, true);
  }
  ws.once('message', payload => {
    const { id } = JSON.parse(payload);
    ws.send(JSON.stringify({ type: 'answer', id, status: 200, body: answer(A) }));
  });
  const reply = await post(relay.origin, offer(A));
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), answer(A));
});

test('production client routes validated negotiation only to the intended host and retries after the relay restarts', { timeout: 9_000 }, async t => {
  const relay = await listen(t);
  const states = new Map();
  const calls = [];
  const upgradedHosts = [];
  relay.server.on('upgrade', request => upgradedHosts.push(request.headers['x-muster-host-id']));
  for (const hostId of [A, B]) {
    const client = startMobileRendezvousClient({
      baseUrl: relay.origin, key: KEY, hostId,
      onStatus: status => states.set(hostId, status),
      async exchangeSignal(signal) {
        calls.push([hostId, signal]);
        return { status: 200, body: answer(hostId) };
      }
    });
    t.after(() => client.stop());
    assert.equal(client.connectEndpoint, relay.origin + '/mobile/v1/connect');
  }
  await eventually(() => states.get(A)?.ready && states.get(B)?.ready);
  assert.deepEqual(upgradedHosts.sort(), [A, B]);
  const onB = await post(relay.origin, offer(B));
  assert.equal(onB.status, 200);
  assert.deepEqual(await onB.json(), answer(B));
  assert.deepEqual(calls, [[B, offer(B)]]);

  const revokedHost = '3'.repeat(32);
  const revokedAnswer = { ...answer(revokedHost), sdp: protocol.revokedMobileSdp(SDP) };
  assert.ok(revokedAnswer.sdp);
  const revocationClient = startMobileRendezvousClient({
    baseUrl: relay.origin, key: KEY, hostId: revokedHost,
    onStatus: status => states.set('revocation', status),
    async exchangeSignal() {
      return { status: 200, body: revokedAnswer };
    }
  });
  t.after(() => revocationClient.stop());
  await eventually(() => states.get('revocation')?.ready);
  const refusal = await post(relay.origin, offer(revokedHost, { nonce: '3'.repeat(64) }));
  assert.equal(refusal.status, 200);
  assert.deepEqual(await refusal.json(), revokedAnswer);
  revocationClient.stop();

  assert.equal((await post(relay.origin, offer(B, { message: 'private' }))).status, 400);
  assert.equal((await post(relay.origin, offer(B, { sdp: SDP + 'a=candidate:1 1 udp 1 127.0.0.1 9 typ relay\r\n' }))).status, 400);
  assert.equal((await post(relay.origin, { v: 1, hostId: B, type: 'snapshot' })).status, 400);
  assert.equal((await fetch(relay.origin + '/media/ws/private')).status, 404);
  assert.equal(calls.length, 1);

  const port = relay.server.address().port;
  await relay.close();
  await eventually(() => states.get(A)?.reason === 'unavailable' && states.get(B)?.reason === 'unavailable');
  const restarted = createMobileRendezvousServer({ key: KEY });
  t.after(() => restarted.close());
  restarted.server.listen(port, '127.0.0.1');
  await once(restarted.server, 'listening');
  await eventually(() => states.get(A)?.ready && states.get(B)?.ready);
  const onA = await post(relay.origin, offer(A));
  assert.equal(onA.status, 200);
  assert.deepEqual(await onA.json(), answer(A));
  assert.deepEqual(calls, [[B, offer(B)], [A, offer(A)]]);
});

test('Cloudflare STUN defaults only for valid public signaling and explicit STUN takes precedence', () => {
  const cloud = 'https://mobile.example/';
  const noStun = { valid: true, urls: [] };
  assert.deepEqual(mobileStunConfig(), noStun);
  assert.deepEqual(mobileStunConfig('', 'http://127.0.0.1:7951', KEY), noStun);
  assert.deepEqual(mobileStunConfig('', 'https://localhost:7951', KEY), noStun);
  assert.deepEqual(mobileStunConfig('', cloud, 'invalid'), noStun);
  assert.deepEqual(mobileStunConfig('', cloud + 'wrong/path', KEY), noStun);
  assert.deepEqual(mobileStunConfig('', cloud, KEY), { valid: true, urls: ['stun:stun.cloudflare.com:3478'] });
  const explicit = { valid: true, urls: ['stun:one.example:3478', 'stun:two.example'] };
  const configured = 'stun:one.example:3478,stun:two.example stun:one.example:3478';
  assert.deepEqual(mobileStunConfig(configured, cloud, KEY), explicit);
  assert.deepEqual(mobileStunConfig(configured), explicit);
  assert.deepEqual(mobileStunConfig('turn:relay.example:3478', cloud, KEY), { valid: false, urls: [] });
});

test('registration requires a bearer key and an active registration can only be replaced with its resume key', { timeout: 5_000 }, async t => {
  const relay = await listen(t);
  const wrong = hostSocket(t, relay.origin, 'z'.repeat(64));
  const [error] = await once(wrong, 'error');
  assert.match(error.message, /401/);

  const first = hostSocket(t, relay.origin);
  const ack = await register(first, A);
  assert.equal(ack.type, 'registered');
  assert.match(ack.resumeKey, /^[a-f0-9]{64}$/);

  const collision = hostSocket(t, relay.origin);
  await once(collision, 'open');
  const lost = once(collision, 'close');
  collision.send(JSON.stringify({ type: 'register', hostId: A }));
  await lost;

  const waiting = once(first, 'message');
  const forwarded = post(relay.origin, offer(A));
  t.after(() => forwarded.catch(() => {}));
  const forwardedFrame = JSON.parse((await waiting)[0]);
  assert.equal(forwardedFrame.type, 'offer');
  assert.deepEqual(forwardedFrame.offer, offer(A));

  const replaced = once(first, 'close');
  const reconnect = hostSocket(t, relay.origin);
  assert.deepEqual(await register(reconnect, A, ack.resumeKey), ack);
  await replaced;
  assert.equal((await forwarded).status, 503);

  const onOffer = once(reconnect, 'message');
  const request = post(relay.origin, offer(A));
  t.after(() => request.catch(() => {}));
  const { id } = JSON.parse((await onOffer)[0]);
  reconnect.send(JSON.stringify({ type: 'answer', id, status: 200, body: { ...answer(A), private: 'not signaling' } }));
  const invalid = await request;
  assert.equal(invalid.status, 502);
  assert.deepEqual(await invalid.json(), { error: 'connection' });
});

test('unanswered negotiation expires and missing hosts return unavailable', { timeout: 5_000 }, async t => {
  const relay = await listen(t, { answerTimeoutMs: 80 });
  const missing = await post(relay.origin, offer(A));
  assert.equal(missing.status, 503);
  assert.equal((await register(hostSocket(t, relay.origin), A)).type, 'registered');
  const timedOut = await post(relay.origin, offer(A));
  assert.equal(timedOut.status, 504);
  assert.deepEqual(await timedOut.json(), { error: 'connection' });
  assert.throws(() => startMobileRendezvousClient({
    baseUrl: 'http://host.example', key: KEY, hostId: A, async exchangeSignal() {}
  }), /HTTPS origin/);
});

test('real WebRTC operations continue after the signaling service shuts down', { timeout: 15_000 }, async t => {
  await using fixture = createTemporaryFixture('muster-mobile-rendezvous-');
  const relay = await listen(t);
  const profile = { name: 'Muster Desktop', platform: process.platform };
  const data = { type: 'snapshot', agents: [], conversations: [] };
  // The host's dynamically loaded CJS Werift and the test client's native ESM
  // import have different prototypes.
  const DesktopPeer = require('werift').RTCPeerConnection;
  const originalSetRemoteDescription = DesktopPeer.prototype.setRemoteDescription;
  let desktopIceConfig;
  t.mock.method(DesktopPeer.prototype, 'setRemoteDescription', function (description) {
    desktopIceConfig = this.getConfiguration();
    return originalSetRemoteDescription.call(this, description);
  });
  const service = new MobileRemoteService(join(fixture.path, 'mobile-remote.json'), profile, {
    async dispatch() { return { ok: true, data }; }
  }, undefined, async () => true);
  fixture.defer(() => service.stop());
  let registered = false;
  const client = startMobileRendezvousClient({
    baseUrl: relay.origin, key: KEY, hostId: service.host.id,
    onStatus: status => { registered = status.ready; },
    exchangeSignal: signal => service.exchangeSignal(signal, client.connectEndpoint)
  });
  fixture.defer(() => client.stop());
  await eventually(() => registered);
  const invite = wire.parseMobilePairingCode(service.createInvite(client.connectEndpoint).link);
  assert.ok(invite);
  const ids = Buffer.from(invite.pairingId, 'base64url').toString('hex');
  const proof = input => createHmac('sha256', Buffer.from(invite.exchangeToken, 'base64url')).update(input).digest('hex');

  const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceAdditionalHostAddresses: ['127.0.0.1'] });
  fixture.defer(() => pc.close());
  const channel = pc.createDataChannel(protocol.MOBILE_CHANNEL_LABEL, { ordered: true });
  const reader = new wire.MobileFrameReader();
  let ready = false;
  let result;
  channel.onMessage.subscribe(message => {
    const frame = reader.read(message);
    if (frame.kind !== 'complete') return;
    if (frame.value.type === 'ready') ready = true;
    if (frame.value.id === 'after-signal-stop') result = frame.value;
  });
  await pc.setLocalDescription(await pc.createOffer());
  const input = {
    v: protocol.MOBILE_PROTOCOL_VERSION, hostId: ids.slice(0, 32), credentialId: ids.slice(32),
    nonce: randomBytes(32).toString('hex'), deviceName: 'Test phone', sdp: pc.localDescription.sdp
  };
  const signedOffer = { ...input, proof: proof(protocol.offerProofInput(input)) };
  const response = await post(relay.origin, signedOffer);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(desktopIceConfig?.iceServers, []);
  assert.equal(desktopIceConfig?.iceUseDefaultStunServer, false);
  const accepted = await response.json();
  assert.equal(accepted.proof, proof(protocol.answerProofInput(signedOffer, accepted)));
  await pc.setRemoteDescription({ type: 'answer', sdp: accepted.sdp });
  await eventually(() => ready);

  await relay.close();
  client.stop();
  for (const frame of wire.packMobileFrames({ id: 'after-signal-stop', type: 'snapshot' })) channel.send(frame);
  await eventually(() => result !== undefined);
  assert.deepEqual(result, { id: 'after-signal-stop', ok: true, data });
});

test('regional registration pins a desktop across restarts and only issues temporary credentials for enrolled hosts',
  { timeout: 9_000 }, async t => {
    await using files = createTemporaryFixture('muster-hosted-');
    const opts = { key: undefined, hostedDirectory: files.path, turnSecret: 's'.repeat(50),
      turnUrls: 'turn:turn.example.org:3478?transport=udp,turns:turn.example.org:443?transport=tcp', turnHostIds: A };
    assert.throws(() => createMobileRendezvousServer({ ...opts, turnUrls: 'turns:unsafe:443?transport=udp' }));
    assert.throws(() => createMobileRendezvousServer({ ...opts, key: KEY }));
    const open = (relay, id, key) => {
      const ws = new WebSocket(relay.origin.replace('http:', 'ws:') + '/mobile/v1/host', {
        headers: { 'X-Muster-Host-Id': id, Authorization: 'MusterHost ' + key }
      });
      t.after(() => ws.terminate());
      return ws;
    };
    const first = await listen(t, opts);
    const initial = await register(open(first, A, KEY), A);
    assert.ok(wire.parseTurnGrant(initial.turn));
    assert.equal(initial.turn.credential, createHmac('sha1', opts.turnSecret).update(initial.turn.username).digest('base64'));
    assert.equal(wire.parseTurnGrant(initial.turn, initial.turn.expiresAt), undefined);
    assert.ok(!readFileSync(join(files.path, A), 'utf8').includes(KEY));
    assert.equal((await register(open(first, B, 'b'.repeat(64)), B)).turn, undefined);
    await first.close();
    const again = await listen(t, opts);
    for (const [id, key] of [[A, 'c'.repeat(64)], [B, KEY]]) {
      const ws = open(again, id, key);
      await once(ws, 'open');
      const closed = once(ws, 'close');
      ws.send(JSON.stringify({ type: 'register', hostId: A }));
      await closed;
    }
    let grant;
    const registration = startMobileRendezvousClient({ baseUrl: again.origin, key: KEY, hostId: A, official: true,
      onTurnGrant: value => { grant = value; }, exchangeSignal: async () => ({ status: 503, body: { error: 'busy' } }) });
    files.defer(() => registration.stop());
    assert.ok(await registration.waitUntilReady());
    assert.ok(wire.parseTurnGrant(grant));
  });

test('automatic QR binds only its advertised routes and canonical dial markers gate relay candidates', () => {
  const primary = protocol.MOBILE_GLOBAL_ORIGIN + protocol.MOBILE_CONNECT_PATH;
  const cn = protocol.MOBILE_CN_ORIGIN + protocol.MOBILE_CONNECT_PATH;
  const lan = 'http://192.168.1.5:7950/mobile/v1/connect';
  const fields = { endpoint: primary, alternates: [cn, lan], pairingId: 'A'.repeat(43), exchangeToken: 'A'.repeat(43) };
  const code = wire.formatMobilePairingCode(fields);
  assert.ok(code && code.length <= 190);
  assert.deepEqual(wire.parseMobilePairingCode(code), fields);
  assert.equal(wire.formatMobilePairingCode({ ...fields, endpoint: 'https://cf/mobile/v1/connect' }), null);
  for (const value of [code.replace(',cn', ',cf'), code.replace(',cn', ',http://bad.test'), code + '&extra=1']) {
    assert.equal(wire.parseMobilePairingCode(value), null);
  }
  const direct = { id: A, sequence: 1, relay: false };
  const candidate = SDP + 'a=candidate:1 1 udp 1 127.0.0.1 9 typ relay\r\n';
  assert.equal(wire.parseMobileOffer(offer(A, { sdp: wire.withDial(candidate, direct) })), null);
  const marked = wire.withDial(candidate, { ...direct, relay: true });
  assert.ok(wire.parseMobileOffer(offer(A, { sdp: marked })));
  assert.equal(wire.parseMobileOffer(offer(A, { sdp: wire.withDial(marked, direct) })), null);
  assert.equal(wire.nativeSdp(marked), candidate);
});

async function retryPairing(t, fixture, turnUrl) {
  const profile = { name: 'Muster', platform: process.platform };
  let approvals = 0;
  const service = new MobileRemoteService(join(fixture.path, 'mobile.json'), profile,
    { async dispatch() { return { ok: true, data: { type: 'receipt' } }; } },
    undefined, async () => { approvals++; return true; });
  fixture.defer(() => service.stop());
  const relay = await listen(t, { turnSecret: 's'.repeat(50), turnUrls: turnUrl ?? 'turn:127.0.0.1:3478',
    turnHostIds: service.host.id });
  const client = startMobileRendezvousClient({
    baseUrl: relay.origin, key: KEY, hostId: service.host.id,
    onTurnGrant: turn => service.setTurnGrant(relay.origin, turn),
    exchangeSignal: offer => service.exchangeSignal(offer, client.connectEndpoint)
  });
  fixture.defer(() => client.stop());
  assert.ok(await client.waitUntilReady());
  const publicRoute = 'https://test.example.org/mobile/v1/connect';
  const invitation = wire.parseMobilePairingCode(service.createInvite(publicRoute, [client.connectEndpoint]).link);
  const ids = Buffer.from(invitation.pairingId, 'base64url').toString('hex');
  const mac = input => createHmac('sha256', Buffer.from(invitation.exchangeToken, 'base64url')).update(input).digest('hex');
  const create = async (id, sequence, peer, relay = false) => {
    peer.createDataChannel(protocol.MOBILE_CHANNEL_LABEL, { ordered: true });
    await peer.setLocalDescription(await peer.createOffer());
    const sdp = wire.withDial(peer.localDescription.sdp, { id, sequence, relay });
    const raw = offer(ids.slice(0, 32), { credentialId: ids.slice(32), nonce: randomBytes(32).toString('hex'), sdp });
    return { ...raw, proof: mac(protocol.offerProofInput(raw)) };
  };
  const peer = extra => {
    const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, ...extra });
    fixture.defer(() => pc.close());
    return pc;
  };
  const first = await create(A, 1, peer());
  const directResponse = await service.exchangeSignal(first, publicRoute);
  assert.equal(directResponse.status, 200);
  const direct = directResponse.body;
  assert.equal(direct.proof, mac(protocol.answerProofInput(first, direct)));
  const sealed = Buffer.from(/^a=x-muster-turn:(.+)$/m.exec(direct.sdp)[1], 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(mac(wire.turnKeyInput(first)), 'hex'), sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(-16));
  const grant = wire.parseTurnGrant(JSON.parse(Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()])));
  assert.ok(grant);
  assert.ok(!direct.sdp.includes(grant.credential));
  assert.ok(!direct.sdp.includes('typ relay'));
  assert.equal((await service.exchangeSignal(await create(B, 2, peer()), publicRoute)).status, 401);
  assert.equal((await service.exchangeSignal(first, publicRoute)).status, 401);
  const pc = peer(turnUrl ? { iceTransportPolicy: 'relay', iceServers: [
    { urls: grant.urls[0], username: grant.username, credential: grant.credential }
  ] } : {});
  const channel = pc.createDataChannel(protocol.MOBILE_CHANNEL_LABEL, { ordered: true });
  let ready = false;
  const reader = new wire.MobileFrameReader();
  channel.onMessage.subscribe(msg => {
    const frame = reader.read(msg);
    if (frame.kind === 'complete' && frame.value.type === 'ready') ready = true;
  });
  await pc.setLocalDescription(await pc.createOffer());
  if (turnUrl) assert.match(pc.localDescription.sdp, /typ relay/);
  const raw = offer(ids.slice(0, 32), { credentialId: ids.slice(32), nonce: randomBytes(32).toString('hex'),
    sdp: wire.withDial(pc.localDescription.sdp, { id: A, sequence: 2, relay: !!turnUrl }) });
  const retry = { ...raw, proof: mac(protocol.offerProofInput(raw)) };
  const res = await post(relay.origin, retry);
  assert.equal(res.status, 200);
  const accepted = await res.json();
  assert.equal(accepted.proof, mac(protocol.answerProofInput(retry, accepted)));
  await pc.setRemoteDescription({ type: 'answer', sdp: wire.nativeSdp(accepted.sdp) });
  await eventually(() => ready);
  assert.equal(approvals, 1);
  assert.equal(service.list().length, 1);
  assert.equal(service.pendingInviteId(), undefined);
  assert.equal((await service.exchangeSignal(first, publicRoute)).status, 401);
}

test('a lost signed answer can change routes before approval but cannot consume a second grant', { timeout: 15_000 }, async t => {
  await using fixture = createTemporaryFixture('muster-retry-');
  await retryPairing(t, fixture);
});

// Optional integration run with a local coturn-compatible fixture and a synthetic secret.
if (process.env.MUSTER_TEST_TURN_URL) {
  test('a real relay-only WebRTC peer can complete a retried pairing', { timeout: 35_000 }, async t => {
    const url = process.env.MUSTER_TEST_TURN_URL;
    assert.match(url, /^turns?:(?:127\.0\.0\.1|localhost):\d+(?:\?transport=(?:udp|tcp))?$/);
    await using fixture = createTemporaryFixture('muster-test-turn-');
    await retryPairing(t, fixture, url);
  });
}
