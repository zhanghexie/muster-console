import { DurableObject } from 'cloudflare:workers';
import { MOBILE_CONNECT_PATH, type MobileConnectOffer } from '../../../packages/mobile-protocol/index';
import { ownObject } from '../../../packages/mobile-protocol/wire';
import {
  HOST_HEADER, HOST_PATH, configured, equalSecret, randomHex, readFrame, readOffer, signalError,
  signalReply, validHostId, validResumeKey
} from './wire';

const MAX_PENDING_OFFERS = 8;
const MAX_OPEN_SOCKETS = 4;
const REGISTER_MS = 6_000;
const ANSWER_MS = 18_000;
const HOSTED_CLAIM_HEADER = 'X-Muster-Hosted-Claim';
const HOSTED_AUTHORIZATION = /^MusterHost ([a-f0-9]{64})$/;

interface Env {
  HOSTS: DurableObjectNamespace<HostSignaling>;
  MUSTER_MOBILE_RENDEZVOUS_KEY?: string;
  MUSTER_MOBILE_HOSTED?: string;
  HOST_REGISTRATIONS: RateLimit;
}

type SocketRegistration = { id: string; deadline: number; hosted?: boolean } | { id: string; resumeKey: string };
interface PendingOffer {
  socketId: string;
  finish(response: Response): void;
}

function socketRegistration(socket: WebSocket): SocketRegistration | undefined {
  const value = ownObject(socket.deserializeAttachment());
  if (!value || !validHostId(value.id)) return undefined;
  if (validResumeKey(value.resumeKey)) return { id: value.id, resumeKey: value.resumeKey };
  if (typeof value.deadline === 'number') return { id: value.id, deadline: value.deadline, hosted: value.hosted === true };
  return undefined;
}

function isUpgrade(request: Request): boolean {
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
}

function unavailable(): Response {
  return signalError(503, 'unavailable');
}

async function hostedClaim(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class HostSignaling extends DurableObject<Env> {
  private readonly pending = new Map<string, PendingOffer>();
  protected readonly answerTimeoutMs: number = ANSWER_MS;

  private connectedHost(): { socket: WebSocket; id: string; resumeKey: string } | undefined {
    // The runtime retains accepted sockets and their attachments when it evicts
    // the object. There is no in-memory registration to rebuild on wake.
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const registration = socketRegistration(socket);
      if (registration && 'resumeKey' in registration) return { socket, ...registration };
    }
    return undefined;
  }

  async fetch(request: Request): Promise<Response> {
    const hostId = this.ctx.id.name;
    if (!validHostId(hostId)) return unavailable();
    const path = new URL(request.url).pathname;
    if (path === HOST_PATH && request.headers.get(HOST_HEADER) === hostId && isUpgrade(request)) {
      const claim = request.headers.get(HOSTED_CLAIM_HEADER);
      if (claim && !await this.authorizeHosted(claim)) return signalError(401, 'pairing');
      for (const socket of this.ctx.getWebSockets()) {
        const registration = socketRegistration(socket);
        if (registration && 'deadline' in registration && registration.deadline <= Date.now()) {
          this.closeSocket(socket, 'registration timeout', 1008);
        }
      }
      const open = this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN).length;
      if (open >= MAX_OPEN_SOCKETS) return signalError(429, 'busy');
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id: randomHex(16), deadline: Date.now() + REGISTER_MS, hosted: !!claim });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path !== MOBILE_CONNECT_PATH || request.method !== 'POST') return signalError(404, 'path');
    const offer = await readOffer(request);
    if (offer instanceof Response) return offer;
    if (offer.hostId !== hostId) return signalError(400, 'offer');
    return this.forward(offer, request.signal);
  }

  private authorizeHosted(claim: string): Promise<boolean> {
    return this.ctx.storage.transaction(async storage => {
      const owner = await storage.get<string>('hosted-owner');
      if (owner) return equalSecret(owner, claim);
      // A currently registered deployment-key client still owns its live route.
      if (this.connectedHost()) return false;
      await storage.put('hosted-owner', claim);
      return true;
    });
  }

  private forward(offer: MobileConnectOffer, signal: AbortSignal): Promise<Response> {
    const peer = this.connectedHost();
    if (!peer || signal.aborted) return Promise.resolve(unavailable());
    if (this.pending.size >= MAX_PENDING_OFFERS) return Promise.resolve(signalError(429, 'busy'));
    const id = randomHex(16);
    return new Promise<Response>(resolve => {
      const aborted = () => finish(unavailable());
      const timer = setTimeout(() => finish(signalError(504, 'connection')), this.answerTimeoutMs);
      const finish = (response: Response) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        resolve(response);
      };
      this.pending.set(id, { socketId: peer.id, finish });
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) { aborted(); return; }
      try {
        peer.socket.send(JSON.stringify({ type: 'offer', id, offer }));
      } catch {
        this.closeSocket(peer.socket, 'unavailable');
      }
    });
  }

  webSocketMessage(socket: WebSocket, message: ArrayBuffer | string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    const registration = socketRegistration(socket);
    const frame = readFrame(message);
    const hostId = this.ctx.id.name;
    if (!registration || !frame || !validHostId(hostId)) {
      this.closeSocket(socket, 'invalid frame', 1008);
      return;
    }
    if ('deadline' in registration) {
      this.register(socket, hostId, registration, frame);
      return;
    }
    if (frame.type !== 'answer' || Object.keys(frame).length !== 4 || !validHostId(frame.id)) {
      this.closeSocket(socket, 'invalid frame', 1008);
      return;
    }
    const pending = this.pending.get(frame.id);
    if (!pending || pending.socketId !== registration.id) return;
    const response = signalReply(frame.status, frame.body, hostId);
    pending.finish(response ?? signalError(502, 'connection'));
    if (!response) this.closeSocket(socket, 'invalid answer', 1008);
  }

  private register(socket: WebSocket, hostId: string, registration: Extract<SocketRegistration, { deadline: number }>,
    frame: Record<string, unknown>): void {
    if (registration.deadline <= Date.now() || frame.type !== 'register' || frame.hostId !== hostId ||
        (frame.resumeKey === undefined ? Object.keys(frame).length !== 2
          : Object.keys(frame).length !== 3 || !validResumeKey(frame.resumeKey))) {
      this.closeSocket(socket, 'invalid registration', 1008);
      return;
    }
    const previous = this.connectedHost();
    if (previous && !registration.hosted && (typeof frame.resumeKey !== 'string' || !equalSecret(previous.resumeKey, frame.resumeKey))) {
      this.closeSocket(socket, 'registration already active', 1008);
      return;
    }
    const resumeKey = previous?.resumeKey ?? randomHex(32);
    try {
      socket.serializeAttachment({ id: registration.id, resumeKey });
      socket.send(JSON.stringify({ type: 'registered', resumeKey }));
      if (previous) this.closeSocket(previous.socket, 'registration replaced', 1000);
    } catch {
      this.closeSocket(socket, 'registration unavailable');
    }
  }

  private finishSocketOffers(socket: WebSocket): void {
    const id = socketRegistration(socket)?.id;
    for (const pending of this.pending.values()) {
      if (pending.socketId === id) pending.finish(unavailable());
    }
  }

  private closeSocket(socket: WebSocket, reason: string, code = 1011): void {
    this.finishSocketOffers(socket);
    try { socket.close(code, reason); } catch { /* The socket already closed. */ }
  }

  webSocketClose(socket: WebSocket): void {
    this.finishSocketOffers(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.closeSocket(socket, 'unavailable');
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.search || (url.pathname !== HOST_PATH && url.pathname !== MOBILE_CONNECT_PATH)) return signalError(404, 'path');
    const secret = env.MUSTER_MOBILE_RENDEZVOUS_KEY;
    const hosted = env.MUSTER_MOBILE_HOSTED === '1';
    if (!hosted && !configured(secret)) return unavailable();
    if (url.pathname === HOST_PATH) {
      if (request.method !== 'GET' || !isUpgrade(request)) return signalError(405, 'method');
      const hostId = request.headers.get(HOST_HEADER);
      if (!validHostId(hostId)) return signalError(400, 'offer');
      const headers = new Headers(request.headers);
      const authorization = headers.get('Authorization') ?? '';
      headers.delete('Authorization');
      headers.delete(HOSTED_CLAIM_HEADER);
      if (!configured(secret) || !equalSecret(`Bearer ${secret}`, authorization)) {
        const key = hosted ? HOSTED_AUTHORIZATION.exec(authorization)?.[1] : undefined;
        if (!key) return signalError(401, 'pairing');
        const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        const limit = await env.HOST_REGISTRATIONS.limit({ key: ip });
        if (!limit.success) return signalError(429, 'busy');
        headers.set(HOSTED_CLAIM_HEADER, await hostedClaim(key));
      }
      try { return await env.HOSTS.getByName(hostId).fetch(new Request(request, { headers })); }
      catch { return unavailable(); }
    }
    if (request.method !== 'POST') return signalError(405, 'method');
    const offer = await readOffer(request);
    if (offer instanceof Response) return offer;
    try {
      return await env.HOSTS.getByName(offer.hostId).fetch(request.url, {
        method: 'POST', body: JSON.stringify(offer), signal: request.signal
      });
    } catch { return unavailable(); }
  }
} satisfies ExportedHandler<Env>;
