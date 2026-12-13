import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { startLocalRendezvous } from './runtime.mjs';

const KEY = 'deployment-key-Q5tdGp2z4Tmd1m8vAV8E65';
const HOST_A = 'a'.repeat(32);
const HOST_B = 'b'.repeat(32);
const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const offerFor = (hostId = HOST_A) => ({
  v: 1, hostId, credentialId: 'c'.repeat(32), deviceName: 'Test phone',
  nonce: 'd'.repeat(64), sdp: SDP, proof: 'e'.repeat(64)
});
const answerFor = (hostId = HOST_A) => ({
  v: 1, host: { id: hostId, name: 'Test computer', platform: 'darwin' }, sdp: SDP, proof: 'f'.repeat(64)
});

async function fixture(t, options) {
  const service = await startLocalRendezvous(KEY, options);
  t.after(() => service.close());
  return service.origin;
}

function newSocket(t, origin, hostId, bearer = KEY, authorization = `Bearer ${bearer}`) {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/mobile/v1/host', {
    headers: { Authorization: authorization, 'X-Muster-Host-Id': hostId }
  });
  socket.on('error', () => {});
  t.after(() => socket.terminate());
  return socket;
}

test('official registration pins one key per host, including across disconnects, and preserves private deployments', { timeout: 12_000 }, async t => {
  const origin = await fixture(t, { hosted: true });
  const keyA = '1'.repeat(64);
  const keyB = '2'.repeat(64);
  const hosted = (host, key) => newSocket(t, origin, host, undefined, `MusterHost ${key}`);
  const a = hosted(HOST_A, keyA);
  await once(a, 'open');
  await register(a, HOST_A);
  const closed = once(a, 'close');
  a.terminate();
  await closed;

  const wrongOwner = hosted(HOST_A, keyB);
  const [, denied] = await once(wrongOwner, 'unexpected-response');
  assert.equal(denied.statusCode, 401);
  denied.resume();
  wrongOwner.terminate();

  const resumed = hosted(HOST_A, keyA);
  const [, b] = await Promise.all([once(resumed, 'open'), openSocket(t, origin, HOST_B)]);
  await Promise.all([register(resumed, HOST_A), register(b, HOST_B)]);
  assert.deepEqual(await (await exchange(origin, resumed, offerFor(HOST_A))).json(), answerFor(HOST_A));
  assert.deepEqual(await (await exchange(origin, b, offerFor(HOST_B))).json(), answerFor(HOST_B));
});

test('keeps public host registration opt-in and rate-limits it before allocating routes', { timeout: 12_000 }, async t => {
  const disabled = await fixture(t);
  const enabled = await fixture(t, { hosted: true, registrationLimit: 1 });
  const authorization = `MusterHost ${'3'.repeat(64)}`;
  for (const [origin, hostId, status] of [[disabled, HOST_A, 401], [enabled, HOST_A, 101], [enabled, HOST_B, 429]]) {
    const socket = newSocket(t, origin, hostId, undefined, authorization);
    if (status === 101) {
      await once(socket, 'open');
      await register(socket, hostId);
    } else {
      const [, response] = await once(socket, 'unexpected-response');
      assert.equal(response.statusCode, status);
      response.resume();
      socket.terminate();
    }
  }
});

async function openSocket(t, origin, hostId) {
  const socket = newSocket(t, origin, hostId);
  await once(socket, 'open');
  return socket;
}

async function readFrame(socket) {
  const [data] = await once(socket, 'message');
  return JSON.parse(data.toString('utf8'));
}

async function register(socket, hostId, resumeKey) {
  const registration = readFrame(socket);
  socket.send(JSON.stringify({ type: 'register', hostId, resumeKey }));
  const result = await registration;
  assert.equal(result.type, 'registered');
  assert.match(result.resumeKey, /^[a-f0-9]{64}$/);
  return result.resumeKey;
}

function post(origin, offer = offerFor(), options = {}) {
  return fetch(origin + '/mobile/v1/connect', { method: 'POST', body: JSON.stringify(offer), ...options });
}

async function exchange(origin, socket, offer, answer = answerFor(offer.hostId)) {
  const question = readFrame(socket);
  const response = post(origin, offer);
  const frame = await question;
  assert.equal(frame.type, 'offer');
  assert.deepEqual(frame.offer, offer);
  socket.send(JSON.stringify({ type: 'answer', id: frame.id, status: 200, body: answer }));
  return response;
}

test('authenticates upgrade, binds the registration to the routed host, and isolates offers', { timeout: 12_000 }, async t => {
  const origin = await fixture(t);
  const denied = newSocket(t, origin, HOST_A, 'wrong-deployment-secret');
  const [, rejection] = await once(denied, 'unexpected-response');
  assert.equal(rejection.statusCode, 401);
  rejection.resume();
  denied.terminate();

  const wrong = await openSocket(t, origin, HOST_A);
  const wrongClose = once(wrong, 'close');
  wrong.send(JSON.stringify({ type: 'register', hostId: HOST_B }));
  assert.equal((await wrongClose)[0], 1008);

  const a = await openSocket(t, origin, HOST_A);
  const b = await openSocket(t, origin, HOST_B);
  await Promise.all([register(a, HOST_A), register(b, HOST_B)]);
  const responses = await Promise.all([exchange(origin, a, offerFor(HOST_A)), exchange(origin, b, offerFor(HOST_B))]);
  assert.deepEqual(await Promise.all(responses.map(response => response.json())), [answerFor(HOST_A), answerFor(HOST_B)]);
  // A port-zero data-channel answer carries an authenticated refusal for the
  // handset to verify. The relay keeps the same wire shape and host socket.
  const rejectedDataChannel = 'v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\nm=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\n';
  const refusal = { ...answerFor(HOST_A), sdp: rejectedDataChannel };
  const rejected = await exchange(origin, a, { ...offerFor(HOST_A), nonce: '1'.repeat(64) }, refusal);
  assert.equal(rejected.status, 200);
  assert.deepEqual(await rejected.json(), refusal);
  assert.deepEqual(await (await exchange(origin, a, offerFor(HOST_A))).json(), answerFor(HOST_A));
  assert.equal((await post(origin, offerFor('0'.repeat(32)))).status, 503);
});

test('explicit relay dials traverse both Worker directions while ambiguous or direct markers remain blocked', async t => {
  const origin = await fixture(t);
  const socket = newSocket(t, origin, HOST_A);
  await once(socket, 'open');
  await register(socket, HOST_A);
  const prefix = SDP + 'a=candidate:1 1 udp 1 127.0.0.1 42 typ relay\r\n';
  const marker = 'a=x-muster-dial:' + HOST_A + ':2:relay\r\n';
  const sdp = prefix + marker;
  const result = await exchange(origin, socket, { ...offerFor(), sdp }, { ...answerFor(), sdp });
  assert.equal((await result.json()).sdp, sdp);
  for (const bad of [sdp + marker, sdp.replace(':2:relay', ':2:direct'), sdp.replace(':2:relay', ':99:relay')]) {
    assert.equal((await post(origin, { ...offerFor(), sdp: bad })).status, 400);
  }
});

test('rejects non-signaling routes, unexpected fields, unmarked relay/media SDP and oversized streams', { timeout: 12_000 }, async t => {
  const origin = await fixture(t);
  assert.equal((await fetch(origin + '/')).status, 404);
  assert.equal((await fetch(origin + '/mobile/v1/connect')).status, 405);
  assert.equal((await post(origin, { ...offerFor(), text: 'unexpected message' })).status, 400);
  assert.equal((await post(origin, { ...offerFor(), sdp: 'v=0\r\n' })).status, 400);
  assert.equal((await post(origin, { ...offerFor(), sdp: SDP + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' })).status, 400);
  assert.equal((await post(origin, { ...offerFor(), sdp: SDP + 'a=candidate:1 1 udp 1 10.0.0.1 1234 typ relay\r\n' })).status, 400);
  assert.equal((await post(origin, {}, { body: new ReadableStream({
    start(stream) {
      const chunk = new Uint8Array(95_000).fill(65);
      stream.enqueue(chunk);
      stream.enqueue(chunk);
      stream.close();
    }
  }), duplex: 'half' })).status, 413);

  const socket = await openSocket(t, origin, HOST_A);
  await register(socket, HOST_A);
  const closed = once(socket, 'close');
  const response = await exchange(origin, socket, offerFor(), answerFor(HOST_B));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'connection' });
  assert.equal((await closed)[0], 1008);
});

test('replacing a live host requires its resume key and drops only requests sent to the old socket', { timeout: 12_000 }, async t => {
  const origin = await fixture(t);
  const first = await openSocket(t, origin, HOST_A);
  const resumeKey = await register(first, HOST_A);
  const intruder = await openSocket(t, origin, HOST_A);
  const blocked = once(intruder, 'close');
  intruder.send(JSON.stringify({ type: 'register', hostId: HOST_A, resumeKey: '0'.repeat(64) }));
  assert.equal((await blocked)[0], 1008);

  const forwarded = readFrame(first);
  const abandoned = post(origin);
  await forwarded;
  const priorClosed = once(first, 'close');
  const second = await openSocket(t, origin, HOST_A);
  assert.equal(await register(second, HOST_A, resumeKey), resumeKey);
  assert.equal((await abandoned).status, 503);
  assert.equal((await priorClosed)[0], 1000);
  const response = await exchange(origin, second, offerFor());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('caps pending negotiations, releases capacity on timeout, and keeps the registered socket usable', { timeout: 12_000 }, async t => {
  const origin = await fixture(t, { observe: true });
  const socket = await openSocket(t, origin, HOST_A);
  await register(socket, HOST_A);
  let received = 0;
  const capacityReached = new Promise(resolve => {
    socket.on('message', () => { if (++received === 8) resolve(); });
  });
  const pending = Array.from({ length: 8 }, () => post(origin));
  await capacityReached;
  const saturated = await post(origin);
  assert.equal(saturated.status, 429);
  assert.deepEqual(await saturated.json(), { error: 'busy' });
  assert.deepEqual((await Promise.all(pending)).map(response => response.status), Array(8).fill(504));
  const response = await exchange(origin, socket, offerFor());
  assert.equal(response.status, 200);
});

test('a hibernated object restores the same host socket, and WebSocket control ping does not prevent eviction', { timeout: 32_000 }, async t => {
  const origin = await fixture(t, { observe: true });
  const socket = await openSocket(t, origin, HOST_A);
  await register(socket, HOST_A);
  const generation = async () => {
    const result = await fetch(`${origin}/test/generation?host=${HOST_A}`);
    assert.equal(result.status, 200);
    return result.text();
  };
  const previous = await generation();
  await delay(6_000);
  const pong = once(socket, 'pong');
  socket.ping('survive hibernation');
  assert.equal((await pong)[0].toString('utf8'), 'survive hibernation');
  await delay(6_000);
  // The ping came less than ten seconds ago. A fresh instance proves it did
  // not run the object handler and reset the hibernation clock.
  const response = await exchange(origin, socket, offerFor());
  assert.equal(response.status, 200);
  assert.notEqual(await generation(), previous);
});
