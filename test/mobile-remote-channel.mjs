import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

function makeOffer(invite, sdp, revokeProof = false) {
  const input = {
    v: 1, hostId: invite.host.id, credentialId: invite.credentialId, deviceName: 'iOS 模拟客户端',
    nonce: randomBytes(32).toString('hex'), sdp
  };
  if (revokeProof) {
    const key = hmac(invite.secret, protocol.revocationKeyInput(invite.host.id, invite.credentialId));
    const challenge = input.nonce.slice(0, protocol.MOBILE_REVOCATION_CHALLENGE_BYTES * 2);
    input.nonce = challenge + hmac(key, protocol.revocationChallengeInput(input, challenge)).slice(0, challenge.length);
  }
  return { ...input, proof: hmac(invite.secret, protocol.offerProofInput(input)) };
}

function readShortInvite(link) {
  const code = wire.parseMobilePairingCode(link);
  assert.ok(code, 'desktop must generate the single short pairing format');
  const id = Buffer.from(code.pairingId, 'base64url').toString('hex');
  return {
    host: { id: id.slice(0, 32) }, credentialId: id.slice(32),
    secret: Buffer.from(code.exchangeToken, 'base64url').toString('hex')
  };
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
  const revision = '01'.repeat(32);
  const cursor = '02'.repeat(16);
  assert.deepEqual(wire.parseMobileRequest({ id: 'first', type: 'snapshotPage', revision }), { id: 'first', type: 'snapshotPage', revision });
  assert.deepEqual(wire.parseMobileRequest({ id: 'next', type: 'snapshotPage', cursor }), { id: 'next', type: 'snapshotPage', cursor });
  assert.equal(wire.parseMobileRequest({ id: 'next', type: 'snapshotPage', cursor, revision }), null);
  assert.equal(wire.parseMobileRequest({ id: 'next', type: 'snapshotPage', cursor: 'wrong' }), null);
});

test('authenticated dialing routes normalize valid endpoints and reject malformed or oversized payloads', () => {
  const endpoint = 'https://signal.example.test/mobile/v1/connect';
  const local = 'http://192.168.2.40:7950/mobile/v1/connect';
  const stun = 'stun:stun.example.test:3478';
  assert.deepEqual(wire.parseMobileSignalRoutes({
    endpoints: [local, 'HTTPS://SIGNAL.EXAMPLE.TEST:443/mobile/v1/connect', endpoint],
    stunUrls: [stun, stun],
  }), { endpoints: [local, endpoint], stunUrls: [stun] });
  for (const invalid of [
    null, { endpoints: [endpoint] }, { endpoints: [endpoint], stunUrls: [], extra: true },
    { endpoints: [], stunUrls: [] }, { endpoints: Array(9).fill(endpoint), stunUrls: [] },
    { endpoints: [endpoint], stunUrls: Array(5).fill(stun) },
    { endpoints: [endpoint, false], stunUrls: [] }, { endpoints: [endpoint], stunUrls: [false] },
    { endpoints: [endpoint.replace('https:', 'http:')], stunUrls: [] },
    { endpoints: [endpoint.replace('https://', 'https://secret:token@')], stunUrls: [] },
    { endpoints: [endpoint + '?debug=1'], stunUrls: [] }, { endpoints: [endpoint + '#debug'], stunUrls: [] },
    { endpoints: [endpoint + '/extra'], stunUrls: [] },
    { endpoints: [`https://${'a'.repeat(2051)}.example.test/mobile/v1/connect`], stunUrls: [] },
    { endpoints: [endpoint], stunUrls: [stun.replace('stun:', 'turn:')] },
    { endpoints: [endpoint], stunUrls: [`stun:${'a'.repeat(160)}`] },
  ]) assert.equal(wire.parseMobileSignalRoutes(invalid), null);
});

test('short pairing payload encodes only the selected route and compact one-time credentials', () => {
  const fields = { pairingId: 'A'.repeat(43), exchangeToken: 'B'.repeat(42) + 'A' };
  const local = 'http://192.168.1.10:7950/mobile/v1/connect';
  const official = 'https://muster-mobile-signaling.1479406235.workers.dev/mobile/v1/connect';
  for (const endpoint of [local, official, 'http://[::1]:7950/mobile/v1/connect']) {
    const link = wire.formatMobilePairingCode({ endpoint, ...fields });
    assert.ok(link);
    assert.ok(Buffer.byteLength(link) <= 190);
    assert.deepEqual([...new URL(link).searchParams.keys()], ['address', 'pairingId', 'exchangeToken']);
    assert.deepEqual(wire.parseMobilePairingCode(link), { endpoint, ...fields });
    assert.equal(wire.parseMobilePairingCode(link + '&secret=unexpected'), null);
    assert.equal(wire.parseMobileInvite(link), null);
  }
  assert.equal(wire.formatMobilePairingCode({ endpoint: `https://${'a'.repeat(63)}.${'b'.repeat(63)}.test/mobile/v1/connect`, ...fields }), null);
  assert.equal(wire.formatMobilePairingCode({ endpoint: 'http://public.example.test/mobile/v1/connect', ...fields }), null);
  assert.equal(wire.parseMobilePairingCode(wire.formatMobileInvite({
    host: { id: 'a'.repeat(32), name: 'fixture', platform: 'linux' }, credentialId: 'b'.repeat(32),
    secret: 'c'.repeat(64), endpoints: [local]
  })), null);
});

test('short invite is bound to the current pending record and removed on cancellation or expiry', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'muster-short-pairing-'));
  const host = new MobileRemoteService(path.join(dir, 'credentials.json'), { platform: 'linux', name: 'fixture' }, {});
  try {
    const route = 'https://signal.example.test/mobile/v1/connect';
    const first = host.createInvite(route);
    const current = host.createInvite(route);
    const invite = readShortInvite(current.link);
    const sdp = 'v=0\r\n';
    assert.equal(host.cancelInvite(first.id), false, 'stale cancellation must not clear a replacement invite');
    assert.equal(host.pendingInviteId(), current.id);
    assert.equal((await host.exchangeSignal(makeOffer(readShortInvite(first.link), sdp), route)).status, 401);
    assert.equal((await host.exchangeSignal(makeOffer({ ...invite, credentialId: first.id }, sdp), route)).status, 401, 'proof must match the current pending ID');
    assert.equal((await host.exchangeSignal(makeOffer({ ...invite, secret: readShortInvite(first.link).secret }, sdp), route)).status, 401);
    assert.equal((await host.exchangeSignal(makeOffer(invite, sdp))).status, 401, 'HTTPS code cannot be downgraded to the LAN listener');
    assert.equal((await host.exchangeSignal(makeOffer(invite, sdp), 'https://other.example.test/mobile/v1/connect')).status, 401);
    assert.equal(host.cancelInvite(current.id), true);
    assert.equal((await host.exchangeSignal(makeOffer(invite, sdp), route)).status, 401, 'cancelled invite rejects a signed offer');
    const startingAt = Date.now();
    const expiring = host.createInvite(route);
    assert.ok(expiring.expiresAt - startingAt >= 120_000 && expiring.expiresAt - Date.now() <= 120_000,
      'the pairing deadline is two minutes');
    t.mock.method(Date, 'now', () => expiring.expiresAt);
    assert.equal((await host.exchangeSignal(makeOffer(readShortInvite(expiring.link), sdp), route)).status, 401, 'expired invite rejects a signed offer');
    assert.equal(host.pendingInviteId(), undefined);
    assert.equal(host.invite, undefined);
  } finally {
    t.mock.restoreAll();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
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

test('revocation keeps the newest bounded proof records without retaining revoked session keys', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'muster-mobile-revocation-'));
  try {
    const file = path.join(dir, 'grants.json');
    const hostId = 'd'.repeat(32);
    const grant = { id: 'f'.repeat(32), secret: 'e'.repeat(64), name: 'Phone', pairedAt: 100 };
    const revocations = Array.from({ length: 256 }, (_, n) => ({ id: n.toString(16).padStart(32, '0'), key: 'a'.repeat(64) }));
    await writeFile(file, JSON.stringify({ version: 1, hostId, credentials: [grant], revocations }));
    const service = new MobileRemoteService(file, { platform: 'darwin', name: 'Desktop' }, {
      async dispatch() { throw new Error('Unexpected dispatch'); },
    });
    try {
      service.revoke(grant.id);
      const saved = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(saved.credentials, []);
      assert.deepEqual(saved.revocations, [
        ...revocations.slice(1),
        { id: grant.id, key: hmac(grant.secret, protocol.revocationKeyInput(hostId, grant.id)) },
      ]);
    } finally { await service.stop(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('signed signal connects a real direct DataChannel, persists a scoped grant and revokes it', { timeout: 35_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'muster-mobile-channel-'));
  const file = path.join(dir, 'grants.json');
  const authorized = [];
  const schedulerGrants = [];
  const inputs = [];
  const longPreview = '跨设备流式会话。'.repeat(2_500);
  let conversations = [{ title: '验证 DataChannel', preview: longPreview }];
  const operations = {
    async dispatch(request, connection, files, grant) {
      authorized.push(request);
      if (request.type === 'send' && request.target.kind === 'agent') schedulerGrants.push({ connection, grant });
      else assert.equal(grant, undefined);
      if (files) inputs.push(files);
      if (request.type === 'snapshot') return {
        ok: true,
        data: { type: 'snapshot', agents: [], conversations }
      };
      return { ok: true, data: { type: 'receipt' } };
    }
  };
  let dialingEndpoints = [];
  let approvePairing;
  const host = new MobileRemoteService(file, { platform: 'darwin', name: '隔离宿主' }, operations, () => dialingEndpoints,
    async () => new Promise(resolve => { approvePairing = resolve; }));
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
    const { link } = host.createInvite(signaling.url);
    const invite = readShortInvite(link);
    dialingEndpoints = [signaling.url, 'https://old.example.test/mobile/v1/connect'];
    assert.equal(wire.parseMobilePairingCode(link.replace('127.0.0.1', '198.18.0.1')), null);
    assert.equal(wire.parseMobilePairingCode(link + '&stun=turn%3Apublic.example.com'), null);
    await client.setLocalDescription(await client.createOffer());
    const offer = makeOffer(invite, client.localDescription.sdp, true);
    assert.equal((await post(signaling.url, { ...offer, deviceName: 'Different name' })).status, 401);
    const differentHost = { ...invite, host: { ...invite.host, id: '00'.repeat(16) } };
    assert.deepEqual(await post(signaling.url, makeOffer(differentHost, client.localDescription.sdp)),
      { status: 409, body: { error: 'connection' } });
    assert.equal((await post(signaling.url, { ...offer, sdp: offer.sdp + 'a=candidate:1 1 udp 1 127.0.0.1 3000 typ relay\r\n' })).status, 400);
    assert.equal(host.list().length, 0);
    const accepted = await post(signaling.url, offer);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.proof, hmac(invite.secret, protocol.answerProofInput(offer, accepted.body)));
    assert.equal(host.list().length, 0, 'signaling alone never admits a paired grant');
    assert.equal((await post(signaling.url, makeOffer(invite, offer.sdp))).status, 401, 'pending invite admits only one signed offer');
    // The ready frame must read the latest host routes, even after SDP is answered.
    dialingEndpoints = [signaling.url, 'https://current.example.test/mobile/v1/connect'];
    await client.setRemoteDescription({ type: 'answer', sdp: accepted.body.sdp });
    await waitFor(() => approvePairing, 'desktop confirmation was not requested');
    assert.equal(host.list().length, 0, 'an authenticated channel still needs desktop confirmation');
    assert.equal(received.some(item => item.type === 'ready'), false);
    approvePairing(true);
    const ready = await waitFor(() => received.find(item => item.type === 'ready'), 'DataChannel did not become ready');
    assert.equal(host.pendingInviteId(), undefined, 'successful exchange removes its pending invite');
    assert.equal(ready.snapshotPages, true);
    assert.equal(ready.threadRevisions, true);
    assert.deepEqual(ready.signalRoutes, { endpoints: dialingEndpoints, stunUrls: [] });
    const paired = { ...invite, secret: ready.pairedSecret };
    assert.match(paired.secret, wire.MOBILE_SECRET);
    assert.notEqual(paired.secret, invite.secret);
    assert.equal((await post(signaling.url, makeOffer(invite, offer.sdp))).status, 401, 'used QR code must reject fresh nonces');
    assert.equal(host.list()[0].connected, true);
    assert.equal(host.list()[0].secret, undefined);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(stored.hostId, invite.host.id);
    assert.equal(stored.credentials[0].secret, paired.secret);
    assert.equal(JSON.stringify(stored).includes(invite.secret), false, 'one-time secret never persists');

    const liveRoutes = () => received.filter(item => item.type === 'signalRoutes');
    assert.equal(liveRoutes().length, 0, 'ready is the first authenticated route message');
    dialingEndpoints = [signaling.url, 'https://next.example.test/mobile/v1/connect'];
    host.setStunUrls(['stun:127.0.0.1:9']);
    const desktopChannel = host.active.get(invite.credentialId).channel;
    const simulatedBacklog = 4 * 1024 * 1024 + 1;
    // Exercise the real Werift buffer threshold without allocating or sending a large payload.
    desktopChannel.addBufferedAmount(simulatedBacklog);
    host.refreshSignalRoutes();
    assert.equal(host.list()[0].connected, true, 'route metadata must not drop a congested direct connection');
    assert.equal(liveRoutes().length, 0);
    desktopChannel.addBufferedAmount(-simulatedBacklog);
    const migrated = await waitFor(() => liveRoutes()[0], 'live deployment route did not reach an authenticated phone');
    assert.deepEqual(migrated, { type: 'signalRoutes', routes: { endpoints: dialingEndpoints, stunUrls: ['stun:127.0.0.1:9'] } });
    host.refreshSignalRoutes();
    dialingEndpoints = [signaling.url];
    host.setStunUrls([]);
    host.refreshSignalRoutes();

    for (const frame of wire.packMobileFrames({ id: 'read-1', type: 'snapshot' })) channel.send(frame);
    const snapshot = await waitFor(() => received.find(item => item.id === 'read-1'), 'no snapshot over DataChannel');
    assert.equal(snapshot.data.conversations[0].preview, longPreview);
    assert.deepEqual(liveRoutes().slice(1), [{ type: 'signalRoutes', routes: { endpoints: dialingEndpoints, stunUrls: [] } }]);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), stored, 'route refresh must not replace the pairing grant');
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

    const large = Array.from({ length: 3_000 }, (_, index) => ({
      target: { kind: 'worker', id: 'worker-' + index }, workspaceId: 'demo', workspaceName: '演示工作区',
      title: '大列表' + index, phase: 'idle', updatedAt: index, preview: '文字。'.repeat(93)
    }));
    conversations = large;
    assert(Buffer.byteLength(JSON.stringify(large)) > wire.MOBILE_MAX_JSON);
    const legacy = await call('large-legacy', { type: 'snapshot' });
    assert.equal(legacy.error.code, 'failed', 'an outdated App receives an error without closing its channel');
    const firstPage = await call('large-paged', { type: 'snapshotPage' });
    assert.equal(firstPage.data.type, 'snapshotPage');
    assert.match(firstPage.data.revision, wire.MOBILE_SNAPSHOT_REVISION);
    assert.match(firstPage.data.cursor, wire.MOBILE_CREDENTIAL_ID);
    assert.equal((await call('bad-cursor', { type: 'snapshotPage', cursor: 'ee'.repeat(16) })).error.code, 'bad_request');
    assert.equal((await call('already-paging', { type: 'snapshotPage' })).error.code, 'busy');
    // Changes during the sequence belong to the next snapshot.
    conversations = [{ ...large[0], title: '工作区在分页中改变' }, ...large.slice(1)];
    const collected = [];
    let page = firstPage.data;
    for (let pageIndex = 0; ; pageIndex++) {
      assert(pageIndex < protocol.MOBILE_SNAPSHOT_MAX_PAGES);
      assert(Buffer.byteLength(JSON.stringify(page)) <= protocol.MOBILE_SNAPSHOT_PAGE_BYTES);
      assert.equal(page.revision, firstPage.data.revision);
      collected.push(...page.conversations);
      if (!page.cursor) break;
      const { cursor } = page;
      page = (await call('large-next-' + pageIndex, { type: 'snapshotPage', cursor })).data;
    }
    assert.deepEqual(collected, large);
    assert.equal((await call('cursor-replayed', { type: 'snapshotPage', cursor: firstPage.data.cursor })).error.code, 'bad_request');
    conversations = large;
    const same = await call('large-unchanged', { type: 'snapshotPage', revision: firstPage.data.revision });
    assert.deepEqual(same.data, { type: 'snapshotPage', revision: firstPage.data.revision, unchanged: true });

    assert.equal(schedulerGrants.length, 2);
    const { connection, grant } = schedulerGrants[0];
    assert.ok(grant && schedulerGrants[1].grant === grant);
    assert.equal(host.deliverySignal(grant.remoteScope), grant.signal);
    const digest = 'e'.repeat(64);
    const queuedProof = grant.signQueuedInput(digest);
    channel.close();
    await waitFor(() => connection.aborted, 'closing the channel should end its transport lifetime');
    assert.equal(grant.signal.aborted, false);

    const reloaded = new MobileRemoteService(file, { platform: 'darwin', name: '重启宿主' }, operations);
    try {
      assert.equal(reloaded.list()[0].connected, false);
      assert.equal(reloaded.host.id, invite.host.id);
      const restored = reloaded.restoreSchedulerGrant(digest, queuedProof);
      assert.equal(restored?.remoteScope, grant.remoteScope);
      assert.equal(restored.signal, reloaded.deliverySignal(grant.remoteScope));
      assert.equal(restored.signal.aborted, false);
      assert.equal(restored.signQueuedInput, undefined);
      assert.equal(reloaded.restoreSchedulerGrant('b'.repeat(64), queuedProof), undefined);
      assert.equal((await reloaded.exchangeSignal(makeOffer(invite, offer.sdp))).status, 401);
      const proof = makeOffer(paired, offer.sdp);
      const reconnect = await reloaded.exchangeSignal(proof);
      assert.equal(reconnect.status, 200);
      assert.equal(reconnect.body.proof, hmac(paired.secret, protocol.answerProofInput(proof, reconnect.body)));
    } finally { await reloaded.stop(); }
    host.revoke(invite.credentialId);
    assert.equal(grant.signal.aborted, true);
    assert.equal(host.deliverySignal(grant.remoteScope), undefined);
    assert.equal(host.restoreSchedulerGrant(digest, queuedProof), undefined);
    assert.deepEqual(host.list(), []);
    assert.equal((await post(signaling.url, makeOffer(paired, offer.sdp))).status, 401, 'the old v1 App still receives its expected denial');
    const revokedStore = JSON.parse(await readFile(file, 'utf8'));
    const revocationKey = hmac(paired.secret, protocol.revocationKeyInput(paired.host.id, paired.credentialId));
    assert.deepEqual(revokedStore.credentials, []);
    assert.deepEqual(revokedStore.revocations, [{ id: paired.credentialId, key: revocationKey }]);
    assert(!JSON.stringify(revokedStore).includes(paired.secret), 'the tombstone cannot authenticate a normal data channel');

    const afterRestart = new MobileRemoteService(file, { platform: 'darwin', name: '重新启动的宿主' }, operations);
    const nextListener = await listener(afterRestart);
    try {
      assert.equal(afterRestart.restoreSchedulerGrant(digest, queuedProof), undefined);
      const challenge = makeOffer(paired, offer.sdp, true);
      assert.deepEqual(await post(nextListener.url, { ...challenge, deviceName: '另一台手机' }), { status: 401, body: { error: 'pairing' } });
      const refusal = await post(nextListener.url, challenge);
      assert.equal(refusal.status, 200);
      assert.deepEqual(Object.keys(refusal.body).sort(), ['host', 'proof', 'sdp', 'v']);
      assert.match(refusal.body.sdp, /(?:^|\r\n)m=application 0 UDP\/DTLS\/SCTP webrtc-datachannel\r\n/);
      assert.doesNotMatch(refusal.body.sdp, /^a=(?:candidate|fingerprint|ice-)/m);
      assert.equal(refusal.body.proof, hmac(revocationKey, protocol.revocationAnswerProofInput(challenge, refusal.body)));
      assert.notEqual(refusal.body.proof, hmac(revocationKey, protocol.revocationAnswerProofInput(makeOffer(paired, offer.sdp, true), refusal.body)));
      assert.deepEqual(afterRestart.list(), []);
    } finally {
      await nextListener.stop();
      await afterRestart.stop();
    }
  } finally {
    await client.close();
    await signaling.stop();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
