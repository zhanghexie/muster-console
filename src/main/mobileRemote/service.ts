import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RTCDataChannel, RTCPeerConnection } from 'werift';
import {
  answerProofInput, MOBILE_CHANNEL_LABEL, MOBILE_PROTOCOL_VERSION, offerProofInput,
  MOBILE_PAIRING_LIFETIME_MS,
  MOBILE_REVOCATION_CHALLENGE_BYTES, MOBILE_SNAPSHOT_MAX_BYTES, MOBILE_SNAPSHOT_MAX_PAGES, MOBILE_SNAPSHOT_PAGE_BYTES,
  revocationAnswerProofInput, revocationChallengeInput, revocationKeyInput, revokedMobileSdp,
  type MobileConnectAnswer, type MobileConnectOffer, type MobileHost, type MobileRequest, type MobileResponseResult, type MobileSnapshot, type MobileSnapshotPage
} from '../../../packages/mobile-protocol';
import {
  readDial, withDial, nativeSdp, parseTurnGrant, turnKeyInput, type MobileTurnGrant, type MobileDial,
  formatMobilePairingCode, MobileFrameReader, MOBILE_CREDENTIAL_ID, MOBILE_MAX_JSON, MOBILE_SECRET,
  ownObject, packMobileFrames, parseMobileOffer, parseMobileRequest, parseMobileSignalRoutes, type MobileSignalRoutes
} from '../../../packages/mobile-protocol/wire';
import { writeTextAtomicSync } from '../atomicJson';
import { t } from '../../shared/i18n';
import { AcceptedWork } from '../net/acceptedWork';
import { MobileUploads, type MobileReceivedAttachment } from './uploads';
import { MobileSchedulerGrants, type MobileSchedulerGrant, type MobileSchedulerBinding } from './schedulerGrants';

const NONCE_LIFETIME_MS = 10 * 60_000;
const OPEN_TIMEOUT_MS = 22_000;
const MAX_SIGNAL_BYTES = 160_000;
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const SIGNAL_ROUTE_BUFFER_THRESHOLD = MAX_BUFFERED_BYTES - 64 * 1024;
const MAX_PENDING_OFFERS = 16;
const MAX_DEVICES = 128;
const MAX_REVOKED_DEVICES = 256;
const SNAPSHOT_LIFETIME_MS = 30_000;
const SNAPSHOT_RETAINED_BYTES = 2 * MOBILE_SNAPSHOT_MAX_BYTES;

type SnapshotRows = Pick<MobileSnapshot, 'agents' | 'conversations'>;

interface PagedSnapshot {
  pages: SnapshotRows[];
  revision: string;
  cursor: string;
  index: number;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

interface Credential {
  id: string;
  secret: string;
  name: string;
  pairedAt: number;
}

type RevokedGrant = { id: string; key: string };

interface StoredMobileCredentials {
  version: 1;
  hostId: string;
  hostedSecret?: string;
  credentials: Credential[];
  revocations: RevokedGrant[];
}

export type PairedMobileDevice = Omit<Credential, 'secret'> & { connected: boolean };
export type MobileOperations = {
  dispatch(request: MobileRequest, signal?: AbortSignal, attachments?: readonly MobileReceivedAttachment[],
    grant?: MobileSchedulerGrant): Promise<MobileResponseResult>;
};

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  channel?: RTCDataChannel;
  timer: ReturnType<typeof setTimeout>;
  controller: AbortController;
  requests: number;
  ready: boolean;
  pendingInvite?: PendingInvite;
  signalRoutes?: MobileSignalRoutes;
  snapshot?: PagedSnapshot;
}

interface PendingInvite {
  id: string;
  endpoints: string[];
  dial?: MobileDial;
  confirming?: boolean;
  proofKey: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  controller: AbortController;
  claimed: boolean;
}

function pairingDeviceName(name: string): string {
  return name === 'Muster · iOS' || name === 'Muster · Android' ? name : 'Muster';
}

function validCredential(value: unknown): value is Credential {
  const obj = ownObject(value);
  return !!obj && typeof obj.id === 'string' && MOBILE_CREDENTIAL_ID.test(obj.id) &&
    typeof obj.secret === 'string' && MOBILE_SECRET.test(obj.secret) &&
    typeof obj.name === 'string' && obj.name.length > 0 && obj.name.length <= 80 &&
    typeof obj.pairedAt === 'number' && Number.isFinite(obj.pairedAt);
}

function validRevocation(value: unknown): value is RevokedGrant {
  const item = ownObject(value);
  return !!item && typeof item.id === 'string' && MOBILE_CREDENTIAL_ID.test(item.id) &&
    typeof item.key === 'string' && MOBILE_SECRET.test(item.key);
}

function readCredentials(file: string): StoredMobileCredentials {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, hostId: randomBytes(16).toString('hex'), credentials: [], revocations: [] };
    }
    throw error;
  }
  const parsed = ownObject(JSON.parse(raw));
  if (!parsed || parsed.version !== 1 || typeof parsed.hostId !== 'string' ||
      !MOBILE_CREDENTIAL_ID.test(parsed.hostId) || !Array.isArray(parsed.credentials) ||
      parsed.credentials.length > MAX_DEVICES || !parsed.credentials.every(validCredential) ||
      new Set(parsed.credentials.map(item => item.id)).size !== parsed.credentials.length) {
    throw new Error('手机配对凭据文件损坏，请检查应用诊断日志');
  }
  const revocations = parsed.revocations === undefined ? [] : parsed.revocations;
  if (!Array.isArray(revocations) || revocations.length > MAX_REVOKED_DEVICES || !revocations.every(validRevocation) ||
      new Set([...parsed.credentials, ...revocations].map(item => item.id)).size !== parsed.credentials.length + revocations.length) {
    throw new Error('手机配对撤销记录损坏，请检查应用诊断日志');
  }
  const hostedSecret = parsed.hostedSecret;
  if (hostedSecret !== undefined && (typeof hostedSecret !== 'string' || !MOBILE_SECRET.test(hostedSecret))) {
    throw new Error('手机公网注册凭据文件损坏，请检查应用诊断日志');
  }
  return { version: 1, hostId: parsed.hostId, hostedSecret, credentials: parsed.credentials, revocations };
}

function computeProof(secret: string, input: string): string {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(input).digest('hex');
}

// The relay password is short-lived and never visible to the signaling
// broker forwarding this answer. Derive a different AEAD key per signed offer.
function sealTurn(grant: MobileTurnGrant, secret: string, offer: MobileConnectOffer): string {
  const key = Buffer.from(computeProof(secret, turnKeyInput(offer)), 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = cipher.update(JSON.stringify(grant), 'utf8');
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

function matchesProof(actual: string, expected: string): boolean {
  return actual.length === expected.length && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

function writeSignal(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Read signaling metadata only. Abort and size limits leave no accepted-work lease behind. */
async function readSignal(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers['content-length']) > MAX_SIGNAL_BYTES) return null;
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of req) {
      if (!Buffer.isBuffer(chunk)) return null;
      length += chunk.length;
      if (length > MAX_SIGNAL_BYTES) return null;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { return null; }
}

/** Quarantines the wide legacy Web IPC surface behind an independently paired DataChannel. */
export class MobileRemoteService {
  readonly host: MobileHost;
  private stored: StoredMobileCredentials;
  private readonly schedulerGrants: MobileSchedulerGrants;
  private invite: PendingInvite | undefined;
  private readonly seenNonces = new Map<string, number>();
  private readonly peers = new Set<Peer>();
  private readonly active = new Map<string, Peer>();
  private readonly closing = new Set<Promise<void>>();
  private readonly work = new AcceptedWork();
  private readonly uploads = new MobileUploads();
  private stunUrls: string[] = [];
  private readonly turnGrants = new Map<string, MobileTurnGrant>();

  setTurnGrant(endpoint: string, value?: unknown): void {
    const grant = parseTurnGrant(value);
    if (grant) this.turnGrants.set(endpoint, grant);
    else this.turnGrants.delete(endpoint);
  }
  private signalRoutes?: MobileSignalRoutes;
  private snapshotBytes = 0;
  private creating = 0;

  constructor(
    private readonly file: string,
    profile: Omit<MobileHost, 'id'>,
    private readonly operations: MobileOperations,
    private readonly readSignalEndpoints?: () => string[],
    private readonly confirmPairing: (deviceName: string, signal: AbortSignal) => Promise<boolean> = async () => false
  ) {
    this.stored = readCredentials(file);
    this.host = { ...profile, id: this.stored.hostId };
    this.schedulerGrants = new MobileSchedulerGrants(this.host.id);
    for (const credential of this.stored.credentials) this.schedulerGrants.register(credential);
  }

  deliverySignal(scope: string): AbortSignal | undefined {
    return this.work.accepting ? this.schedulerGrants.signalFor(scope) : undefined;
  }

  restoreSchedulerGrant(digest: string, proof: string): MobileSchedulerBinding | undefined {
    return this.work.accepting ? this.schedulerGrants.restore(digest, proof) : undefined;
  }

  list(): PairedMobileDevice[] {
    return this.stored.credentials.map(({ id, name, pairedAt }) => ({ id, name, pairedAt, connected: this.active.has(id) }));
  }

  officialRegistrationKey(origin: string): string {
    let secret = this.stored.hostedSecret;
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      this.saveCredentials({ ...this.stored, hostedSecret: secret });
    }
    return computeProof(secret, JSON.stringify(['muster-mobile-host-v1', origin, this.host.id]));
  }

  setStunUrls(stunUrls: string[]): void {
    this.stunUrls = stunUrls;
  }

  refreshSignalRoutes(): MobileSignalRoutes | undefined {
    const endpoints = this.readSignalEndpoints?.();
    const routes = endpoints && parseMobileSignalRoutes({ endpoints, stunUrls: this.stunUrls });
    if (!routes) {
      this.signalRoutes = undefined;
      return;
    }

    const previous = this.signalRoutes;
    if (previous && previous.endpoints.length === routes.endpoints.length && previous.stunUrls.length === routes.stunUrls.length &&
        previous.endpoints.every((value, index) => value === routes.endpoints[index]) &&
        previous.stunUrls.every((value, index) => value === routes.stunUrls[index])) return previous;

    this.signalRoutes = routes;
    for (const peer of this.active.values()) this.sendSignalRoutes(peer);
    return routes;
  }

  createInvite(endpoint: string, alternates: string[] = []): { id: string; link: string; expiresAt: number; endpoint: string } {
    if (!this.work.accepting) throw new Error('手机远控服务已停止');
    if (this.stored.credentials.length >= MAX_DEVICES) throw new Error('请先撤销不再使用的手机授权');
    const id = randomBytes(16).toString('hex');
    const key = randomBytes(32);
    const pairingId = Buffer.from(this.host.id + id, 'hex').toString('base64url');
    const fields = { endpoint, pairingId, exchangeToken: key.toString('base64url') };
    const others = alternates.filter(url => url !== endpoint).slice(0, 2);
    let link = formatMobilePairingCode({ ...fields, alternates: others });
    while (!link && others.length) {
      others.pop();
      link = formatMobilePairingCode({ ...fields, alternates: others });
    }
    if (!link) throw new Error(t('信令地址过长或格式不受支持，请选择较短的配对地址。'));
    const expiresAt = Date.now() + MOBILE_PAIRING_LIFETIME_MS;
    this.cancelInvite();
    const timer = setTimeout(() => this.cancelInvite(id), MOBILE_PAIRING_LIFETIME_MS);
    timer.unref();
    const normalizedEndpoint = new URL(endpoint).href;
    this.invite = {
      id, endpoints: [normalizedEndpoint, ...others.map(url => new URL(url).href)], expiresAt, timer, proofKey: key.toString('hex'), claimed: false, controller: new AbortController()
    };
    return { id, link, expiresAt, endpoint: normalizedEndpoint };
  }

  pendingInviteId(): string | undefined {
    return this.liveInvite()?.id;
  }

  cancelInvite(id = this.invite?.id): boolean {
    const invite = this.invite;
    if (!invite || invite.id !== id) return false;
    this.finishInvite(invite);
    return true;
  }

  private liveInvite(): PendingInvite | undefined {
    const invite = this.invite;
    if (invite && invite.expiresAt <= Date.now()) {
      this.finishInvite(invite);
      return undefined;
    }
    return invite;
  }

  private finishInvite(invite: PendingInvite, authorizedPeer?: Peer): void {
    if (this.invite !== invite) return;
    this.invite = undefined;
    invite.proofKey = '';
    clearTimeout(invite.timer);
    invite.controller.abort();
    for (const peer of this.peers) {
      if (peer.pendingInvite === invite && peer !== authorizedPeer) this.drop(peer);
    }
  }

  revoke(id: string): void {
    const grant = this.stored.credentials.find(entry => entry.id === id);
    if (!grant) return;
    const key = computeProof(grant.secret, revocationKeyInput(this.host.id, id));
    const revocations = [...this.stored.revocations.slice(1 - MAX_REVOKED_DEVICES), { id, key }];
    this.persist(this.stored.credentials.filter(entry => entry.id !== id), revocations);
    this.schedulerGrants.revoke(id);
    for (const peer of this.peers) if (peer.id === id) this.drop(peer);
  }

  stopAdmission(): void {
    this.work.stopAdmission();
    this.schedulerGrants.close();
    this.cancelInvite();
    for (const peer of this.peers) this.drop(peer);
  }

  async stop(): Promise<void> {
    this.stopAdmission();
    await this.work.drain();
    while (this.closing.size) await Promise.allSettled([...this.closing]);
  }

  async handleSignal(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      writeSignal(res, 405, { error: 'method' });
      return;
    }
    if (!this.work.accepting) {
      writeSignal(res, 503, { error: 'unavailable' });
      return;
    }
    req.setTimeout(10_000, () => req.destroy());
    const result = await this.exchangeSignal(await readSignal(req));
    writeSignal(res, result.status, result.body);
  }

  async exchangeSignal(raw: unknown, rendezvousEndpoint?: string): Promise<{ status: number; body: unknown }> {
    const rejected = (status: number, error: string) => ({ status, body: { error } });
    if (!this.work.accepting) return rejected(503, 'unavailable');
    return this.work.run(async () => {
      const offer = parseMobileOffer(raw);
      if (!offer) return rejected(400, 'offer');
      if (offer.hostId !== this.host.id) return rejected(409, 'connection');
      const now = Date.now();
      for (const [nonce, expiry] of this.seenNonces) if (expiry <= now) this.seenNonces.delete(nonce);
      const nonce = offer.credentialId + ':' + offer.nonce;
      const knownSecret = this.pairedSecret(offer.credentialId);
      const invite = knownSecret ? undefined : this.liveInvite();
      const matchesRoute = invite && (rendezvousEndpoint ? invite.endpoints.includes(rendezvousEndpoint)
        : invite.endpoints.some(url => url.startsWith('http://')));
      const dial = readDial(offer.sdp);
      // Before the data channel opens, the same phone may retry a lost reply
      // or switch to TURN. A new attempt must supersede, never race, its peer.
      const retry = dial && invite?.dial && !invite.confirming &&
        dial.id === invite.dial.id && dial.sequence > invite.dial.sequence;
      const pending = invite?.id === offer.credentialId && (!invite.claimed || retry) && matchesRoute
        ? invite : undefined;
      const secret = knownSecret ?? pending?.proofKey;
      if (!secret) return this.rejectPairing(offer);
      if (!matchesProof(offer.proof, computeProof(secret, offerProofInput(offer)))) return rejected(401, 'pairing');
      if (this.seenNonces.has(nonce)) return rejected(409, 'nonce');
      if (this.seenNonces.size >= 2048 || this.creating + this.peers.size - this.active.size >= MAX_PENDING_OFFERS) {
        return rejected(429, 'busy');
      }
      this.seenNonces.set(nonce, now + NONCE_LIFETIME_MS);
      const turn = dial && [this.turnGrants.get(rendezvousEndpoint ?? ''), ...this.turnGrants.values()]
        .find(value => parseTurnGrant(value));
      if (dial?.relay && !turn) return rejected(503, 'connection');
      if (pending) {
        pending.claimed = true;
        pending.dial = dial;
        for (const old of this.peers) {
          if (old.pendingInvite !== pending) continue;
          old.pendingInvite = undefined;
          this.drop(old);
        }
      }
      const stillAuthorized = () => pending ? this.liveInvite() === pending && pending.dial === dial : this.pairedSecret(offer.credentialId) === knownSecret;
      this.creating++;
      let peer: Peer | undefined;
      try {
        const { RTCPeerConnection } = await import('werift');
        if (!this.work.accepting) return rejected(503, 'unavailable');
        if (!stillAuthorized()) return this.rejectPairing(offer);
        const pc = new RTCPeerConnection({
          iceServers: [
            ...this.stunUrls.map(urls => ({ urls })),
            ...(dial?.relay && turn ? turn.urls.map(urls => ({ urls, username: turn.username, credential: turn.credential })) : [])
          ],
          iceUseDefaultStunServer: false,
          bundlePolicy: 'max-bundle'
        });
        const connection: Peer = {
          id: offer.credentialId, pc, controller: new AbortController(), ready: false, requests: 0, pendingInvite: pending,
          timer: setTimeout(() => this.drop(connection), OPEN_TIMEOUT_MS)
        };
        peer = connection;
        this.peers.add(connection);
        pc.connectionStateChange.subscribe(state => {
          if (state === 'closed' || state === 'failed') this.drop(connection);
        });
        const deviceName = pending ? pairingDeviceName(offer.deviceName) : offer.deviceName;
        pc.onDataChannel.subscribe(channel => this.attachChannel(connection, channel, knownSecret, deviceName));
        await pc.setRemoteDescription({ type: 'offer', sdp: nativeSdp(offer.sdp) });
        await pc.setLocalDescription(await pc.createAnswer());
        let sdp = pc.localDescription?.sdp;
        if (!stillAuthorized()) {
          this.drop(connection);
          return this.rejectPairing(offer);
        }
        if (!sdp || !this.peers.has(connection)) {
          this.drop(connection);
          return rejected(409, 'connection');
        }
        if (turn && dial) {
          sdp = dial.relay ? withDial(sdp, dial)
            : sdp + 'a=x-muster-turn:' + sealTurn(turn, secret, offer) + '\r\n';
        }
        const answer: Omit<MobileConnectAnswer, 'proof'> = { v: MOBILE_PROTOCOL_VERSION, host: this.host, sdp };
        return { status: 200, body: { ...answer, proof: computeProof(secret, answerProofInput(offer, answer)) } };
      } catch (error) {
        if (peer) this.drop(peer);
        else if (pending && !dial) this.finishInvite(pending);
        console.warn('[mobile-remote] ICE negotiation failed:', error instanceof Error ? error.name : 'unknown');
        return rejected(503, 'connection');
      } finally {
        this.creating--;
      }
    });
  }

  private rejectPairing(offer: MobileConnectOffer): { status: number; body: unknown } {
    const declined = { status: 401, body: { error: 'pairing' } };
    const grant = this.stored.revocations.find(entry => entry.id === offer.credentialId);
    if (!grant) return declined;
    const split = MOBILE_REVOCATION_CHALLENGE_BYTES * 2;
    const tag = computeProof(grant.key, revocationChallengeInput(offer, offer.nonce.slice(0, split))).slice(0, split);
    if (!matchesProof(offer.nonce.slice(split), tag)) return declined;
    const sdp = revokedMobileSdp(offer.sdp);
    if (!sdp) return declined;
    const answer: Omit<MobileConnectAnswer, 'proof'> = { v: MOBILE_PROTOCOL_VERSION, host: this.host, sdp };
    return { status: 200, body: { ...answer, proof: computeProof(grant.key, revocationAnswerProofInput(offer, answer)) } };
  }

  private pairedSecret(id: string): string | undefined {
    return this.stored.credentials.find(entry => entry.id === id)?.secret;
  }

  private persist(credentials: Credential[], revocations = this.stored.revocations): void {
    this.saveCredentials({ ...this.stored, credentials, revocations });
  }

  private saveCredentials(next: StoredMobileCredentials): void {
    writeTextAtomicSync(this.file, JSON.stringify(next), { mode: 0o600 });
    this.stored = next;
  }

  private attachChannel(peer: Peer, channel: RTCDataChannel, knownSecret: string | undefined, deviceName: string): void {
    if (peer.channel || channel.label !== MOBILE_CHANNEL_LABEL || !channel.ordered ||
        channel.maxPacketLifeTime != null || channel.maxRetransmits != null || !this.peers.has(peer)) {
      this.drop(peer);
      return;
    }
    peer.channel = channel;
    const reader = new MobileFrameReader();
    let opening = false;
    const onOpen = async () => {
      if (opening) return;
      opening = true;
      const invite = peer.pendingInvite;
      const authorized = () => this.peers.has(peer) && this.work.accepting &&
        (invite ? this.liveInvite() === invite : this.pairedSecret(peer.id) === knownSecret);
      if (!authorized()) {
        this.drop(peer);
        return;
      }
      let pairedSecret: string | undefined;
      try {
        if (invite) {
          invite.confirming = true;
          // Keep the original invite deadline while the desktop confirmation is visible.
          clearTimeout(peer.timer);
          if (!await this.confirmPairing(deviceName, invite.controller.signal) || !authorized()) {
            this.send(peer, { type: 'connectionError', message: '桌面未批准这次配对。请重新生成配对码。' });
            this.drop(peer);
            return;
          }
          pairedSecret = randomBytes(32).toString('hex');
          const credential = { id: peer.id, secret: pairedSecret, name: deviceName, pairedAt: Date.now() };
          this.persist([...this.stored.credentials, credential]);
          this.schedulerGrants.register(credential);
          this.finishInvite(invite, peer);
          peer.pendingInvite = undefined;
        }
      } catch {
        this.send(peer, { type: 'connectionError', message: '无法保存手机授权，请检查宿主存储权限' });
        this.drop(peer);
        return;
      }
      const previous = this.active.get(peer.id);
      if (previous && previous !== peer) this.drop(previous);
      const signalRoutes = this.refreshSignalRoutes();
      clearTimeout(peer.timer);
      peer.ready = true;
      peer.signalRoutes = signalRoutes;
      this.active.set(peer.id, peer);
      this.send(peer, { type: 'ready', pairedSecret, snapshotPages: true, threadRevisions: true, signalRoutes });
    };
    channel.stateChanged.subscribe(state => {
      if (state === 'open') void onOpen();
      if (state === 'closing' || state === 'closed') this.drop(peer);
    });
    channel.bufferedAmountLowThreshold = SIGNAL_ROUTE_BUFFER_THRESHOLD;
    channel.bufferedAmountLow.subscribe(() => queueMicrotask(() => this.sendSignalRoutes(peer)));
    channel.onMessage.subscribe(raw => {
      if (!peer.ready || !this.work.accepting || this.active.get(peer.id) !== peer) return;
      if (typeof raw !== 'string') { this.drop(peer); return; }
      const frame = reader.read(raw);
      if (frame.kind === 'invalid') { this.drop(peer); return; }
      if (frame.kind === 'complete') this.receive(peer, frame.value);
    });
    if (channel.readyState === 'open') void onOpen();
  }

  private receive(peer: Peer, value: unknown): void {
    const request = parseMobileRequest(value);
    if (!request) { this.drop(peer); return; }
    if (peer.requests >= 8) {
      this.send(peer, { id: request.id, ok: false, error: { code: 'busy', message: '宿主请求过多，请稍后重试' } });
      return;
    }
    peer.requests++;
    void this.work.run(async () => {
      if (peer.controller.signal.aborted) return;
      const result = await this.dispatch(peer, request);
      if (!peer.controller.signal.aborted) this.send(peer, { ...result, id: request.id });
    }).catch(() => {
      if (!peer.controller.signal.aborted) {
        this.send(peer, { id: request.id, ok: false, error: { code: 'failed', message: '宿主处理失败，请刷新后重试' } });
      }
    }).finally(() => { peer.requests--; });
  }

  private async dispatch(peer: Peer, request: MobileRequest): Promise<MobileResponseResult> {
    if (request.type === 'snapshotPage') return this.snapshotPage(peer, request);
    if (request.type === 'snapshot') {
      const result = await this.operations.dispatch({ ...request, id: peer.id + ':' + request.id }, peer.controller.signal);
      return Buffer.byteLength(JSON.stringify(result)) < MOBILE_MAX_JSON - 128 ? result
        : { ok: false, error: { code: 'failed', message: '会话列表过大，请更新手机 App 后重试。' } };
    }
    if (request.type === 'upload') {
      const error = this.uploads.append(peer, request);
      return error ? { ok: false, error } : { ok: true, data: { type: 'receipt' } };
    }
    if (request.type === 'discardUploads') {
      this.uploads.cancel(peer, request.target, request.attachmentIds);
      return { ok: true, data: { type: 'receipt' } };
    }
    const staged = request.type === 'send' && request.attachmentIds?.length
      ? this.uploads.take(peer, request.target, request.attachmentIds) : undefined;
    if (request.type === 'send' && request.attachmentIds?.length && !staged) {
      return { ok: false, error: { code: 'bad_request', message: '附件尚未上传完整或会话已变更，请重新发送。' } };
    }
    try {
      const grant = request.type === 'send' && request.target.kind === 'agent' ? this.schedulerGrants.forDevice(peer.id) : undefined;
      return await this.operations.dispatch({ ...request, id: peer.id + ':' + request.id }, peer.controller.signal, staged?.files, grant);
    } finally { staged?.release(); }
  }

  private async snapshotPage(peer: Peer, request: Extract<MobileRequest, { type: 'snapshotPage' }>): Promise<MobileResponseResult> {
    if (request.cursor) {
      if (peer.snapshot?.cursor === request.cursor) return { ok: true, data: this.takeSnapshotPage(peer.snapshot, peer) };
      return { ok: false, error: { code: 'bad_request', message: '会话列表分页已失效，请重新刷新。' } };
    }
    if (peer.snapshot) return { ok: false, error: { code: 'busy', message: '电脑正在同步会话列表，请稍后重试。' } };
    const result = await this.operations.dispatch({ id: peer.id + ':' + request.id, type: 'snapshot' }, peer.controller.signal);
    if (!result.ok) return result;
    if (result.data.type !== 'snapshot' || peer.controller.signal.aborted) return { ok: false, error: { code: 'failed', message: '电脑未能读取会话列表。' } };
    if (peer.snapshot) return { ok: false, error: { code: 'busy', message: '电脑正在同步会话列表，请稍后重试。' } };
    const encoded = JSON.stringify(result.data);
    const bytes = Buffer.byteLength(encoded);
    const tooLarge = { ok: false, error: { code: 'failed', message: '会话列表超过手机同步上限。' } } as const;
    if (bytes > MOBILE_SNAPSHOT_MAX_BYTES) return tooLarge;
    const revision = createHash('sha256').update(encoded).digest('hex');
    if (request.revision === revision) return { ok: true, data: { type: 'snapshotPage', revision, unchanged: true } };

    const blank = (): SnapshotRows => ({ agents: [], conversations: [] });
    let rows = blank();
    let size = 512;
    const pages = [rows];
    for (const kind of ['agents', 'conversations'] as const) {
      for (const row of result.data[kind]) {
        const cost = Buffer.byteLength(JSON.stringify(row)) + 1;
        if (cost + 512 > MOBILE_SNAPSHOT_PAGE_BYTES) return tooLarge;
        if (size + cost > MOBILE_SNAPSHOT_PAGE_BYTES) {
          rows = blank();
          pages.push(rows);
          size = 512;
        }
        rows[kind].push(row);
        size += cost;
      }
    }
    if (pages.length > MOBILE_SNAPSHOT_MAX_PAGES) return tooLarge;
    const data = { type: 'snapshotPage', revision, ...pages[0]! } as const;
    if (pages.length === 1) return { ok: true, data };
    if (this.snapshotBytes + bytes > SNAPSHOT_RETAINED_BYTES) {
      return { ok: false, error: { code: 'busy', message: '多台手机正在同步会话列表，请稍后重试。' } };
    }
    const snapshot: PagedSnapshot = {
      pages, revision, bytes, index: 0, cursor: '',
      timer: setTimeout(() => this.clearSnapshot(peer), SNAPSHOT_LIFETIME_MS)
    };
    peer.snapshot = snapshot;
    this.snapshotBytes += bytes;
    return { ok: true, data: this.takeSnapshotPage(snapshot, peer) };
  }

  private takeSnapshotPage(snapshot: PagedSnapshot, peer: Peer): MobileSnapshotPage {
    const rows = snapshot.pages[snapshot.index++]!;
    const data = { type: 'snapshotPage', revision: snapshot.revision, ...rows } as const;
    if (snapshot.index >= snapshot.pages.length) {
      this.clearSnapshot(peer);
      return data;
    }
    snapshot.timer.refresh();
    snapshot.cursor = randomBytes(16).toString('hex');
    return { ...data, cursor: snapshot.cursor };
  }

  private clearSnapshot(peer: Peer): void {
    if (!peer.snapshot) return;
    clearTimeout(peer.snapshot.timer);
    this.snapshotBytes -= peer.snapshot.bytes;
    peer.snapshot = undefined;
  }

  private send(peer: Peer, value: unknown): void {
    const channel = peer.channel;
    if (!channel || channel.readyState !== 'open') return;
    try {
      for (const frame of packMobileFrames(value)) {
        if (channel.bufferedAmount > MAX_BUFFERED_BYTES) { this.drop(peer); return; }
        channel.send(frame);
      }
    } catch { this.drop(peer); }
  }

  private sendSignalRoutes(peer: Peer): void {
    const routes = this.signalRoutes;
    const channel = peer.channel;
    if (!routes || peer.signalRoutes === routes || this.active.get(peer.id) !== peer || channel?.readyState !== 'open' ||
        channel.bufferedAmount > SIGNAL_ROUTE_BUFFER_THRESHOLD) return;
    peer.signalRoutes = routes;
    this.send(peer, { type: 'signalRoutes', routes });
  }

  private drop(peer: Peer): void {
    if (!this.peers.delete(peer)) return;
    if (peer.pendingInvite && (!peer.pendingInvite.dial || peer.pendingInvite.confirming)) this.finishInvite(peer.pendingInvite);
    if (this.active.get(peer.id) === peer) this.active.delete(peer.id);
    clearTimeout(peer.timer);
    peer.controller.abort();
    this.clearSnapshot(peer);
    this.uploads.drop(peer);
    const closing = peer.pc.close().catch(() => {});
    this.closing.add(closing);
    void closing.then(() => this.closing.delete(closing));
  }
}
