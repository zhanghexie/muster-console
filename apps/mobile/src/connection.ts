import 'react-native-url-polyfill/auto';
import { Buffer } from 'buffer';
import { getRandomBytes } from 'expo-crypto';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Platform } from 'react-native';
import { RTCPeerConnection } from 'react-native-webrtc';
import {
  answerProofInput,
  MOBILE_CHANNEL_LABEL,
  MOBILE_PROTOCOL_VERSION,
  MOBILE_REVOCATION_CHALLENGE_BYTES,
  offerProofInput,
  revocationAnswerProofInput,
  revocationChallengeInput,
  revocationKeyInput,
  revokedMobileSdp,
  type MobileAction,
  type MobileConnectAnswer,
  type MobileConnectOffer,
  type MobileHost,
  type MobilePayload,
  type MobileResponse
} from '@muster/mobile-protocol';
import {
  MOBILE_SECRET, MobileFrameReader, localSignalHostname, mobilePlatform, ownObject, packMobileFrames, parseMobileSignalRoutes,
  type MobileInvite, type MobileSignalRoutes
} from '@muster/mobile-protocol/wire';

const GATHER_MS = 5_000;
const CONNECT_MS = 20_000;
const PUBLIC_CONNECT_MS = 36_000;
const LOCAL_FETCH_MS = 4_000;
const LOCAL_HEAD_START_MS = 1_500;
const PUBLIC_FETCH_MS = 19_000;
const MAX_SIGNAL_RESPONSE = 160_000;
const REQUEST_MS = 13_000;
const UPLOAD_REQUEST_MS = 30_000;
const ATTACHMENT_SEND_MS = 180_000;
const DISCONNECTED_GRACE_MS = 3_500;
const DIRECT_CONNECTION_FAILURE = '电脑已响应配对，当前网络无法建立直连。';
type DataChannel = ReturnType<RTCPeerConnection['createDataChannel']>;
type NativeWebRtcEvent = { data?: unknown };
type NativeWebRtcListener = (event: NativeWebRtcEvent) => void;
interface NativeWebRtcEvents {
  addEventListener(event: string, listener: NativeWebRtcListener): void;
  removeEventListener(event: string, listener: NativeWebRtcListener): void;
}

// The module inherits this API at runtime. Its published EventTarget import
// points to a subpath absent from the dependency's TypeScript export map.
function webRtcEvents(target: RTCPeerConnection | DataChannel): NativeWebRtcEvents {
  return target as unknown as NativeWebRtcEvents;
}

export class MobileConnectionError extends Error {
  constructor(message: string, readonly code: 'offline' | 'pairing' | 'pairing-rejected' | 'protocol' = 'offline') {
    super(message);
    this.name = 'MobileConnectionError';
  }
}

export class MobileActionError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'MobileActionError'; }
}

export function randomHex(bytes: number): string {
  return Buffer.from(getRandomBytes(bytes)).toString('hex');
}

function prove(secret: string, input: string): string {
  const hash = hmac(sha256, Buffer.from(secret, 'hex'), Buffer.from(input, 'utf8'));
  return Buffer.from(hash).toString('hex');
}

function matchesProof(actual: string, expected: string): boolean {
  if (!MOBILE_SECRET.test(actual) || actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index++) difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

function assertDirectSdp(sdp: string): void {
  if (sdp.length > 65_536 || !sdp.startsWith('v=0') || /[ \t]typ[ \t]+relay\b/i.test(sdp)) {
    throw new MobileConnectionError('连接提供了不受支持的传输路径，请在电脑上重新生成配对码。', 'protocol');
  }
}

function waitForGathering(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const events = webRtcEvents(pc);
    const onState = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const onAbort = () => finish(new MobileConnectionError('连接已取消。'));
    const timer = setTimeout(() => finish(), GATHER_MS);
    function finish(error?: Error): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      events.removeEventListener('icegatheringstatechange', onState);
      if (error) reject(error);
      else resolve();
    }
    events.addEventListener('icegatheringstatechange', onState);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else onState();
  });
}

function scopedTimeout(parent: AbortSignal, duration: number) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    abort();
  }, duration);
  parent.addEventListener('abort', abort, { once: true });
  if (parent.aborted) abort();
  return {
    signal: controller.signal,
    get expired() { return expired; },
    dispose() {
      clearTimeout(timer);
      parent.removeEventListener('abort', abort);
    }
  };
}

async function waitForNativeStep<T>(operation: () => Promise<T>, deadline: ReturnType<typeof scopedTimeout>,
  timeoutMessage: string): Promise<T> {
  const { signal } = deadline;
  const interrupted = () => new MobileConnectionError(deadline.expired ? timeoutMessage : '连接已取消。');
  if (signal.aborted) throw interrupted();
  let onAbort!: () => void;
  try {
    const result = await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(interrupted());
      signal.addEventListener('abort', onAbort, { once: true });
      // The native API does not take a signal. Keep both handlers attached
      // so a callback arriving after the peer closes cannot resume negotiation.
      void operation().then(resolve, reject);
    });
    if (signal.aborted) throw interrupted();
    return result;
  } finally { signal.removeEventListener('abort', onAbort); }
}

type SignalAttempt = { endpoint: string; public: boolean; timeout: number; retry?: boolean };

function signalAttempts(endpoints: readonly string[]): SignalAttempt[] {
  const routes = endpoints.map(endpoint => {
    const url = new URL(endpoint);
    const publicSignal = url.protocol === 'https:' && !localSignalHostname(url.hostname);
    return { endpoint, public: publicSignal, timeout: publicSignal ? PUBLIC_FETCH_MS : LOCAL_FETCH_MS };
  });
  const [preferredPublic, ...otherPublic] = routes.filter(route => route.public);
  const [preferredLocal, ...otherLocal] = routes.filter(route => !route.public);
  if (!preferredPublic || !preferredLocal) return routes;

  // A slow LAN address must not take the public route's entire budget.
  // Retain one normal LAN attempt if the initial head start was too short.
  return [
    { ...preferredLocal, timeout: LOCAL_HEAD_START_MS },
    preferredPublic,
    { ...preferredLocal, retry: true },
    ...otherLocal,
    ...otherPublic
  ];
}

async function signalBody(response: Response): Promise<Record<string, unknown> | undefined> {
  if (Number(response.headers.get('content-length')) > MAX_SIGNAL_RESPONSE) return undefined;
  const raw = await response.text();
  if (raw.length > MAX_SIGNAL_RESPONSE) return undefined;
  try { return ownObject(JSON.parse(raw)); } catch { return undefined; }
}

async function signalHost(invite: MobileInvite, sdp: string, attempts: readonly SignalAttempt[], signal: AbortSignal): Promise<{
  answer: MobileConnectAnswer;
  endpoint: string;
}> {
  const hasPublic = attempts.some(route => route.public);
  const revocationKey = prove(invite.secret, revocationKeyInput(invite.host.id, invite.credentialId));
  const revokedSdp = revokedMobileSdp(sdp);
  let localRejected = false;
  let publicRejected = false;
  let publicHostUnavailable = false;
  let publicHostTimedOut = false;
  let localHeadStartExpired = false;
  let invalidAnswer: MobileConnectionError | undefined;
  for (const { endpoint, public: publicSignal, timeout, retry } of attempts) {
    if (signal.aborted) break;
    if (retry && !localHeadStartExpired) continue;
    const proposal: Omit<MobileConnectOffer, 'proof' | 'nonce'> = {
      v: MOBILE_PROTOCOL_VERSION,
      hostId: invite.host.id,
      credentialId: invite.credentialId,
      deviceName: Platform.OS === 'ios' ? 'Muster · iOS' : 'Muster · Android',
      sdp
    };
    // The v1 nonce keeps its 32-byte shape. A tag over the fresh prefix opts
    // into a verified refusal. Old hosts treat the whole value as opaque.
    const challenge = randomHex(MOBILE_REVOCATION_CHALLENGE_BYTES);
    const nonce = challenge + prove(revocationKey, revocationChallengeInput(proposal, challenge)).slice(0, challenge.length);
    const input: Omit<MobileConnectOffer, 'proof'> = { ...proposal, nonce };
    const offer: MobileConnectOffer = { ...input, proof: prove(invite.secret, offerProofInput(input)) };
    const request = scopedTimeout(signal, timeout);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(offer)
      });
      if (request.signal.aborted) continue;
      if (response.status === 401) {
        const body = await signalBody(response);
        if (!request.signal.aborted && body?.error === 'pairing') {
          if (publicSignal) publicRejected = true;
          else localRejected = true;
        }
        continue;
      }
      if (!response.ok) {
        if (publicSignal && (response.status === 503 || response.status === 504)) {
          const body = await signalBody(response);
          if (request.signal.aborted) continue;
          if (response.status === 503 && body?.error === 'unavailable') publicHostUnavailable = true;
          if (response.status === 504 && body?.error === 'connection') publicHostTimedOut = true;
        }
        continue;
      }
      const answer = await signalBody(response);
      if (request.signal.aborted) continue;
      const host = ownObject(answer?.host);
      if (!answer || answer.v !== MOBILE_PROTOCOL_VERSION || host?.id !== invite.host.id ||
          typeof host.name !== 'string' || !host.name.trim() || host.name.length > 96 ||
          !mobilePlatform(host.platform) || typeof answer.proof !== 'string' || typeof answer.sdp !== 'string') {
        throw new MobileConnectionError('电脑身份与配对码不匹配，请重新配对。', 'protocol');
      }
      const signed: Omit<MobileConnectAnswer, 'proof'> = {
        v: MOBILE_PROTOCOL_VERSION, sdp: answer.sdp, host: { id: host.id, name: host.name, platform: host.platform }
      };
      if (signed.sdp === revokedSdp) {
        if (matchesProof(answer.proof, prove(revocationKey, revocationAnswerProofInput(offer, signed)))) {
          throw new MobileConnectionError('电脑已撤销这台手机的授权，请重新配对。', 'pairing');
        }
        throw new MobileConnectionError('电脑提供的连接证明无法验证，请重新配对。', 'protocol');
      }
      assertDirectSdp(answer.sdp);
      if (!matchesProof(answer.proof, prove(invite.secret, answerProofInput(offer, signed)))) {
        throw new MobileConnectionError('电脑提供的连接证明无法验证，请重新配对。', 'protocol');
      }
      return { answer: { ...signed, proof: answer.proof }, endpoint };
    } catch (error) {
      if (error instanceof MobileConnectionError) {
        if (error.code === 'pairing') throw error;
        invalidAnswer = error;
      }
      // An unavailable or untrusted route leaves other advertised paths usable.
    } finally {
      if (timeout === LOCAL_HEAD_START_MS) localHeadStartExpired = request.expired;
      request.dispose();
    }
  }
  if (!signal.aborted) {
    // An old LAN address can now belong to another desktop. Its response
    // cannot permanently suppress retries to the configured public service.
    if (publicRejected || (!hasPublic && localRejected)) {
      throw new MobileConnectionError('电脑拒绝了配对请求。请检查电脑上的授权，或重新生成配对码。', 'pairing-rejected');
    }
    if (invalidAnswer) throw invalidAnswer;
    if (publicHostTimedOut) throw new MobileConnectionError('公网信令已收到请求，但电脑未及时响应。请检查电脑的网络后重试。');
    if (publicHostUnavailable) throw new MobileConnectionError('公网信令可访问，暂时联系不到这台电脑。请确认 Muster 正在运行，并检查电脑端的公网信令状态。');
  }
  throw new MobileConnectionError(hasPublic
    ? '手机暂时无法访问公网信令。请切换网络后重试。'
    : '找不到这台电脑。请确认 Muster 已打开、手机能访问电脑所在网络，并检查局域网权限。');
}

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: MobilePayload) => void;
  reject: (error: Error) => void;
}

export class MobileConnection {
  private readonly pending = new Map<string, Pending>();
  private readonly reader = new MobileFrameReader();
  private readyResolve!: (secret: string | undefined) => void;
  private readyReject!: (error: Error) => void;
  private readonly ready = new Promise<string | undefined>((resolve, reject) => {
    this.readyResolve = resolve;
    this.readyReject = reject;
  });
  private opened = false;
  private hostReady = false;
  private snapshotPages = false;
  private threadRevisions = false;
  private pairedSecret?: string;
  private latestSignalRoutes?: MobileSignalRoutes;
  private closed = false;
  private disconnectTimer?: ReturnType<typeof setTimeout>;
  onClose?: (error: Error) => void;
  onSignalRoutes?: (routes: MobileSignalRoutes) => void;

  constructor(private readonly pc: RTCPeerConnection, private readonly channel: DataChannel) {
    void this.ready.catch(() => {});
    const data = webRtcEvents(channel);
    data.addEventListener('message', event => this.receive(event.data));
    data.addEventListener('open', () => this.checkReady());
    data.addEventListener('close', () => this.close());
    data.addEventListener('error', () => this.close());
    const peer = webRtcEvents(pc);
    peer.addEventListener('connectionstatechange', this.checkTransport);
    peer.addEventListener('iceconnectionstatechange', this.checkTransport);
  }

  get online(): boolean { return this.opened && !this.closed && this.channel.readyState === 'open'; }
  get supportsSnapshotPages(): boolean { return this.snapshotPages; }
  get supportsThreadRevisions(): boolean { return this.threadRevisions; }
  get signalRoutes(): MobileSignalRoutes | undefined { return this.latestSignalRoutes; }

  async waitReady(signal: AbortSignal): Promise<string | undefined> {
    const fail = () => this.close(new MobileConnectionError(DIRECT_CONNECTION_FAILURE));
    signal.addEventListener('abort', fail, { once: true });
    if (signal.aborted) fail();
    try {
      const pairedSecret = await this.ready;
      if (!this.online) throw new MobileConnectionError('远程连接已关闭，请重新连接。');
      return pairedSecret;
    } finally { signal.removeEventListener('abort', fail); }
  }

  async request(action: MobileAction, id = randomHex(16)): Promise<MobilePayload> {
    if (!this.online) throw new MobileConnectionError('远程连接已关闭，请重新连接。');
    if (this.pending.has(id)) throw new MobileActionError('同一操作正在等待电脑确认。', 'busy');
    const timeout = action.type === 'upload' || action.type === 'image' || action.type === 'workspaceAvatar' ? UPLOAD_REQUEST_MS
      : action.type === 'send' && action.attachmentIds?.length ? ATTACHMENT_SEND_MS : REQUEST_MS;
    return new Promise((resolve, reject) => {
      const result: Pending = {
        resolve, reject,
        timer: setTimeout(() => this.close(new MobileConnectionError('电脑暂时没有回应，已停止等待。')), timeout)
      };
      this.pending.set(id, result);
      try {
        for (const frame of packMobileFrames({ ...action, id })) this.channel.send(frame);
      } catch {
        this.close(new MobileConnectionError('无法将消息发给电脑，请重新连接。'));
      }
    });
  }

  close(error: Error = new MobileConnectionError('已断开和电脑的直连。')): void {
    if (this.closed) return;
    this.closed = true;
    this.clearDisconnectTimer();
    this.readyReject(error);
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
    this.channel.close();
    this.pc.close();
    this.onClose?.(error);
  }

  private receive(raw: unknown): void {
    if (this.closed) return;
    if (typeof raw !== 'string') { this.close(); return; }
    const frame = this.reader.read(raw);
    if (frame.kind === 'partial') return;
    if (frame.kind === 'invalid') { this.close(); return; }
    const value = ownObject(frame.value);
    if (value?.type === 'ready') {
      if (this.hostReady || (value.pairedSecret !== undefined &&
          (typeof value.pairedSecret !== 'string' || !MOBILE_SECRET.test(value.pairedSecret)))) {
        this.close(new MobileConnectionError('电脑提供的授权凭据无效，请更新两端版本后重新配对。', 'protocol'));
        return;
      }
      this.pairedSecret = value.pairedSecret;
      this.snapshotPages = value.snapshotPages === true;
      this.threadRevisions = value.threadRevisions === true;
      this.latestSignalRoutes = parseMobileSignalRoutes(value.signalRoutes) ?? undefined;
      this.hostReady = true;
      this.checkReady();
      return;
    }
    if (value?.type === 'signalRoutes') {
      if (!this.hostReady) return;
      const routes = parseMobileSignalRoutes(value.routes);
      if (!routes) return;
      this.latestSignalRoutes = routes;
      if (this.online) this.onSignalRoutes?.(routes);
      return;
    }
    if (value?.type === 'connectionError' && typeof value.message === 'string') {
      this.close(new MobileConnectionError(value.message, 'protocol'));
      return;
    }
    if (!value || typeof value.id !== 'string') return;
    const waiter = this.pending.get(value.id);
    if (!waiter) return;
    this.pending.delete(value.id);
    clearTimeout(waiter.timer);
    const response = value as unknown as MobileResponse;
    if (response.ok === true && ['snapshot', 'snapshotPage', 'thread', 'threadUnchanged', 'receipt', 'image'].includes(response.data?.type)) {
      waiter.resolve(response.data);
    } else if (response.ok === false && typeof response.error?.message === 'string') {
      waiter.reject(new MobileActionError(response.error.message, response.error.code));
    } else {
      waiter.reject(new MobileConnectionError('电脑返回了不受支持的消息，请更新双方版本。', 'protocol'));
    }
  }

  private checkReady(): void {
    if (this.closed || !this.hostReady || this.channel.readyState !== 'open') return;
    this.opened = true;
    this.readyResolve(this.pairedSecret);
    this.checkTransport();
  }

  private readonly checkTransport = () => {
    if (this.closed) return;
    const state = this.pc.connectionState;
    const ice = this.pc.iceConnectionState;
    if (state === 'failed' || state === 'closed' || ice === 'failed' || ice === 'closed') {
      this.close(new MobileConnectionError(this.opened
        ? '与电脑的直连已中断，请等待重新连接。'
        : DIRECT_CONNECTION_FAILURE));
      return;
    }
    if (!this.opened || (state !== 'disconnected' && ice !== 'disconnected')) {
      this.clearDisconnectTimer();
      return;
    }
    this.disconnectTimer ??= setTimeout(() => {
      this.disconnectTimer = undefined;
      if (this.pc.connectionState === 'disconnected' || this.pc.iceConnectionState === 'disconnected') {
        this.close(new MobileConnectionError('与电脑的直连已中断，请等待重新连接。'));
      }
    }, DISCONNECTED_GRACE_MS);
  };

  private clearDisconnectTimer(): void {
    clearTimeout(this.disconnectTimer);
    this.disconnectTimer = undefined;
  }
}

export async function connectMobileHost(invite: MobileInvite, signal: AbortSignal): Promise<{
  connection: MobileConnection;
  host: MobileHost;
  endpoint: string;
  pairedSecret?: string;
}> {
  const attempts = signalAttempts(invite.endpoints);
  const deadline = scopedTimeout(signal, attempts.some(route => route.public) ? PUBLIC_CONNECT_MS : CONNECT_MS);
  let pc: RTCPeerConnection | undefined;
  let connection: MobileConnection | undefined;
  try {
    if (deadline.signal.aborted) throw new MobileConnectionError('连接已取消。');
    const peer = new RTCPeerConnection({ iceServers: (invite.stunUrls ?? []).map(urls => ({ urls })), bundlePolicy: 'max-bundle' });
    pc = peer;
    connection = new MobileConnection(peer, peer.createDataChannel(MOBILE_CHANNEL_LABEL, { ordered: true }));
    const preparationTimeout = '连接准备超时，请重试。';
    const offer = await waitForNativeStep(() => peer.createOffer(), deadline, preparationTimeout);
    await waitForNativeStep(() => peer.setLocalDescription(offer), deadline, preparationTimeout);
    await waitForGathering(peer, deadline.signal);
    const sdp = peer.localDescription?.sdp ?? '';
    assertDirectSdp(sdp);
    const { answer, endpoint } = await signalHost(invite, sdp, attempts, deadline.signal);
    await waitForNativeStep(() => peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp }), deadline, DIRECT_CONNECTION_FAILURE);
    const pairedSecret = await connection.waitReady(deadline.signal);
    return { connection, host: answer.host, endpoint, pairedSecret };
  } catch (error) {
    if (connection) connection.close();
    else pc?.close();
    throw error;
  } finally { deadline.dispose(); }
}
