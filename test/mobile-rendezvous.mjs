import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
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
