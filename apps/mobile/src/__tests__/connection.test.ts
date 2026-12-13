import { Buffer } from 'buffer';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  MOBILE_CN_ORIGIN, MOBILE_GLOBAL_ORIGIN, MOBILE_CONNECT_PATH, MOBILE_PROTOCOL_VERSION, MOBILE_REVOCATION_CHALLENGE_BYTES, answerProofInput, offerProofInput,
  revocationAnswerProofInput, revocationChallengeInput, revocationKeyInput, revokedMobileSdp,
  type MobileConnectAnswer, type MobileConnectOffer
} from '@muster/mobile-protocol';
import { readDial, withDial, turnKeyInput, formatMobileInvite, packMobileFrames, parseMobileInvite, type MobileInvite } from '@muster/mobile-protocol/wire';
import { connectMobileHost } from '../connection';

type Event = { data?: unknown };
type Listener = (event: Event) => void;

class MockEvents {
  private readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(name: string, listener: Listener) {
    const handlers = this.listeners.get(name) ?? new Set();
    handlers.add(listener);
    this.listeners.set(name, handlers);
  }

  removeEventListener(name: string, listener: Listener) {
    this.listeners.get(name)?.delete(listener);
  }

  emit(name: string, event: Event = {}) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }
}

class MockChannel extends MockEvents {
  readyState = 'connecting';

  open(hostReady = true) {
    this.readyState = 'open';
    if (mockPreReadySignalRoutes) this.receive({ type: 'signalRoutes', routes: mockPreReadySignalRoutes });
    if (hostReady) this.receive({ type: 'ready', threadRevisions: mockThreadRevisions, signalRoutes: mockReadySignalRoutes });
    this.emit('open');
  }

  receive(value: unknown) {
    for (const data of packMobileFrames(value)) this.emit('message', { data });
  }

  close() {
    this.readyState = 'closed';
    mockChannelClosed();
  }

  send() {}
}

const OFFER = 'v=0\r\ns=phone\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:0\r\n';
const ANSWER = 'v=0\r\ns=paired-desktop\r\n';
const LIMITED_ANSWER = 'v=0\r\ns=limited-candidates\r\n';
const LAN = 'http://192.168.1.30:7331/mobile/v1/connect';
const SECOND_LAN = 'http://10.1.1.30:7331/mobile/v1/connect';
const PUBLIC = 'https://connect.example.com/mobile/v1/connect';
const host = { id: 'a'.repeat(32), name: '配对测试设备', platform: 'darwin' } as const;
const secret = 'b'.repeat(64);
const mockChannelClosed = jest.fn();
const mockPeerClosed = jest.fn();
const mockAppliedAnswer = jest.fn();
const mockNativeStep = jest.fn();
let mockNonce = 0;
let mockGatherMs = 0;
let mockThreadRevisions: unknown;
let mockReadySignalRoutes: unknown;
let mockPreReadySignalRoutes: unknown;
let mockDirectState: 'failed' | 'stalled' | 'open-no-ready' | undefined;
let mockPeer: MockPeer;

class MockPeer extends MockEvents {
  readonly channel = new MockChannel();
  connectionState = 'new';
  iceConnectionState = 'new';
  iceGatheringState = mockGatherMs ? 'gathering' : 'complete';
  localDescription?: { sdp: string };

  createDataChannel() { return this.channel; }

  constructor(readonly options?: { iceTransportPolicy?: string }) { super(); }

  async createOffer() {
    await mockNativeStep('createOffer');
    return { type: 'offer', sdp: this.options?.iceTransportPolicy === 'relay'
      ? OFFER + 'a=candidate:1 1 udp 1 127.0.0.1 1234 typ relay\r\n' : OFFER };
  }

  async setLocalDescription(description: { sdp: string }) {
    await mockNativeStep('setLocalDescription');
    this.localDescription = description;
    if (mockGatherMs) {
      setTimeout(() => {
        this.iceGatheringState = 'complete';
        this.emit('icegatheringstatechange');
      }, mockGatherMs);
    }
  }

  async setRemoteDescription(description: { sdp: string }) {
    await mockNativeStep('setRemoteDescription');
    mockAppliedAnswer(description);
    if (description.sdp === LIMITED_ANSWER && mockDirectState) {
      if (mockDirectState === 'failed') {
        this.iceConnectionState = 'failed';
        this.emit('iceconnectionstatechange');
      }
      if (mockDirectState === 'open-no-ready') this.channel.open(false);
      return;
    }
    this.connectionState = 'connected';
    this.iceConnectionState = 'connected';
    this.channel.open();
  }

  close() { mockPeerClosed(); }
}

jest.mock('react-native-webrtc', () => ({ RTCPeerConnection: jest.fn().mockImplementation(options => (mockPeer = new MockPeer(options))) }));
jest.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(++mockNonce),
  AESEncryptionKey: { import: async (hex: string) => jest.requireActual('buffer').Buffer.from(hex, 'hex') },
  AESSealedData: { fromCombined: (value: Buffer) => value },
  aesDecryptAsync: async (sealed: Buffer, key: Buffer) => {
    const decipher = jest.requireActual('crypto').createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(-16));
    return jest.requireActual('buffer').Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]);
  }
}));

function invite(endpoints: string[]) {
  const raw = formatMobileInvite({ host, credentialId: 'c'.repeat(32), secret, endpoints });
  const parsed = parseMobileInvite(raw);
  if (!parsed) throw new Error('Invalid v1 fixture');
  return parsed;
}

function response(status: number, data: unknown): Response {
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null },
    text: async () => JSON.stringify(data) } as unknown as Response;
}

function sign(key: string, content: string) {
  return Buffer.from(hmac(sha256, Buffer.from(key, 'hex'), Buffer.from(content))).toString('hex');
}

function readOffer(init: RequestInit | undefined): MobileConnectOffer {
  const offer = JSON.parse(String(init?.body)) as MobileConnectOffer;
  const { proof, ...input } = offer;
  expect(proof).toBe(sign(secret, offerProofInput(input)));
  const key = sign(secret, revocationKeyInput(offer.hostId, offer.credentialId));
  const split = MOBILE_REVOCATION_CHALLENGE_BYTES * 2;
  const tag = sign(key, revocationChallengeInput(offer, offer.nonce.slice(0, split))).slice(0, split);
  expect(offer.nonce.slice(split)).toBe(tag);
  return offer;
}

function answer(init: RequestInit | undefined, signed = true, sdp = ANSWER) {
  const offer = readOffer(init);
  const data: Omit<MobileConnectAnswer, 'proof'> = { v: MOBILE_PROTOCOL_VERSION, host, sdp };
  return response(200, { ...data, proof: signed ? sign(secret, answerProofInput(offer, data)) : 'd'.repeat(64) });
}

function refusal(init: RequestInit | undefined, valid = true) {
  const offer = readOffer(init);
  const key = sign(secret, revocationKeyInput(offer.hostId, offer.credentialId));
  const sdp = revokedMobileSdp(offer.sdp)!;
  const data: Omit<MobileConnectAnswer, 'proof'> = { v: MOBILE_PROTOCOL_VERSION, host, sdp };
  const proof = valid ? sign(key, revocationAnswerProofInput(offer, data)) : sign(secret, answerProofInput(offer, data));
  return response(200, { ...data, proof });
}

function untilAbort(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('signal aborted')), { once: true });
  });
}

function connect(value: MobileInvite, signal = new AbortController().signal) {
  const connected = connectMobileHost(value, signal);
  void connected.catch(() => {});
  return connected;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockNonce = 0;
  mockGatherMs = 0;
  mockThreadRevisions = undefined;
  mockReadySignalRoutes = undefined;
  mockPreReadySignalRoutes = undefined;
  mockDirectState = undefined;
  mockNativeStep.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each([undefined, true, 'true'])('negotiates conditional thread reads only for an explicit boolean capability (%s)', async capability => {
  mockThreadRevisions = capability;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  try {
    expect(connection.supportsThreadRevisions).toBe(capability === true);
    if (capability !== true) return;
    const revision = 'e'.repeat(64);
    const id = 'conditional-thread';
    const action = { type: 'thread' as const, target: { kind: 'agent' as const, id: 'demo-playground' }, revision };
    const request = connection.request(action, id);
    const data = { type: 'threadUnchanged', revision };
    for (const frame of packMobileFrames({ id, ok: true, data })) mockPeer.channel.emit('message', { data: frame });
    await expect(request).resolves.toEqual(data);
  } finally { connection.close(); }
});

test('buffers authenticated routes and delivers later valid control frames on the same connection', async () => {
  const initial = { endpoints: [LAN, PUBLIC], stunUrls: ['stun:stun.example.test:3478'] };
  const current = { endpoints: [SECOND_LAN, PUBLIC], stunUrls: [] };
  const next = { endpoints: [SECOND_LAN], stunUrls: [] };
  mockReadySignalRoutes = initial;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  try {
    expect(connection.signalRoutes).toEqual(initial);
    mockPeer.channel.receive({ type: 'signalRoutes', routes: current });
    expect(connection.signalRoutes).toEqual(current);

    const notify = jest.fn();
    connection.onSignalRoutes = notify;
    mockPeer.channel.receive({ type: 'signalRoutes', routes: { endpoints: ['http://public.example.test/mobile/v1/connect'], stunUrls: [] } });
    mockPeer.channel.receive({ type: 'signalRoutes', routes: next });
    expect(connection.online).toBe(true);
    expect(connection.signalRoutes).toEqual(next);
    expect(notify.mock.calls).toEqual([[next]]);

    connection.close();
    mockPeer.channel.receive({ type: 'signalRoutes', routes: initial });
    expect(notify).toHaveBeenCalledTimes(1);
  } finally { connection.close(); }
});

test('ignores control frames before host readiness and unsupported optional route metadata', async () => {
  mockPreReadySignalRoutes = { endpoints: [PUBLIC], stunUrls: [] };
  mockReadySignalRoutes = { endpoints: [PUBLIC], stunUrls: ['turn:relay.example.test:3478'] };
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  try {
    expect(connection.online).toBe(true);
    expect(connection.signalRoutes).toBeUndefined();
  } finally { connection.close(); }
});

test('an existing LAN-only invite keeps its route order and full LAN answer budget', async () => {
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((_endpoint, init) =>
    new Promise(resolve => setTimeout(() => resolve(answer(init)), 2_500)));
  const connected = connect(invite([LAN, SECOND_LAN]));
  await jest.advanceTimersByTimeAsync(2_500);
  const result = await connected;
  expect(result.endpoint).toBe(LAN);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN]);
  result.connection.close();
});

test('a LAN short-code exchange posts an HMAC proof without the one-time key', async () => {
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const connected = connectMobileHost(invite([LAN]), new AbortController().signal, true);
  await jest.advanceTimersByTimeAsync(0);
  const result = await connected;
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [endpoint, init] = fetcher.mock.calls[0];
  expect(endpoint).toBe(LAN);
  expect(init?.redirect).toBe('error');
  expect(String(init?.body)).not.toContain(secret);
  expect(String(init?.body)).not.toContain('exchangeToken');
  expect(Object.keys(readOffer(init)).sort()).toEqual(['credentialId', 'deviceName', 'hostId', 'nonce', 'proof', 'sdp', 'v']);
  result.connection.close();
});

test('mixed pairing reaches public signaling before the second LAN URL and awaits its full authenticated answer', async () => {
  mockGatherMs = 4_500;
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((endpoint, init) =>
    endpoint === PUBLIC
      ? new Promise(resolve => setTimeout(() => resolve(answer(init)), 17_200))
      : untilAbort(init));
  const connected = connect(invite([LAN, SECOND_LAN, PUBLIC]));
  await jest.advanceTimersByTimeAsync(6_000);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC]);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await jest.advanceTimersByTimeAsync(17_200);
  const result = await connected;
  expect(result.endpoint).toBe(PUBLIC);
  expect(mockAppliedAnswer).toHaveBeenCalledTimes(1);
  expect(result.connection.online).toBe(true);
  result.connection.close();
});

test('public outage leaves a full attempt for a LAN route that outlasted its head start', async () => {
  let lanAttempts = 0;
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((endpoint, init) => {
    if (endpoint === PUBLIC) return Promise.resolve(response(503, { error: 'unavailable' }));
    if (++lanAttempts === 1) return untilAbort(init);
    return new Promise(resolve => setTimeout(() => resolve(answer(init)), 2_500));
  });
  const connected = connect(invite([PUBLIC, LAN, SECOND_LAN]));
  await jest.advanceTimersByTimeAsync(4_000);
  const result = await connected;
  expect(result.endpoint).toBe(LAN);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC, LAN]);
  const offers = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as MobileConnectOffer);
  expect(new Set(offers.map(offer => offer.nonce)).size).toBe(offers.length);
  result.connection.close();
});

test.each([
  ['local rejection with public outage', [LAN, PUBLIC], 503, { error: 'unavailable' }, 'offline'],
  ['generic public HTTP challenge', [PUBLIC], 401, { error: 'unauthorized' }, 'offline'],
  ['unsigned public pairing rejection', [LAN, PUBLIC], 401, { error: 'pairing' }, 'pairing-rejected'],
  ['unsigned LAN-only pairing rejection', [LAN], 503, { error: 'unavailable' }, 'pairing-rejected'],
] as const)('%s yields the appropriate retry state', async (_case, endpoints, publicStatus, publicBody, code) => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async endpoint =>
    endpoint === PUBLIC ? response(publicStatus, publicBody) : response(401, { error: 'pairing' }));
  await expect(connect(invite([...endpoints]))).rejects.toMatchObject({ code });
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
});

test.each([LAN, PUBLIC])('authenticated revocation on %s ends before applying the rejected SDP', async endpoint => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => refusal(init));
  await expect(connect(invite([endpoint]))).rejects.toMatchObject({ code: 'pairing' });
  expect(mockAppliedAnswer).not.toHaveBeenCalled();
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
});

test('a previously signed refusal cannot revoke a later connection attempt', async () => {
  const intercept = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const old = refusal(init);
    intercept.mockResolvedValue(old);
    return old;
  });
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'pairing' });
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'protocol' });
  expect(mockAppliedAnswer).not.toHaveBeenCalled();
});

test('a rejected SDP with the ordinary answer proof cannot purge the pairing', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => refusal(init, false));
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'protocol' });
  expect(mockAppliedAnswer).not.toHaveBeenCalled();
});

test('a different desktop at the saved LAN address leaves the pairing retryable', async () => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(response(409, { error: 'connection' }));
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'offline' });
});

test.each([
  [503, { error: 'unavailable' }, '公网信令可访问'],
  [504, { error: 'connection' }, '电脑未及时响应'],
  [429, { error: 'busy' }, '公网信令繁忙，请稍后重试'],
  [502, { error: 'connection' }, '公网信令收到电脑的无效应答'],
  [502, {}, '公网地址已返回 HTTP 502'],
  [403, { error: 'https://private-proxy.example.test/raw-response' }, '公网地址已返回 HTTP 403'],
] as const)('diagnoses public signal failure with HTTP %i', async (status, body, description) => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(response(status, body));
  const outcome = connect(invite([PUBLIC]));
  await expect(outcome).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining(description) });
  await expect(outcome).rejects.not.toThrow(/private-proxy/);
});

test('distinguishes no public HTTP response from an HTTP error', async () => {
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed https://hidden.example.test'));
  const outcome = connect(invite([PUBLIC]));
  await expect(outcome).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining('未收到公网信令的 HTTP 响应') });
  await expect(outcome).rejects.not.toThrow(/hidden\.example/);
});

test.each([
  ['captive portal', null, '<html>https://hidden-gate.example.test/sign-in</html>'],
  ['unrelated JSON', null, '{"error":"unrelated endpoint"}'],
  ['oversized body', '160001', '{"not-an-answer":true}'],
] as const)('reports a public HTTP 200 %s without asking the phone to pair again', async (_shape, length, body) => {
  const reply = { ...response(200, {}), headers: { get: () => length }, text: async () => body } as unknown as Response;
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply);
  const outcome = connect(invite([PUBLIC]));
  await expect(outcome).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining('公网地址已返回 HTTP 200') });
  await expect(outcome).rejects.not.toThrow(/hidden-gate|重新配对/);
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'protocol' });
});

test('a known public failure supersedes a stale LAN identity, which still matters on a LAN-only invite', async () => {
  const stale = { v: MOBILE_PROTOCOL_VERSION, host: { ...host, id: 'd'.repeat(32) }, proof: 'd'.repeat(64), sdp: ANSWER };
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async endpoint =>
    endpoint === PUBLIC ? response(503, { error: 'unavailable' }) : response(200, stale));
  await expect(connect(invite([LAN, PUBLIC]))).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining('公网信令可访问') });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC]);
  fetcher.mockImplementation(async endpoint => {
    if (endpoint === PUBLIC) throw new TypeError('Network request failed');
    return response(200, stale);
  });
  await expect(connect(invite([LAN, PUBLIC]))).rejects.toMatchObject({ code: 'offline', message: expect.stringContaining('未收到公网信令的 HTTP 响应') });
  await expect(connect(invite([LAN]))).rejects.toMatchObject({ code: 'protocol', message: expect.stringContaining('电脑身份') });
});

test('a public reply with a bad proof preserves its protocol error over another reachable route', async () => {
  const alternative = 'https://alternate.example.test/mobile/v1/connect';
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (endpoint, init) =>
    endpoint === PUBLIC ? answer(init, false) : response(429, { error: 'busy' }));
  await expect(connect(invite([PUBLIC, alternative]))).rejects.toMatchObject({
    code: 'protocol', message: expect.stringContaining('连接证明无法验证'),
  });
});

test('keeps an observed public diagnosis if another public attempt exhausts the overall deadline', async () => {
  const slow = ['https://slow-a.example.test/mobile/v1/connect', 'https://slow-b.example.test/mobile/v1/connect'];
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (endpoint, init) =>
    endpoint === PUBLIC ? response(503, { error: 'unavailable' }) : untilAbort(init));
  const outcome = expect(connect(invite([PUBLIC, ...slow]))).rejects.toMatchObject({
    code: 'offline', message: expect.stringContaining('公网信令可访问'),
  });
  await jest.advanceTimersByTimeAsync(36_000);
  await outcome;
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([PUBLIC, ...slow]);
});

test('an ICE interruption that recovers keeps the same authenticated channel alive', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  const onClose = jest.fn();
  connection.onClose = onClose;
  mockPeer.iceConnectionState = 'disconnected';
  mockPeer.emit('iceconnectionstatechange');
  await jest.advanceTimersByTimeAsync(3_000);
  expect(connection.online).toBe(true);
  mockPeer.iceConnectionState = 'completed';
  mockPeer.emit('iceconnectionstatechange');
  await jest.advanceTimersByTimeAsync(5_000);
  expect(onClose).not.toHaveBeenCalled();
  expect(connection.online).toBe(true);
  connection.close();
});

test('a stale channel closes before a pending request would time out and schedules only one recovery', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  const onClose = jest.fn();
  connection.onClose = onClose;
  const pending = expect(connection.request({ type: 'snapshot' })).rejects.toMatchObject({
    code: 'offline', message: '与电脑的直连已中断，请等待重新连接。',
  });
  mockPeer.iceConnectionState = 'disconnected';
  mockPeer.emit('iceconnectionstatechange');
  await jest.advanceTimersByTimeAsync(2_000);
  mockPeer.connectionState = 'disconnected';
  mockPeer.emit('connectionstatechange');
  await jest.advanceTimersByTimeAsync(5_999);
  expect(connection.online).toBe(true);
  await jest.advanceTimersByTimeAsync(1);
  await pending;
  expect(connection.online).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
});

test('a passive thread deadline leaves foreground requests on the same authenticated channel', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  const onClose = jest.fn();
  connection.onClose = onClose;
  try {
    const target = { kind: 'agent', id: 'demo-playground' } as const;
    const passive = expect(connection.request({ type: 'thread', target }, 'background-thread', { passive: true }))
      .rejects.toMatchObject({ code: 'offline' });
    await jest.advanceTimersByTimeAsync(13_000);
    await passive;
    expect(connection.online).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    const data = { type: 'snapshot', agents: [], conversations: [] };
    const foreground = connection.request({ type: 'snapshot' }, 'foreground-snapshot');
    mockPeer.channel.receive({ id: 'background-thread', ok: false, error: { code: 'not_found', message: '旧请求' } });
    mockPeer.channel.receive({ id: 'foreground-snapshot', ok: true, data });
    await expect(foreground).resolves.toEqual(data);
  } finally { connection.close(); }
});

test('stopping a passive read releases its timer without closing the authenticated connection', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([LAN]));
  try {
    const controller = new AbortController();
    const target = { kind: 'agent', id: 'demo-playground' } as const;
    const request = expect(connection.request({ type: 'thread', target }, 'cancelled-thread', {
      passive: true, signal: controller.signal,
    })).rejects.toMatchObject({ message: '同步已取消。' });
    controller.abort();
    await request;
    expect(jest.getTimerCount()).toBe(0);
    expect(connection.online).toBe(true);
  } finally { connection.close(); }
});

test('an invalid local HMAC is never applied while a valid public route remains usable', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (endpoint, init) => answer(init, endpoint === PUBLIC));
  const result = await connect(invite([LAN, PUBLIC]));
  expect(result.endpoint).toBe(PUBLIC);
  expect(mockAppliedAnswer).toHaveBeenCalledTimes(1);
  result.connection.close();
});

test.each(['failed', 'stalled'] as const)('valid LAN signaling with %s ICE tries the public route through a fresh peer', async state => {
  mockDirectState = state;
  let firstPeer: MockPeer | undefined;
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (endpoint, init) => {
    if (endpoint === LAN) {
      firstPeer = mockPeer;
      return answer(init, true, LIMITED_ANSWER);
    }
    expect(mockPeer).not.toBe(firstPeer);
    expect(mockPeerClosed).toHaveBeenCalledTimes(1);
    return answer(init);
  });
  const connected = connect(invite([LAN, PUBLIC]));
  await jest.advanceTimersByTimeAsync(state === 'stalled' ? 4_000 : 0);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC]);
  const result = await connected;
  expect(result.endpoint).toBe(PUBLIC);
  expect(result.connection.online).toBe(true);
  expect(mockAppliedAnswer.mock.calls).toEqual([[{ type: 'answer', sdp: LIMITED_ANSWER }], [{ type: 'answer', sdp: ANSWER }]]);
  const offers = fetcher.mock.calls.map(([, init]) => readOffer(init));
  expect(offers[0]!.nonce).not.toBe(offers[1]!.nonce);
  result.connection.close();
  expect(mockPeerClosed).toHaveBeenCalledTimes(2);
  expect(mockChannelClosed).toHaveBeenCalledTimes(2);
});

test('an open native data channel can finish first-use pairing after the alternate-route probe', async () => {
  mockDirectState = 'open-no-ready';
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init, true, LIMITED_ANSWER));
  const connected = connect(invite([LAN, PUBLIC]));
  await jest.advanceTimersByTimeAsync(5_000);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN]);
  expect(mockPeerClosed).not.toHaveBeenCalled();
  const grant = '7'.repeat(64);
  mockPeer.channel.receive({ type: 'ready', pairedSecret: grant });
  const result = await connected;
  expect(result.pairedSecret).toBe(grant);
  expect(result.endpoint).toBe(LAN);
  result.connection.close();
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
});

test('an unavailable public signal leaves a full retry for slow LAN ICE', async () => {
  mockDirectState = 'stalled';
  let localAttempts = 0;
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((endpoint, init) => {
    if (endpoint === PUBLIC) return Promise.resolve(response(503, { error: 'unavailable' }));
    if (++localAttempts === 1) return Promise.resolve(answer(init, true, LIMITED_ANSWER));
    return new Promise(resolve => setTimeout(() => resolve(answer(init)), 2_500));
  });
  const connected = connect(invite([LAN, PUBLIC]));
  await jest.advanceTimersByTimeAsync(6_500);
  const result = await connected;
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC, LAN]);
  expect(result.endpoint).toBe(LAN);
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
  result.connection.close();
  expect(mockPeerClosed).toHaveBeenCalledTimes(2);
});

test('a verified public revocation stays terminal even after the LAN peer failed ICE', async () => {
  mockDirectState = 'failed';
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (endpoint, init) =>
    endpoint === PUBLIC ? refusal(init) : answer(init, true, LIMITED_ANSWER));
  await expect(connect(invite([LAN, SECOND_LAN, PUBLIC]))).rejects.toMatchObject({ code: 'pairing' });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC]);
  expect(mockAppliedAnswer).toHaveBeenCalledTimes(1);
  expect(mockPeerClosed).toHaveBeenCalledTimes(2);
});

test('a second signed but stalled route shares the original 36 second deadline', async () => {
  mockDirectState = 'stalled';
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init, true, LIMITED_ANSWER));
  const settled = jest.fn();
  void connect(invite([LAN, PUBLIC])).then(settled, settled);
  await jest.advanceTimersByTimeAsync(35_999);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN, PUBLIC]);
  expect(settled).not.toHaveBeenCalled();
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);

  await jest.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'offline' }));
  expect(mockPeerClosed).toHaveBeenCalledTimes(2);
  expect(mockChannelClosed).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

test('aborting after a verified LAN answer closes the peer and never starts a public offer', async () => {
  mockDirectState = 'stalled';
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init, true, LIMITED_ANSWER));
  const cancellation = new AbortController();
  const connected = connect(invite([LAN, PUBLIC]), cancellation.signal);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockAppliedAnswer).toHaveBeenCalledTimes(1);
  cancellation.abort();
  await expect(connected).rejects.toMatchObject({ code: 'offline' });
  await jest.advanceTimersByTimeAsync(36_000);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN]);
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
  expect(mockChannelClosed).toHaveBeenCalledTimes(1);
});

test('cancelling a pending LAN request closes its peer without starting the public route', async () => {
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((_endpoint, init) => untilAbort(init));
  const cancellation = new AbortController();
  const connected = connect(invite([LAN, PUBLIC]), cancellation.signal);
  await jest.advanceTimersByTimeAsync(0);
  cancellation.abort();
  await expect(connected).rejects.toMatchObject({ code: 'offline' });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([LAN]);
  expect(mockChannelClosed).toHaveBeenCalledTimes(1);
  expect(mockPeerClosed).toHaveBeenCalledTimes(1);
});

describe.each(['createOffer', 'setLocalDescription', 'setRemoteDescription'])('%s native negotiation', stage => {
  test.each([
    ['network cancellation', [LAN, PUBLIC], 0],
    ['LAN deadline', [LAN], 20_000],
    ['public deadline', [PUBLIC], 36_000],
  ] as const)('%s closes the peer before the native promise settles', async (_label, endpoints, deadlineMs) => {
    let finishNative!: () => void;
    let failNative!: (error: Error) => void;
    const pendingNative = new Promise<void>((resolve, reject) => {
      finishNative = resolve;
      failNative = reject;
    });
    const earlierStepMs = deadlineMs && stage !== 'createOffer' ? 700 : 0;
    mockNativeStep.mockImplementation((step: string) => {
      if (step === stage) return pendingNative;
      if (step === 'createOffer' && earlierStepMs) {
        return new Promise<void>(resolve => setTimeout(resolve, earlierStepMs));
      }
      return Promise.resolve();
    });
    const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
    const cancellation = new AbortController();
    const settled = jest.fn();
    void connect(invite([...endpoints]), cancellation.signal).then(settled, settled);
    await jest.advanceTimersByTimeAsync(earlierStepMs);
    expect(mockNativeStep).toHaveBeenLastCalledWith(stage);
    const started = mockNativeStep.mock.calls.length;
    const fetches = fetcher.mock.calls.length;
    if (deadlineMs) await jest.advanceTimersByTimeAsync(deadlineMs - earlierStepMs - 1);
    expect(settled).not.toHaveBeenCalled();
    expect(mockPeerClosed).not.toHaveBeenCalled();

    if (deadlineMs) await jest.advanceTimersByTimeAsync(1);
    else {
      cancellation.abort();
      await jest.advanceTimersByTimeAsync(0);
    }
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'offline' }));
    expect(mockChannelClosed).toHaveBeenCalledTimes(1);
    expect(mockPeerClosed).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    if (deadlineMs) failNative(new Error('late native rejection'));
    else finishNative();
    await jest.advanceTimersByTimeAsync(36_000);
    expect(mockNativeStep).toHaveBeenCalledTimes(started);
    expect(fetcher).toHaveBeenCalledTimes(fetches);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(mockChannelClosed).toHaveBeenCalledTimes(1);
    expect(mockPeerClosed).toHaveBeenCalledTimes(1);
  });
});

test('official regions race empty HEAD requests and only the selected route receives a signed offer', async () => {
  const global = MOBILE_GLOBAL_ORIGIN + MOBILE_CONNECT_PATH;
  const cn = MOBILE_CN_ORIGIN + MOBILE_CONNECT_PATH;
  const calls: string[] = [];
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'HEAD') {
      expect(init.body).toBeUndefined();
      return url === cn ? response(405, {}) : untilAbort(init);
    }
    calls.push(String(url));
    return answer(init);
  });
  const result = await connect(invite([global, cn]));
  expect(calls).toEqual([cn]);
  expect(fetcher.mock.calls[0]![1]!.signal?.aborted).toBe(true);
  expect(result.connection.diagnostics).toMatchObject({ route: '国内节点', attempts: 1, path: '直连' });
  expect(JSON.stringify(result.connection.diagnostics)).not.toContain(host.id);
  result.connection.close();
});

test('slow region probes never delay a working local route and are aborted when it wins', async () => {
  const signals: AbortSignal[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'HEAD') {
      signals.push(init.signal!);
      return untilAbort(init);
    }
    expect(url).toBe(LAN);
    return answer(init);
  });
  const connected = connect(invite([MOBILE_GLOBAL_ORIGIN + MOBILE_CONNECT_PATH, MOBILE_CN_ORIGIN + MOBILE_CONNECT_PATH, LAN]));
  await jest.advanceTimersByTimeAsync(0);
  expect(mockAppliedAnswer).toHaveBeenCalledTimes(1);
  const result = await connected;
  expect(result.connection.diagnostics).toMatchObject({ route: '局域网', totalMs: 0 });
  expect(signals.map(signal => signal.aborted)).toEqual([true, true]);
  result.connection.close();
});

test('a malformed encrypted grant cannot cause a loop of short direct probes', async () => {
  mockDirectState = 'stalled';
  const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) =>
    answer(init, true, LIMITED_ANSWER + 'a=x-muster-turn:' + 'a'.repeat(96) + '\r\n'));
  const outcome = expect(connect(invite([PUBLIC]))).rejects.toMatchObject({ code: 'offline' });
  await jest.advanceTimersByTimeAsync(36_000);
  await outcome;
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(mockPeer.options?.iceTransportPolicy).toBeUndefined();
});

test('a failed handshake can retry with a signed, encrypted TURN grant, including during first-use approval', async () => {
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const token = { username: expiry + ':test', credential: 'c'.repeat(27) + '=', expiresAt: expiry * 1000,
    urls: ['turn:turn.example.test:3478?transport=udp', 'turns:turn.example.test:443?transport=tcp'] };
  mockDirectState = 'stalled';
  const requests: MobileConnectOffer[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const offer = readOffer(init);
    requests.push(offer);
    if (requests.length === 1) {
      const key = Buffer.from(sign(secret, turnKeyInput(offer)), 'hex');
      const iv = Buffer.alloc(12, 9);
      const cipher = jest.requireActual('crypto').createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(token), 'utf8'), cipher.final(), cipher.getAuthTag()]);
      return answer(init, true, LIMITED_ANSWER + 'a=x-muster-turn:' + bytes.toString('base64').replace(/=/g, '').replace(/\+/g,'-').replace(/\//g,'_') + '\r\n');
    }
    return answer(init, true, withDial(ANSWER, readDial(offer.sdp)!));
  });
  const outcome = connectMobileHost(invite([PUBLIC]), new AbortController().signal, true);
  await jest.advanceTimersByTimeAsync(6_100);
  const result = await outcome;
  expect(requests).toHaveLength(2);
  expect(readDial(requests[1]!.sdp)).toEqual({ id: readDial(requests[0]!.sdp)!.id, sequence: 2, relay: true });
  expect(mockPeer.options).toMatchObject({ iceTransportPolicy: 'relay', iceServers: token.urls.map(urls => ({
    urls, username: token.username, credential: token.credential
  })) });
  expect(mockAppliedAnswer.mock.calls[0]![0].sdp).toBe(LIMITED_ANSWER);
  expect(mockAppliedAnswer.mock.calls[1]![0].sdp).toBe(ANSWER);
  expect(result.connection.diagnostics).toMatchObject({ path: '加密中继', fallback: true, attempts: 2, transportMs: 6000 });
  expect(JSON.stringify(result.connection.diagnostics)).not.toContain(token.credential);
  const onClose = jest.fn();
  result.connection.onClose = onClose;
  mockPeer.iceConnectionState = 'failed';
  mockPeer.emit('iceconnectionstatechange');
  expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('加密中继已中断') }));
});

test('a slow foreground action never replays or tears down a channel still receiving replies', async () => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_endpoint, init) => answer(init));
  const { connection } = await connect(invite([PUBLIC]));
  const sent = jest.spyOn(mockPeer.channel, 'send');
  const pending = expect(connection.request({ type: 'snapshot' }, 'slow')).rejects.toMatchObject({ code: 'offline' });
  await jest.advanceTimersByTimeAsync(13_000);
  await pending;
  expect(connection.online).toBe(true);
  mockPeer.channel.receive({ id: 'slow', ok: true, data: { type: 'snapshot', agents: [], conversations: [] } });
  await jest.advanceTimersByTimeAsync(9_000);
  expect(connection.online).toBe(true);
  expect(sent).toHaveBeenCalledTimes(1);
  const silence = expect(connection.request({ type: 'snapshot' }, 'silent')).rejects.toMatchObject({ code: 'offline' });
  await jest.advanceTimersByTimeAsync(21_000);
  await silence;
  expect(connection.online).toBe(false);
  expect(sent).toHaveBeenCalledTimes(2);
});

test('a blocked public request that ignores AbortSignal cannot consume the entire alternative route budget', async () => {
  const second = 'https://other.example.test/mobile/v1/connect';
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === PUBLIC) return new Promise<Response>(() => {});
    return answer(init);
  });
  const pending = connect(invite([PUBLIC, second]));
  await jest.advanceTimersByTimeAsync(8_001);
  const result = await pending;
  expect(result.endpoint).toBe(second);
  expect(result.connection.diagnostics).toMatchObject({ attempts: 2, signalMs: 8_000 });
  result.connection.close();
});
