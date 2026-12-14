import { WebSocket } from 'ws';
import { MOBILE_CONNECT_PATH, MOBILE_DEFAULT_PUBLIC_STUN } from '../../../packages/mobile-protocol';
import { MOBILE_CREDENTIAL_ID, MOBILE_SECRET, MOBILE_STUN_URL, ownObject, parseMobileOffer } from '../../../packages/mobile-protocol/wire';

const HOST_PATH = '/mobile/v1/host';
const HEARTBEAT_MS = 15_000;
const HANDSHAKE_MS = 6_000;
const MAX_PAYLOAD = 160_256;
const MAX_PENDING = 8;
const KEY = /^[a-zA-Z0-9_-]{32,128}$/;

// The repo's minimal ws declaration only declares the one-argument constructor.
const HostSocket = WebSocket as unknown as new (url: string, options: {
  headers: { Authorization: string; 'X-Muster-Host-Id': string };
  handshakeTimeout: number;
  maxPayload: number;
  perMessageDeflate: boolean;
}) => WebSocket;

export interface MobileRendezvousStatus {
  ready: boolean;
  reason?: 'connecting' | 'unavailable';
}

interface MobileRendezvousOptions {
  baseUrl: string;
  key: string;
  official?: boolean;
  hostId: string;
  exchangeSignal: (offer: unknown) => Promise<{ status: number; body: unknown }>;
  onTurnGrant?: (grant?: unknown) => void;
  onStatus?: (status: MobileRendezvousStatus) => void;
}

function loopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname);
}

export function rendezvousOrigin(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid MUSTER_MOBILE_RENDEZVOUS_URL'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHostname(url.hostname)))) {
    throw new Error('MUSTER_MOBILE_RENDEZVOUS_URL must be an HTTPS origin or a loopback HTTP origin');
  }
  return url;
}

export function validRendezvousKey(value: string): boolean {
  return KEY.test(value);
}

/** Explicit STUN settings also apply to a LAN-only deployment. */
export function mobileStunConfig(raw?: string, baseUrl?: string, key?: string, official = false): { valid: boolean; urls: string[] } {
  const urls = [...new Set((raw ?? '').split(/[,\s]+/).filter(Boolean))];
  if (urls.length > 4 || urls.some(url => url.length > 160 || !MOBILE_STUN_URL.test(url))) {
    return { valid: false, urls: [] };
  }
  if (!urls.length && baseUrl && (official || (key && validRendezvousKey(key)))) {
    try {
      const origin = rendezvousOrigin(baseUrl);
      if (!loopbackHostname(origin.hostname)) urls.push(MOBILE_DEFAULT_PUBLIC_STUN);
    } catch { /* The caller reports the invalid signaling configuration. */ }
  }
  return { valid: true, urls };
}

/** One outbound control socket. Mobile RPC payloads stay on the paired WebRTC peer. */
export function startMobileRendezvousClient(options: MobileRendezvousOptions): {
  connectEndpoint: string;
  waitUntilReady(): Promise<boolean>;
  stop(): void;
} {
  const origin = rendezvousOrigin(options.baseUrl);
  if (!validRendezvousKey(options.key)) throw new Error('MUSTER_MOBILE_RENDEZVOUS_KEY must be a 32–128 character Base64URL or hex key');
  if (!MOBILE_CREDENTIAL_ID.test(options.hostId)) throw new Error('Invalid mobile rendezvous host ID');
  const connectEndpoint = new URL(MOBILE_CONNECT_PATH, origin).href;
  const hostEndpoint = new URL(HOST_PATH, origin);
  hostEndpoint.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';

  let socket: WebSocket | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let clearSocketTimers: (() => void) | undefined;
  let resumeKey: string | undefined;
  let retryMs = 1_000;
  let stopped = false;
  let ready = false;
  const waiting = new Set<(ready: boolean) => void>();

  function publish(status: MobileRendezvousStatus): void {
    ready = status.ready;
    if (status.reason !== 'connecting') for (const complete of waiting) complete(ready);
    options.onStatus?.(status);
  }

  function retry(): void {
    if (stopped) return;
    publish({ ready: false, reason: 'unavailable' });
    retryTimer = setTimeout(connect, Math.round(retryMs * (0.8 + Math.random() * 0.2)));
    retryTimer.unref();
    retryMs = Math.min(retryMs * 2, 12_000);
  }

  function disconnect(ws: WebSocket): void {
    if (socket !== ws) return;
    socket = undefined;
    clearSocketTimers?.();
    clearSocketTimers = undefined;
    ws.terminate();
    retry();
  }

  function connect(): void {
    if (stopped) return;
    publish({ ready: false, reason: 'connecting' });
    let ws: WebSocket;
    try {
      ws = new HostSocket(hostEndpoint.href, {
        headers: {
          Authorization: `${options.official ? 'MusterHost' : 'Bearer'} ${options.key}`,
          'X-Muster-Host-Id': options.hostId
        },
        handshakeTimeout: HANDSHAKE_MS,
        maxPayload: MAX_PAYLOAD,
        perMessageDeflate: false
      });
    } catch {
      retry();
      return;
    }
    socket = ws;
    const inFlight = new Set<string>();
    let registered = false;
    let alive = true;
    const handshake = setTimeout(() => disconnect(ws), HANDSHAKE_MS);
    const heartbeat = setInterval(() => {
      if (!registered) return;
      if (!alive) { disconnect(ws); return; }
      alive = false;
      // Protocol ping/pong keeps the socket live without waking a hibernating Durable Object.
      try { ws.ping(); } catch { disconnect(ws); }
    }, HEARTBEAT_MS);
    handshake.unref();
    heartbeat.unref();
    clearSocketTimers = () => { clearTimeout(handshake); clearInterval(heartbeat); };

    const send = (frame: unknown): void => {
      if (socket !== ws) return;
      try { ws.send(JSON.stringify(frame)); } catch { disconnect(ws); }
    };
    const respond = async (id: string, offer: unknown): Promise<void> => {
      inFlight.add(id);
      try {
        const answer = await options.exchangeSignal(offer);
        send({ type: 'answer', id, status: answer.status, body: answer.body });
      } catch {
        send({ type: 'answer', id, status: 503, body: { error: 'connection' } });
      } finally {
        inFlight.delete(id);
      }
    };

    ws.on('open', () => send({ type: 'register', hostId: options.hostId, resumeKey }));
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => disconnect(ws));
    ws.on('close', () => disconnect(ws));
    ws.on('message', (data, binary) => {
      if (socket !== ws) return;
      let frame: Record<string, unknown> | undefined;
      if (!binary) {
        try { frame = ownObject(JSON.parse(data.toString('utf8'))); } catch { /* Invalid frame. */ }
      }
      if (!frame) return disconnect(ws);
      if (!registered) {
        if (frame.type !== 'registered' || typeof frame.resumeKey !== 'string' || !MOBILE_SECRET.test(frame.resumeKey)) {
          return disconnect(ws);
        }
        resumeKey = frame.resumeKey;
        registered = true;
        options.onTurnGrant?.(frame.turn);
        clearTimeout(handshake);
        retryMs = 1_000;
        publish({ ready: true });
        return;
      }
      if (frame.type === 'turn') {
        options.onTurnGrant?.(frame.turn);
        return;
      }
      if (frame.type !== 'offer' || typeof frame.id !== 'string' || !MOBILE_CREDENTIAL_ID.test(frame.id)) {
        return disconnect(ws);
      }
      const { id } = frame;
      if (inFlight.has(id)) return;
      const offer = parseMobileOffer(frame.offer);
      if (!offer || offer.hostId !== options.hostId) {
        send({ type: 'answer', id, status: 400, body: { error: 'offer' } });
      } else if (inFlight.size >= MAX_PENDING) {
        send({ type: 'answer', id, status: 429, body: { error: 'busy' } });
      } else {
        void respond(id, offer);
      }
    });
  }

  connect();
  return {
    connectEndpoint,
    waitUntilReady() {
      if (ready || stopped) return Promise.resolve(!stopped);
      return new Promise(resolve => {
        const complete = (result: boolean) => {
          clearTimeout(deadline);
          waiting.delete(complete);
          resolve(result);
        };
        const deadline = setTimeout(() => complete(false), HANDSHAKE_MS);
        deadline.unref();
        waiting.add(complete);
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const complete of waiting) complete(false);
      clearTimeout(retryTimer);
      if (socket) disconnect(socket);
    }
  };
}
