import 'react-native-url-polyfill/auto';
import { Buffer } from 'buffer';
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, getRandomBytes } from 'expo-crypto';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Platform } from 'react-native';
import { RTCPeerConnection } from 'react-native-webrtc';
import {
  answerProofInput,
  MOBILE_CHANNEL_LABEL, MOBILE_GLOBAL_ORIGIN, MOBILE_CN_ORIGIN,
  MOBILE_PAIRING_LIFETIME_MS,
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
  nativeSdp, readDial, withDial, validMobileTransport, parseTurnGrant, turnKeyInput, type MobileTurnGrant,
  type MobileInvite, type MobileSignalRoutes
} from '@muster/mobile-protocol/wire';
import { t } from './i18n';

const GATHER_MS = 5_000;
const CONNECT_MS = 20_000;
const PUBLIC_CONNECT_MS = 36_000;
const LOCAL_FETCH_MS = 4_000;
const LOCAL_HEAD_START_MS = 1_500;
const PUBLIC_FETCH_MS = 19_000;
const DIRECT_ROUTE_PROBE_MS = 4_000;
const MAX_SIGNAL_RESPONSE = 160_000;
const REQUEST_MS = 13_000;
const UPLOAD_REQUEST_MS = 30_000;
const ATTACHMENT_SEND_MS = 180_000;
const DISCONNECTED_GRACE_MS = 8_000;
const SILENCE_GRACE_MS = 8_000;
const REGIONAL_PROBE_MS = 1_800;
const TURN_DIRECT_PROBE_MS = 6_000;
const DIRECT_CONNECTION_FAILURE = '电脑已响应配对，当前网络无法建立直连。';
const RELAY_CONNECTION_FAILURE = '加密中继连接失败，请稍后重试。';
type DataChannel = ReturnType<RTCPeerConnection['createDataChannel']>;
type NativeWebRtcEvent = { data?: unknown };
type NativeWebRtcListener = (event: NativeWebRtcEvent) => void;
interface NativeWebRtcEvents {
  addEventListener(event: string, listener: NativeWebRtcListener): void;
  removeEventListener(event: string, listener: NativeWebRtcListener): void;
}

type MobileDialInvite = Omit<MobileInvite, 'host'> & { host: Pick<MobileHost, 'id'> };

// The module inherits this API at runtime. Its published EventTarget import
// points to a subpath absent from the dependency's TypeScript export map.
function webRtcEvents(target: RTCPeerConnection | DataChannel): NativeWebRtcEvents {
  return target as unknown as NativeWebRtcEvents;
}

export interface ConnectionDiagnostics {
  route?: '局域网' | '国内节点' | 'Cloudflare' | '自托管';
  path?: '直连' | '加密中继';
  stage: '收集候选' | '信令协商' | '直连握手' | '中继握手' | '已连接' | '连接中断' | '请求超时';
  attempts: number;
  gatherMs: number;
  signalMs: number;
  transportMs: number;
  totalMs: number;
  mapped: boolean;
  fallback?: boolean;
}

export class MobileConnectionError extends Error {
  diagnostics?: ConnectionDiagnostics;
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

function validateSdp(sdp: string, relay: boolean): void {
  if (sdp.length > 65_536 || !sdp.startsWith('v=0') || !validMobileTransport(sdp) ||
      (!relay && (readDial(sdp)?.relay || /[ \t]typ[ \t]+relay\b/i.test(sdp)))) {
    throw new MobileConnectionError(t('连接提供了不受支持的传输路径，请在电脑上重新生成配对码。'), 'protocol');
  }
}

// Only called for a verified answer after a direct path has actually failed.
// Never write these short-lived credentials to the stored invite or diagnostics.
async function openTurnGrant(sdp: string, offer: MobileConnectOffer, secret: string): Promise<MobileTurnGrant | undefined> {
  const token = /^a=x-muster-turn:([\w-]{40,2048})$/m.exec(sdp)?.[1];
  if (!token) return;
  try {
    const key = await AESEncryptionKey.import(prove(secret, turnKeyInput(offer)), 'hex');
    const bytes = Buffer.from(token.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const json = await aesDecryptAsync(AESSealedData.fromCombined(bytes), key);
    return parseTurnGrant(JSON.parse(Buffer.from(json).toString('utf8')));
  } catch { return; }
}

function waitForGathering(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const events = webRtcEvents(pc);
    const onState = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const onAbort = () => finish(new MobileConnectionError(t('连接已取消。')));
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

function scopedTimeout(parent: AbortSignal, duration: number, shouldExpire = () => true) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let expired = false;
  const timer = setTimeout(() => {
    if (!shouldExpire()) return;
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
  const interrupted = () => new MobileConnectionError(deadline.expired ? timeoutMessage : t('连接已取消。'));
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
interface SignalPlan {
  remaining: SignalAttempt[];
  hasPublic: boolean;
  localHeadStartExpired: boolean;
  slowRetry?: SignalAttempt;
  dialId: string;
  sequence: number;
  ranking?: Promise<void>;
  relay?: MobileTurnGrant;
  diagnostics: ConnectionDiagnostics;
}

function signalAttempts(endpoints: readonly string[]): SignalAttempt[] {
  const routes = endpoints.map(endpoint => {
    const url = new URL(endpoint);
    const publicSignal = url.protocol === 'https:' && !localSignalHostname(url.hostname);
    return { endpoint, public: publicSignal, timeout: publicSignal ? PUBLIC_FETCH_MS : LOCAL_FETCH_MS };
  });
  const [preferredPublic, ...otherPublic] = routes.filter(route => route.public);
  if (preferredPublic && otherPublic.length) preferredPublic.timeout = 8_000;
  const [preferredLocal, ...otherLocal] = routes.filter(route => !route.public);
  if (!preferredPublic || !preferredLocal) return routes;

  // A slow LAN address must not take the public route's entire budget.
  // Retain one normal LAN attempt if the initial head start was too short.
  return [
    { ...preferredLocal, timeout: LOCAL_HEAD_START_MS },
    preferredPublic, ...otherPublic,
    { ...preferredLocal, retry: true },
    ...otherLocal
  ];
}

// Probe reachability without transmitting an offer, host ID or credential.
// Only race the two known official origins. Do not probe arbitrary saved URLs.
async function rankRegions(routes: SignalAttempt[], signal: AbortSignal): Promise<void> {
  const regions = routes.filter(route => [MOBILE_GLOBAL_ORIGIN, MOBILE_CN_ORIGIN].includes(new URL(route.endpoint).origin));
  if (regions.length !== 2 || signal.aborted) return;
  const scope = scopedTimeout(signal, REGIONAL_PROBE_MS);
  const controller = new AbortController();
  try {
    const first = await waitForNativeStep(() => Promise.any(regions.map(async route => {
      const reply = await fetch(route.endpoint, { method: 'HEAD', signal: controller.signal, redirect: 'error', credentials: 'omit' });
      if (reply.status !== 405 && reply.status !== 204) throw new Error('unavailable');
      return route;
    })), scope, t('节点探测超时。'));
    if (first !== regions[0]) {
      [regions[0]!.endpoint, first.endpoint] = [first.endpoint, regions[0]!.endpoint];
    }
  } catch { /* A proxy can filter HEAD. The signed POST remains authoritative. */ }
  finally { controller.abort(); scope.dispose(); }
}

async function signalBody(response: Response): Promise<Record<string, unknown> | undefined> {
  if (Number(response.headers.get('content-length')) > MAX_SIGNAL_RESPONSE) return undefined;
  const raw = await response.text();
  if (raw.length > MAX_SIGNAL_RESPONSE) return undefined;
  try { return ownObject(JSON.parse(raw)); } catch { return undefined; }
}

const publicBrokerFailures = [
  { status: 504, error: 'connection', message: '公网信令已收到请求，但电脑未及时响应。请检查电脑的网络后重试。' },
  { status: 502, error: 'connection', message: '公网信令收到电脑的无效应答。请在电脑上重启 Muster 后重试。' },
  { status: 503, error: 'unavailable', message: '公网信令可访问，暂时联系不到这台电脑。请确认 Muster 正在运行，并检查电脑端的公网信令状态。' },
  { status: 429, error: 'busy', message: '公网信令繁忙，请稍后重试。' },
] as const;

async function signalHost(invite: MobileDialInvite, sdp: string, plan: SignalPlan, deadline: ReturnType<typeof scopedTimeout>): Promise<{
  answer: MobileConnectAnswer;
  route: SignalAttempt;
  offer: MobileConnectOffer;
}> {
  const { signal } = deadline;
  const revocationKey = prove(invite.secret, revocationKeyInput(invite.host.id, invite.credentialId));
  const revokedSdp = revokedMobileSdp(sdp);
  let localRejected = false;
  let publicRejected = false;
  let publicHttpStatus: number | undefined;
  const confirmedBrokerFailures = new Set<number>();
  let invalidPublicAnswer: MobileConnectionError | undefined;
  let invalidLocalAnswer: MobileConnectionError | undefined;
  while (!signal.aborted) {
    if (plan.remaining[0]?.public && plan.ranking) {
      await plan.ranking;
      plan.ranking = undefined;
      if (signal.aborted) break;
    }
    const next = plan.remaining.shift();
    const attempt = next ?? plan.slowRetry;
    if (!attempt) break;
    if (!next) plan.slowRetry = undefined;
    const { endpoint, public: publicSignal, timeout, retry } = attempt;
    if (retry && !plan.localHeadStartExpired) continue;
    const info = plan.diagnostics;
    info.route = !publicSignal ? '局域网' : new URL(endpoint).origin === MOBILE_CN_ORIGIN ? '国内节点'
      : new URL(endpoint).origin === MOBILE_GLOBAL_ORIGIN ? 'Cloudflare' : '自托管';
    info.attempts++;
    const dial = { id: plan.dialId, sequence: ++plan.sequence, relay: !!plan.relay };
    const proposal: Omit<MobileConnectOffer, 'proof' | 'nonce'> = {
      v: MOBILE_PROTOCOL_VERSION,
      hostId: invite.host.id,
      credentialId: invite.credentialId,
      deviceName: Platform.OS === 'ios' ? 'Muster · iOS' : 'Muster · Android',
      sdp: withDial(sdp, dial)
    };
    // The v1 nonce keeps its 32-byte shape. A tag over the fresh prefix opts
    // into a verified refusal. Old hosts treat the whole value as opaque.
    const challenge = randomHex(MOBILE_REVOCATION_CHALLENGE_BYTES);
    const nonce = challenge + prove(revocationKey, revocationChallengeInput(proposal, challenge)).slice(0, challenge.length);
    const input: Omit<MobileConnectOffer, 'proof'> = { ...proposal, nonce };
    const offer: MobileConnectOffer = { ...input, proof: prove(invite.secret, offerProofInput(input)) };
    if (proposal.sdp.length > 65_536) throw new MobileConnectionError(t('连接描述过长，请重试。'), 'protocol');
    const request = scopedTimeout(signal, timeout);
    try {
      const response = await waitForNativeStep(() => fetch(endpoint, {
        method: 'POST', signal: request.signal,
        redirect: 'error', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(offer)
      }), request, t('信令请求超时。'));
      if (request.signal.aborted) continue;
      if (response.url && response.url !== endpoint) {
        throw new MobileConnectionError(t('配对信令尝试重定向。请在电脑上重新生成配对码。'), 'protocol');
      }
      if (publicSignal && Number.isInteger(response.status) && response.status >= 200 && response.status <= 599) {
        publicHttpStatus = response.status;
      }
      if (response.status === 401) {
        const body = await waitForNativeStep(() => signalBody(response), request, t('信令应答超时。'));
        if (!request.signal.aborted && body?.error === 'pairing') {
          if (publicSignal) publicRejected = true;
          else localRejected = true;
        }
        continue;
      }
      if (!response.ok) {
        const failure = publicSignal && publicBrokerFailures.find(failure => failure.status === response.status);
        if (failure) {
          const body = await waitForNativeStep(() => signalBody(response), request, t('信令应答超时。'));
          if (!request.signal.aborted && body?.error === failure.error) confirmedBrokerFailures.add(failure.status);
        }
        continue;
      }
      const answer = await waitForNativeStep(() => signalBody(response), request, t('信令应答超时。'));
      if (request.signal.aborted) continue;
      const host = ownObject(answer?.host);
      if (publicSignal && !host && answer?.proof === undefined && answer?.sdp === undefined) continue;
      if (!answer || answer.v !== MOBILE_PROTOCOL_VERSION || host?.id !== invite.host.id ||
          typeof host.name !== 'string' || !host.name.trim() || host.name.length > 96 ||
          !mobilePlatform(host.platform) || typeof answer.proof !== 'string' || typeof answer.sdp !== 'string') {
        throw new MobileConnectionError(t('电脑身份与配对码不匹配，请重新配对。'), 'protocol');
      }
      const signed: Omit<MobileConnectAnswer, 'proof'> = {
        v: MOBILE_PROTOCOL_VERSION, sdp: answer.sdp, host: { id: host.id, name: host.name, platform: host.platform }
      };
      if (signed.sdp === revokedSdp) {
        if (matchesProof(answer.proof, prove(revocationKey, revocationAnswerProofInput(offer, signed)))) {
          throw new MobileConnectionError(t('电脑已撤销这台手机的授权，请重新配对。'), 'pairing');
        }
        throw new MobileConnectionError(t('电脑提供的连接证明无法验证，请重新配对。'), 'protocol');
      }
      validateSdp(answer.sdp, dial.relay);
      if (dial.relay) {
        const echo = readDial(answer.sdp);
        if (!echo?.relay || echo.id !== dial.id || echo.sequence !== dial.sequence) {
          throw new MobileConnectionError(t('电脑没有确认加密中继。'), 'protocol');
        }
      }
      if (!matchesProof(answer.proof, prove(invite.secret, answerProofInput(offer, signed)))) {
        throw new MobileConnectionError(t('电脑提供的连接证明无法验证，请重新配对。'), 'protocol');
      }
      return { answer: { ...signed, proof: answer.proof }, route: attempt, offer };
    } catch (error) {
      if (error instanceof MobileConnectionError && !request.signal.aborted) {
        if (error.code === 'pairing') throw error;
        if (publicSignal) invalidPublicAnswer = error;
        else invalidLocalAnswer = error;
      }
      // An unavailable or untrusted route leaves other advertised paths usable.
    } finally {
      if (timeout === LOCAL_HEAD_START_MS) plan.localHeadStartExpired = request.expired;
      request.dispose();
    }
  }
  if (signal.aborted && !deadline.expired) throw new MobileConnectionError(t('连接已取消。'));
  // A stale LAN response may belong to a different device. Keep the diagnosis
  // from the configured public route when it actually responded.
  if (publicRejected || (!plan.hasPublic && localRejected)) {
    throw new MobileConnectionError(t('电脑拒绝了配对请求。请检查电脑上的授权，或重新生成配对码。'), 'pairing-rejected');
  }
  if (invalidPublicAnswer) throw invalidPublicAnswer;
  const failure = publicBrokerFailures.find(failure => confirmedBrokerFailures.has(failure.status));
  if (failure) throw new MobileConnectionError(t(failure.message));
  if (publicHttpStatus !== undefined) {
    throw new MobileConnectionError(t('公网地址已返回 HTTP {{status}}，但未提供有效的信令应答。请检查手机网络和电脑端的公网信令配置。', { status: publicHttpStatus }));
  }
  if (!plan.hasPublic && invalidLocalAnswer) throw invalidLocalAnswer;
  throw new MobileConnectionError(plan.hasPublic
    ? t('手机未收到公网信令的 HTTP 响应。请检查手机网络后重试。')
    : t('找不到这台电脑。请确认 Muster 已打开、手机能访问电脑所在网络，并检查局域网权限。'));
}

interface Pending {
  dispose: () => void;
  resolve: (value: MobilePayload) => void;
  reject: (error: Error) => void;
}

type PassiveRequest = { passive: true; signal?: AbortSignal };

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
  private observedChannelOpen = false;
  private hostReady = false;
  private snapshotPages = false;
  private threadRevisions = false;
  private pairedSecret?: string;
  private latestSignalRoutes?: MobileSignalRoutes;
  private closed = false;
  diagnostics?: ConnectionDiagnostics;
  private silenceTimer?: ReturnType<typeof setTimeout>;
  private disconnectTimer?: ReturnType<typeof setTimeout>;
  onClose?: (error: Error) => void;
  onSignalRoutes?: (routes: MobileSignalRoutes) => void;

  constructor(private readonly pc: RTCPeerConnection, private readonly channel: DataChannel, private readonly relay = false) {
    void this.ready.catch(() => {});
    const data = webRtcEvents(channel);
    data.addEventListener('message', event => this.receive(event.data));
    data.addEventListener('open', () => {
      this.observedChannelOpen = true;
      this.checkReady();
    });
    data.addEventListener('close', () => this.close());
    data.addEventListener('error', () => this.close());
    const peer = webRtcEvents(pc);
    peer.addEventListener('connectionstatechange', this.checkTransport);
    peer.addEventListener('iceconnectionstatechange', this.checkTransport);
  }

  get online(): boolean { return this.opened && !this.closed && this.channel.readyState === 'open'; }
  get dataChannelOpened(): boolean { return this.observedChannelOpen || this.channel.readyState === 'open'; }
  get supportsSnapshotPages(): boolean { return this.snapshotPages; }
  get supportsThreadRevisions(): boolean { return this.threadRevisions; }
  get signalRoutes(): MobileSignalRoutes | undefined { return this.latestSignalRoutes; }

  private get handshakeError(): string {
    return this.relay ? t(RELAY_CONNECTION_FAILURE) : t(DIRECT_CONNECTION_FAILURE);
  }

  private get transportError(): string {
    return this.relay ? t('与电脑的加密中继已中断，请等待重新连接。') : t('与电脑的直连已中断，请等待重新连接。');
  }

  async waitReady(signal: AbortSignal, approval?: AbortSignal): Promise<string | undefined> {
    const expire = () => this.close(new MobileConnectionError(this.dataChannelOpened && approval
      ? t('等待电脑确认配对超时，请重新生成配对码。') : this.handshakeError));
    const fail = () => { if (!approval || !this.dataChannelOpened) expire(); };
    approval?.addEventListener('abort', expire, { once: true });
    if (approval?.aborted) expire();
    signal.addEventListener('abort', fail, { once: true });
    if (signal.aborted) fail();
    try {
      const pairedSecret = await this.ready;
      if (!this.online) throw new MobileConnectionError(t('远程连接已关闭，请重新连接。'));
      return pairedSecret;
    } finally { signal.removeEventListener('abort', fail); approval?.removeEventListener('abort', expire); }
  }

  async request(action: MobileAction, id = randomHex(16), options?: PassiveRequest): Promise<MobilePayload> {
    const signal = options?.signal;
    if (signal?.aborted) throw new MobileConnectionError(t('同步已取消。'));
    if (!this.online) throw new MobileConnectionError(t('远程连接已关闭，请重新连接。'));
    if (this.pending.has(id)) throw new MobileActionError(t('同一操作正在等待电脑确认。'), 'busy');
    const timeout = action.type === 'upload' || action.type === 'image' || action.type === 'workspaceAvatar' ? UPLOAD_REQUEST_MS
      : action.type === 'send' && action.attachmentIds?.length ? ATTACHMENT_SEND_MS : REQUEST_MS;
    return new Promise((resolve, reject) => {
      const stopWaiting = (error: Error) => {
        if (this.pending.get(id) !== result) return;
        this.pending.delete(id);
        result.dispose();
        reject(error);
      };
      const cancel = () => stopWaiting(new MobileConnectionError(t('同步已取消。')));
      const timer = setTimeout(() => {
        const error = new MobileConnectionError(t('电脑暂时没有回应，已停止等待。'));
        // An optional cache refresh must not reset the connection used for live work.
        stopWaiting(error);
        if (!options?.passive && !this.closed) {
          // Fail only this operation; a late response or any other incoming
          // data proves liveness. Never replay writes, sends or approvals.
          this.silenceTimer ??= setTimeout(() => {
            if (this.diagnostics) this.diagnostics.stage = '请求超时';
            this.close(error);
          }, SILENCE_GRACE_MS);
        }
      }, timeout);
      const result: Pending = { resolve, reject, dispose: () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      } };
      this.pending.set(id, result);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        for (const frame of packMobileFrames({ ...action, id })) this.channel.send(frame);
      } catch {
        this.close(new MobileConnectionError(t('无法将消息发给电脑，请重新连接。')));
      }
    });
  }

  close(error: Error = new MobileConnectionError(this.relay ? t('已断开和电脑的加密中继。') : t('已断开和电脑的直连。'))): void {
    if (this.closed) return;
    this.observedChannelOpen = this.dataChannelOpened;
    this.closed = true;
    clearTimeout(this.silenceTimer);
    if (this.diagnostics && error instanceof MobileConnectionError) {
      error.diagnostics = { ...this.diagnostics, stage: this.diagnostics.stage === '请求超时' ? '请求超时' : '连接中断' };
    }
    this.clearDisconnectTimer();
    this.readyReject(error);
    for (const waiter of this.pending.values()) {
      waiter.dispose();
      waiter.reject(error);
    }
    this.pending.clear();
    this.channel.close();
    this.pc.close();
    this.onClose?.(error);
  }

  private receive(raw: unknown): void {
    if (this.closed) return;
    this.observedChannelOpen = true;
    if (typeof raw !== 'string') { this.close(); return; }
    clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
    const frame = this.reader.read(raw);
    if (frame.kind === 'partial') return;
    if (frame.kind === 'invalid') { this.close(); return; }
    const value = ownObject(frame.value);
    if (value?.type === 'ready') {
      if (this.hostReady || (value.pairedSecret !== undefined &&
          (typeof value.pairedSecret !== 'string' || !MOBILE_SECRET.test(value.pairedSecret)))) {
        this.close(new MobileConnectionError(t('电脑提供的授权凭据无效，请更新两端版本后重新配对。'), 'protocol'));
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
    waiter.dispose();
    const response = value as unknown as MobileResponse;
    if (response.ok === true && ['snapshot', 'snapshotPage', 'thread', 'threadUnchanged', 'receipt', 'image'].includes(response.data?.type)) {
      waiter.resolve(response.data);
    } else if (response.ok === false && typeof response.error?.message === 'string') {
      waiter.reject(new MobileActionError(response.error.message, response.error.code));
    } else {
      waiter.reject(new MobileConnectionError(t('电脑返回了不受支持的消息，请更新双方版本。'), 'protocol'));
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
      this.close(new MobileConnectionError(this.opened ? this.transportError : this.handshakeError));
      return;
    }
    if (!this.opened || (state !== 'disconnected' && ice !== 'disconnected')) {
      this.clearDisconnectTimer();
      return;
    }
    this.disconnectTimer ??= setTimeout(() => {
      this.disconnectTimer = undefined;
      if (this.pc.connectionState === 'disconnected' || this.pc.iceConnectionState === 'disconnected') {
        this.close(new MobileConnectionError(this.transportError));
      }
    }, DISCONNECTED_GRACE_MS);
  };

  private clearDisconnectTimer(): void {
    clearTimeout(this.disconnectTimer);
    this.disconnectTimer = undefined;
  }
}

export async function connectMobileHost(invite: MobileDialInvite, signal: AbortSignal, pairing = false): Promise<{
  connection: MobileConnection;
  host: MobileHost;
  endpoint: string;
  pairedSecret?: string;
}> {
  const attempts = signalAttempts(invite.endpoints);
  const started = Date.now();
  const diagnostics: ConnectionDiagnostics = {
    stage: '收集候选', attempts: 0, gatherMs: 0, signalMs: 0, transportMs: 0, mapped: false, totalMs: 0
  };
  const plan: SignalPlan = { remaining: attempts, hasPublic: attempts.some(route => route.public), localHeadStartExpired: false,
    dialId: randomHex(16), sequence: 0, diagnostics };
  const deadline = scopedTimeout(signal, plan.hasPublic ? PUBLIC_CONNECT_MS : CONNECT_MS);
  const approvalDeadline = pairing ? scopedTimeout(signal, MOBILE_PAIRING_LIFETIME_MS) : undefined;
  const probeLife = new AbortController();
  const cancelProbes = () => probeLife.abort();
  deadline.signal.addEventListener('abort', cancelProbes, { once: true });
  plan.ranking = deadline.signal.aborted ? undefined : rankRegions(attempts, probeLife.signal);
  let triedGrant = false;
  let earlierTransportFailure: unknown;
  let stageStart = started;
  const stage = (next: ConnectionDiagnostics['stage']) => {
    const now = Date.now();
    if (diagnostics.stage === '收集候选') diagnostics.gatherMs += now - stageStart;
    else if (diagnostics.stage === '信令协商') diagnostics.signalMs += now - stageStart;
    else diagnostics.transportMs += now - stageStart;
    stageStart = now;
    diagnostics.totalMs = now - started;
    diagnostics.stage = next;
  };
  try {
    while (true) {
      let pc: RTCPeerConnection | undefined;
      let connection: MobileConnection | undefined;
      let probe: ReturnType<typeof scopedTimeout> | undefined;
      let answeredRoute: SignalAttempt | undefined;
      let connected = false;
      let relayAnswer: { sdp: string; offer: MobileConnectOffer } | undefined;
      try {
        if (deadline.signal.aborted) throw new MobileConnectionError(t('连接已取消。'));
        stage('收集候选');
        const turn = plan.relay;
        const peer = new RTCPeerConnection({
          iceServers: turn ? turn.urls.map(urls => ({ urls, username: turn.username, credential: turn.credential }))
            : (invite.stunUrls ?? []).map(urls => ({ urls })),
          ...(turn ? { iceTransportPolicy: 'relay' as const } : {}), bundlePolicy: 'max-bundle'
        });
        pc = peer;
        const current = new MobileConnection(peer, peer.createDataChannel(MOBILE_CHANNEL_LABEL, { ordered: true }), !!turn);
        connection = current;
        const preparationTimeout = t('连接准备超时，请重试。');
        const offer = await waitForNativeStep(() => peer.createOffer(), deadline, preparationTimeout);
        await waitForNativeStep(() => peer.setLocalDescription(offer), deadline, preparationTimeout);
        await waitForGathering(peer, deadline.signal);
        const sdp = peer.localDescription?.sdp ?? '';
        if (turn && !/^a=candidate:.*[ \t]typ[ \t]+relay\b/im.test(sdp)) {
          throw new MobileConnectionError(t('无法取得中继地址，请检查网络或中继服务。'));
        }
        if (!turn) validateSdp(sdp, false);
        diagnostics.mapped ||= /[ \t]typ[ \t]+srflx\b/i.test(sdp);
        stage('信令协商');
        const { answer, route, offer: signedOffer } = await signalHost(invite, sdp, plan, deadline);
        answeredRoute = route;
        stage(turn ? '中继握手' : '直连握手');
        if (!triedGrant && /^a=x-muster-turn:/m.test(answer.sdp)) relayAnswer = { sdp: answer.sdp, offer: signedOffer };
        if (!turn && (relayAnswer || plan.remaining.some(route => !route.retry || plan.localHeadStartExpired))) {
          // An open channel may already have consumed a one-use invite on the
          // desktop. Give its authenticated ready frame the original deadline.
          probe = scopedTimeout(deadline.signal, relayAnswer ? TURN_DIRECT_PROBE_MS : DIRECT_ROUTE_PROBE_MS, () => !current.dataChannelOpened);
        }
        const transportDeadline = probe ?? deadline;
        await waitForNativeStep(() => peer.setRemoteDescription({ type: 'answer', sdp: nativeSdp(answer.sdp) }), transportDeadline, turn ? t(RELAY_CONNECTION_FAILURE) : t(DIRECT_CONNECTION_FAILURE));
        const pairedSecret = await current.waitReady(transportDeadline.signal, approvalDeadline?.signal);
        stage('已连接');
        diagnostics.path = turn ? '加密中继' : '直连';
        current.diagnostics = { ...diagnostics };
        connected = true;
        return { connection: current, host: answer.host, endpoint: route.endpoint, pairedSecret };
      } catch (error) {
        if (answeredRoute && relayAnswer && !connection?.dataChannelOpened && !deadline.signal.aborted) {
          connection?.close();
          triedGrant = true;
          const grant = await waitForNativeStep(() => openTurnGrant(relayAnswer!.sdp, relayAnswer!.offer, invite.secret),
            deadline, t('中继凭据验证超时。'));
          if (grant) {
            diagnostics.fallback = true;
            plan.relay = grant;
            // A node may disappear between the direct answer and the relay offer.
            // Reuse only the public routes already advertised by this desktop.
            const primary = answeredRoute;
            const backups = plan.remaining.filter(route => route.public && route.endpoint !== primary.endpoint);
            const timeout = primary.public ? (backups.length ? 8_000 : PUBLIC_FETCH_MS) : LOCAL_FETCH_MS;
            plan.remaining = [{ ...primary, retry: false, timeout }, ...backups];
            plan.slowRetry = undefined;
            earlierTransportFailure = undefined;
            continue;
          }
        }
        if (answeredRoute && (probe || plan.slowRetry) && !connection?.dataChannelOpened && !deadline.signal.aborted) {
          // If the early path was merely slow, a failed alternate signal can
          // still leave it a full transport attempt within the original budget.
          if (probe?.expired && !plan.slowRetry) {
            plan.slowRetry = { endpoint: answeredRoute.endpoint, public: answeredRoute.public,
              timeout: answeredRoute.public ? PUBLIC_FETCH_MS : LOCAL_FETCH_MS };
          }
          earlierTransportFailure = error;
          continue;
        }
        if (answeredRoute || signal.aborted || (error instanceof MobileConnectionError && error.code === 'pairing')) throw error;
        throw earlierTransportFailure ?? error;
      } finally {
        probe?.dispose();
        if (!connected) {
          if (connection) connection.close();
          else pc?.close();
        }
      }
    }
  } catch (error) {
    stage(diagnostics.stage);
    const failure = error instanceof MobileConnectionError ? error :
      new MobileConnectionError(plan.relay ? t(RELAY_CONNECTION_FAILURE) : t('无法完成连接协商，请稍后重试。'));
    failure.diagnostics = { ...diagnostics };
    throw failure;
  } finally {
    deadline.signal.removeEventListener('abort', cancelProbes);
    probeLife.abort();
    approvalDeadline?.dispose();
    deadline.dispose();
  }
}
