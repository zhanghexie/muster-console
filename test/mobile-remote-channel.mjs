import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RTCPeerConnection } from 'werift';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const previous = require.extensions['.ts'];
let MobileRemoteService, MobileUploads, wire, protocol;
try {
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename
  }).outputText, filename);
  ({ MobileRemoteService } = require('../src/main/mobileRemote/service.ts'));
  ({ MobileUploads } = require('../src/main/mobileRemote/uploads.ts'));
  wire = require('../packages/mobile-protocol/wire.ts');
  protocol = require('../packages/mobile-protocol/index.ts');
} finally {
  if (previous) require.extensions['.ts'] = previous;
  else delete require.extensions['.ts'];
}

function hmac(secret, input) {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(input).digest('hex');
}

function waitFor(read, reason, timeout = 8_000) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + timeout;
    const interval = setInterval(() => {
      const value = read();
      if (!value && Date.now() < end) return;
      clearInterval(interval);
      if (value) resolve(value);
      else reject(new Error(reason));
    }, 10);
  });
}

function makeOffer(invite, sdp) {
  const input = {
    v: 1, hostId: invite.host.id, credentialId: invite.credentialId, deviceName: 'iOS 模拟客户端',
    nonce: randomBytes(32).toString('hex'), sdp
  };
  return { ...input, proof: hmac(invite.secret, protocol.offerProofInput(input)) };
}

async function listener(service) {
  const server = createServer((req, res) => {
    if (req.url === protocol.MOBILE_CONNECT_PATH) void service.handleSignal(req, res);
    else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + server.address().port + protocol.MOBILE_CONNECT_PATH,
    stop: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })
  };
}

async function post(url, offer) {
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(offer), signal: AbortSignal.timeout(9_000)
  });
  return { status: response.status, body: await response.json() };
}

test('mobile framing preserves Unicode and rejects malformed, reordered or oversized frames', () => {
  const input = { text: 'a'.repeat(5_990) + '𠮷。'.repeat(10_500) + '\u0000'.repeat(50) };
  const frames = wire.packMobileFrames(input);
  assert(frames.length > 3);
  const reader = new wire.MobileFrameReader();
  assert.equal(reader.read(frames[1]).kind, 'invalid');
  for (const chunk of frames.slice(0, -1)) assert.equal(reader.read(chunk).kind, 'partial');
  assert.deepEqual(reader.read(frames.at(-1)), { kind: 'complete', value: input });
  assert.equal(reader.read(JSON.stringify([0, 100_000, 'malformed'])).kind, 'invalid');
  assert.throws(() => wire.packMobileFrames('a'.repeat(wire.MOBILE_MAX_JSON)));
});

test('staged bytes belong to the live pairing connection and remain leased until dispatch finishes', () => {
  const store = new MobileUploads();
  const first = {}, other = {};
  const target = { kind: 'worker', id: 'same-session' };
  const fileId = 'ee'.repeat(16);
  const upload = { type: 'upload', target, fileId, name: 'report.txt', mimeType: 'text/plain', size: 4, offset: 0,
    data: Buffer.from('safe').toString('base64') };
  assert.equal(store.append(first, upload), undefined);
  assert.equal(store.take(other, target, [fileId]), undefined);
  store.cancel(other, target, [fileId]);
  store.cancel(first, { ...target, id: 'another-session' }, [fileId]);
  const lease = store.take(first, target, [fileId]);
  assert(lease);
  assert.equal(store.append(first, upload).code, 'busy');
  store.drop(first);
  assert.equal(lease.files[0].bytes.toString(), 'safe');
  lease.release();
  assert.equal(store.take(first, target, [fileId]), undefined);
  assert.equal(store.append(first, upload), undefined);
  store.drop(first);
  assert.equal(store.take(first, target, [fileId]), undefined);
});

test('signed signal connects a real direct DataChannel, persists a scoped grant and revokes it', { timeout: 35_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'muster-mobile-channel-'));
  const file = path.join(dir, 'grants.json');
  const authorized = [];
  const inputs = [];
  const longPreview = '跨设备流式会话。'.repeat(2_500);
  const operations = {
    async dispatch(request, _signal, files) {
      authorized.push(request);
      if (files) inputs.push(files);
      if (request.type === 'snapshot') return {
        ok: true,
        data: { type: 'snapshot', agents: [], conversations: [{ title: '验证 DataChannel', preview: longPreview }] }
      };
      return { ok: true, data: { type: 'receipt' } };
    }
  };
  const host = new MobileRemoteService(file, { platform: 'darwin', name: '隔离宿主' }, operations);
  const signaling = await listener(host);
  const client = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle', iceAdditionalHostAddresses: ['127.0.0.1'] });
  const channel = client.createDataChannel(protocol.MOBILE_CHANNEL_LABEL, { ordered: true });
  const received = [];
  const reader = new wire.MobileFrameReader();
  channel.onMessage.subscribe(raw => {
    const shot = reader.read(raw);
    if (shot.kind === 'complete') received.push(shot.value);
  });
  try {
    const { link } = host.createInvite([signaling.url]);
    const invite = wire.parseMobileInvite(link);
    assert(invite);
    assert.equal(wire.parseMobileInvite(link.replace('127.0.0.1', '198.18.0.1')), null);
    assert.equal(wire.parseMobileInvite(link + '&stun=turn%3Apublic.example.com'), null);
    await client.setLocalDescription(await client.createOffer());
    const offer = makeOffer(invite, client.localDescription.sdp);
    assert.equal((await post(signaling.url, { ...offer, deviceName: 'Different name' })).status, 401);
    assert.equal((await post(signaling.url, { ...offer, hostId: '00'.repeat(16) })).status, 401);
    assert.equal((await post(signaling.url, { ...offer, sdp: offer.sdp + 'a=candidate:1 1 udp 1 127.0.0.1 3000 typ relay\r\n' })).status, 400);
    assert.equal(host.list().length, 0);
    const accepted = await post(signaling.url, offer);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.proof, hmac(invite.secret, protocol.answerProofInput(offer, accepted.body)));
    assert.equal(host.list().length, 0, 'signaling alone never admits a paired grant');
    assert.equal((await post(signaling.url, offer)).status, 409, 'nonce cannot be reused');
    await client.setRemoteDescription({ type: 'answer', sdp: accepted.body.sdp });
    const ready = await waitFor(() => received.find(item => item.type === 'ready'), 'DataChannel did not become ready');
    const paired = { ...invite, secret: ready.pairedSecret };
    assert.match(paired.secret, wire.MOBILE_SECRET);
    assert.notEqual(paired.secret, invite.secret);
    assert.equal((await post(signaling.url, makeOffer(invite, offer.sdp))).status, 401, 'used QR code must reject fresh nonces');
    assert.equal(host.list()[0].connected, true);
    assert.equal(host.list()[0].secret, undefined);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(stored.hostId, invite.host.id);
    assert.equal(stored.credentials[0].secret, paired.secret);
    for (const frame of wire.packMobileFrames({ id: 'read-1', type: 'snapshot' })) channel.send(frame);
    const snapshot = await waitFor(() => received.find(item => item.id === 'read-1'), 'no snapshot over DataChannel');
    assert.equal(snapshot.data.conversations[0].preview, longPreview);
    for (const frame of wire.packMobileFrames({ id: 'reply-2', type: 'send', target: { kind: 'agent', id: 'same' }, text: '回复' })) {
      channel.send(frame);
    }
    const sent = await waitFor(() => received.find(item => item.id === 'reply-2'), 'no reply receipt');
    assert.equal(sent.data.type, 'receipt');
    assert.equal(authorized[1].id, invite.credentialId + ':reply-2');

    const target = { kind: 'agent', id: 'same' };
    const chunkSize = protocol.MOBILE_ATTACHMENT_CHUNK_BYTES;
    const bytes = Buffer.concat([Buffer.alloc(chunkSize, 0x3f), Buffer.from('附件内容')]);
    const fileId = '12'.repeat(16);
    const upload = { type: 'upload', target, fileId, name: '稽核.txt', mimeType: 'text/plain', size: bytes.length };
    const send = { type: 'send', target, text: '', attachmentIds: [fileId] };
    const call = async (id, action) => {
      for (const frame of wire.packMobileFrames({ ...action, id })) channel.send(frame);
      return waitFor(() => received.find(item => item.id === id), 'no response for ' + id);
    };
    const head = { ...upload, offset: 0, data: bytes.subarray(0, chunkSize).toString('base64') };
    const tail = { ...upload, offset: chunkSize, data: bytes.subarray(chunkSize).toString('base64') };
    assert.equal((await call('no-first-chunk', tail)).error.code, 'bad_request');
    assert.equal((await call('first-chunk', head)).ok, true);
    assert.equal((await call('same-replay', head)).ok, true);
    assert.equal((await call('changed-replay', { ...head, data: 'A' + head.data.slice(1) })).error.code, 'bad_request');
    assert.equal((await call('incomplete', send)).error.code, 'bad_request');
    assert.equal((await call('last-chunk', tail)).ok, true);
    assert.equal((await call('wrong-target', { ...send, target: { ...target, id: 'other' } })).error.code, 'bad_request');
    assert.equal((await call('send-attachment', send)).ok, true);
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0][0].name, '稽核.txt');
    assert.deepEqual(inputs[0][0].bytes, bytes);
    assert.equal((await call('staged-files-consumed', send)).error.code, 'bad_request');
    assert.equal((await call('start-again', head)).ok, true);
    assert.equal((await call('discard-upload', { type: 'discardUploads', target, attachmentIds: [fileId] })).ok, true);
    assert.equal((await call('cancelled-upload', tail)).error.code, 'bad_request');
    assert.equal((await call('model-setting', { type: 'setModel', target, modelId: 'catalog-model' })).ok, true);
    assert.equal(authorized.at(-1).modelId, 'catalog-model');

    const reloaded = new MobileRemoteService(file, { platform: 'darwin', name: '重启宿主' }, operations);
    try {
      assert.equal(reloaded.list()[0].connected, false);
      assert.equal(reloaded.host.id, invite.host.id);
      assert.equal((await reloaded.exchangeSignal(makeOffer(invite, offer.sdp))).status, 401);
      const proof = makeOffer(paired, offer.sdp);
      const reconnect = await reloaded.exchangeSignal(proof);
      assert.equal(reconnect.status, 200);
      assert.equal(reconnect.body.proof, hmac(paired.secret, protocol.answerProofInput(proof, reconnect.body)));
    } finally { await reloaded.stop(); }
    host.revoke(invite.credentialId);
    assert.deepEqual(host.list(), []);
    assert.equal((await post(signaling.url, makeOffer(paired, offer.sdp))).status, 401);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).credentials, []);
  } finally {
    await client.close();
    await signaling.stop();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
