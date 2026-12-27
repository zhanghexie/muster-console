import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const CONNECT_PATH = '/mobile/v1/connect';
const HOST_PATH = '/mobile/v1/host';
const MAX_SIGNAL_BYTES = 160_000;
const MAX_FRAME_BYTES = MAX_SIGNAL_BYTES + 256;
const MAX_HOSTS = 32;
const MAX_PENDING_PER_HOST = 8;
const MAX_PENDING = 128;
const HANDSHAKE_MS = 5_000;
const HEARTBEAT_MS = 15_000;
const ID = /^[a-f0-9]{32}$/;
const PROOF = /^[a-f0-9]{64}$/;
const KEY = /^[a-zA-Z0-9_-]{32,128}$/;
const ERRORS = new Set(['method', 'unavailable', 'offer', 'pairing', 'nonce', 'busy', 'connection']);

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function cappedText(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.trim().length > 0;
}

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

function dataSdp(value) {
  if (!cappedText(value, 65_536) || value.includes('\0')) return false;
  const dial = value.match(/^a=x-muster-dial:.*$/gim);
  if (dial && (dial.length !== 1 || !/^a=x-muster-dial:[a-f0-9]{32}:(?:[1-9]|1[0-6]):(?:direct|relay)$/.test(dial[0]))) return false;
  if (/[ \t]typ[ \t]+relay\b/i.test(value) && !dial?.[0].endsWith(':relay')) return false;
  const media = value.match(/^m=.*$/gim) ?? [];
  return /^v=0\r?\n/.test(value) && media.length === 1 &&
    /^m=application[ \t]+\d{1,5}[ \t]+(?:UDP\/)?DTLS\/SCTP[ \t]+(?:webrtc-datachannel|\d{1,5})[ \t]*$/i.test(media[0]);
}

function parseOffer(value) {
  const body = object(value);
  if (!body || Object.keys(body).length !== 7 || body.v !== 1 || !matches(ID, body.hostId) ||
      !matches(ID, body.credentialId) || !cappedText(body.deviceName, 80) || !matches(PROOF, body.nonce) ||
      !dataSdp(body.sdp) || !matches(PROOF, body.proof)) return undefined;
  return body;
}

function parseAnswer(status, value, hostId) {
  const body = object(value);
  if (!body) return undefined;
  if (status === 200) {
    const host = object(body.host);
    if (Object.keys(body).length === 4 && body.v === 1 && host && Object.keys(host).length === 3 &&
        host.id === hostId && cappedText(host.name, 96) && ['darwin', 'win32', 'linux'].includes(host.platform) &&
        dataSdp(body.sdp) && matches(PROOF, body.proof)) return body;
  } else if ([400, 401, 405, 409, 429, 503].includes(status) && Object.keys(body).length === 1 && ERRORS.has(body.error)) {
    return body;
  }
  return undefined;
}

function reply(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function rejectUpgrade(socket, status) {
  // The HTTP server has handed off this socket, and ws never takes it over.
  // A reverse proxy may reset it while the rejection is being flushed.
  socket.once('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function equalToken(expected, received) {
  if (typeof received !== 'string') return false;
  const candidate = Buffer.from(received);
  return candidate.length === expected.length && timingSafeEqual(expected, candidate);
}

async function readJson(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_SIGNAL_BYTES) return undefined;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Hosted registrations use per-origin desktop credentials, not a shared
// secret embedded in an app build. Persist only hashes, with a hard disk cap.
function hostedRegistry(directory) {
  if (!directory) return;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const owners = new Map();
  for (const id of readdirSync(directory)) {
    if (!ID.test(id)) continue;
    const owner = readFileSync(join(directory, id), 'utf8');
    if (!PROOF.test(owner)) throw new Error('Invalid hosted registration');
    owners.set(id, Buffer.from(owner));
  }
  let reset = 0;
  let budget = 0;
  return (hostId, token) => {
    const digest = createHash('sha256').update(token).digest('hex');
    const previous = owners.get(hostId);
    if (previous) return equalToken(previous, digest);
    if (Date.now() >= reset) { budget = 32; reset = Date.now() + 60_000; }
    if (owners.size >= 4096 || budget <= 0) return false;
    budget--;
    try {
      writeFileSync(join(directory, hostId), digest, { mode: 0o600, flag: 'wx' });
      owners.set(hostId, Buffer.from(digest));
      return true;
    } catch { return false; }
  };
}

// A public sign-up alone does not authorize spending the operator's relay
// bandwidth. Only enrolled desktop IDs can receive a temporary coturn grant.
function turnIssuer(secret, addresses, allowed) {
  if (!secret && !addresses && !allowed) return;
  const urls = [...new Set((addresses ?? '').split(/[,\s]+/).filter(Boolean))];
  const hosts = new Set((allowed ?? '').split(/[,\s]+/).filter(Boolean));
  if (!matches(KEY, secret) || !urls.length || urls.length > 4 || !hosts.size ||
      [...hosts].some(id => !ID.test(id)) || urls.some(url => {
        const tuple = /^(turns?):([a-z0-9.-]+|\[[a-f0-9:]+\]):([1-9]\d{0,4})(?:\?transport=(tcp|udp))?$/.exec(url);
        return url.length > 200 || !tuple || Number(tuple[3]) > 65535 || (tuple[1] === 'turns' && tuple[4] === 'udp');
      })) throw new Error('Invalid TURN issuer configuration');
  return hostId => {
    if (!hosts.has(hostId)) return;
    const until = Math.floor(Date.now() / 1000) + 3600;
    const username = until + ':' + hostId;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    return { urls, username, credential, expiresAt: until * 1000 };
  };
}

export function createMobileRendezvousServer({ key, hostedDirectory, turnSecret, turnUrls, turnHostIds, answerTimeoutMs = 18_000 }) {
  if (hostedDirectory && key) throw new Error('Hosted and shared-key modes are mutually exclusive');
  if (!hostedDirectory && !matches(KEY, key)) throw new Error('MUSTER_MOBILE_RENDEZVOUS_KEY must be a 32–128 character Base64URL or hex key');
  const authorization = key && Buffer.from('Bearer ' + key);
  const claim = hostedRegistry(hostedDirectory);
  const issueTurn = turnIssuer(turnSecret, turnUrls, turnHostIds);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const hosts = new Map();
  const peers = new Set();
  let totalPending = 0;
  let closing;

  function finish(peer, id, status, body) {
    const pending = peer.pending.get(id);
    if (!pending) return;
    peer.pending.delete(id);
    totalPending--;
    clearTimeout(pending.timer);
    pending.res.removeListener('close', pending.onClose);
    if (status !== undefined) reply(pending.res, status, body);
  }

  function drop(peer) {
    if (!peers.delete(peer)) return;
    if (hosts.get(peer.hostId) === peer) hosts.delete(peer.hostId);
    clearTimeout(peer.registrationTimer);
    clearInterval(peer.turnRefresh);
    for (const id of peer.pending.keys()) finish(peer, id, 503, { error: 'unavailable' });
    peer.ws.terminate();
  }

  async function handle(req, res) {
    if (req.url !== CONNECT_PATH) return reply(res, 404, { error: 'path' });
    if (req.method !== 'POST') return reply(res, 405, { error: 'method' });
    if (closing) return reply(res, 503, { error: 'unavailable' });
    if (Number(req.headers['content-length']) > MAX_SIGNAL_BYTES) return reply(res, 413, { error: 'offer' });

    let offer;
    try {
      offer = parseOffer(await readJson(req));
    } catch {
      return reply(res, 400, { error: 'offer' });
    }
    if (res.destroyed) return;
    if (!offer) {
      req.resume();
      return reply(res, 400, { error: 'offer' });
    }
    const peer = hosts.get(offer.hostId);
    if (!peer || peer.ws.readyState !== WebSocket.OPEN) return reply(res, 503, { error: 'unavailable' });
    if (totalPending >= MAX_PENDING || peer.pending.size >= MAX_PENDING_PER_HOST) {
      return reply(res, 429, { error: 'busy' });
    }
    const id = randomBytes(16).toString('hex');
    const onClose = () => finish(peer, id);
    const timer = setTimeout(() => finish(peer, id, 504, { error: 'connection' }), answerTimeoutMs);
    peer.pending.set(id, { res, timer, onClose });
    totalPending++;
    res.once('close', onClose);
    try {
      peer.ws.send(JSON.stringify({ type: 'offer', id, offer }));
    } catch {
      drop(peer);
    }
  }

  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000 }, (req, res) => {
    void handle(req, res).catch(() => reply(res, 503, { error: 'unavailable' }));
  });
  server.maxConnections = 192;

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== HOST_PATH) return rejectUpgrade(socket, '404 Not Found');
    const claimedId = req.headers['x-muster-host-id'];
    const token = /^MusterHost ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    if (claim ? (!token || !matches(ID, claimedId)) : !equalToken(authorization, req.headers.authorization)) {
      return rejectUpgrade(socket, '401 Unauthorized');
    }
    if (closing || peers.size >= MAX_HOSTS * 2) return rejectUpgrade(socket, '503 Service Unavailable');
    wss.handleUpgrade(req, socket, head, ws => {
      const peer = {
        ws, hostId: undefined, resumeKey: undefined, alive: true, pending: new Map(),
        registrationTimer: setTimeout(() => drop(peer), HANDSHAKE_MS)
      };
      peers.add(peer);
      ws.on('pong', () => { peer.alive = true; });
      ws.on('close', () => drop(peer));
      ws.on('error', () => drop(peer));
      ws.on('message', (data, binary) => {
        let frame;
        if (!binary) {
          try { frame = object(JSON.parse(data.toString('utf8'))); } catch { /* Invalid frame. */ }
        }
        if (!frame) return drop(peer);
        if (!peer.hostId) {
          if (frame.type !== 'register' || !matches(ID, frame.hostId) ||
              (frame.resumeKey !== undefined && !matches(PROOF, frame.resumeKey))) return drop(peer);
          const previous = hosts.get(frame.hostId);
          if (claim && (frame.hostId !== claimedId || !claim(frame.hostId, token))) return drop(peer);
          if (previous && !claim && !equalToken(Buffer.from(previous.resumeKey), frame.resumeKey)) return drop(peer);
          if (!previous && hosts.size >= MAX_HOSTS) return drop(peer);
          if (previous) drop(previous);
          peer.hostId = frame.hostId;
          peer.resumeKey = previous?.resumeKey ?? randomBytes(32).toString('hex');
          clearTimeout(peer.registrationTimer);
          hosts.set(frame.hostId, peer);
          try {
            const turn = issueTurn?.(frame.hostId);
            ws.send(JSON.stringify({ type: 'registered', resumeKey: peer.resumeKey, turn }));
            if (turn) {
              peer.turnRefresh = setInterval(() => {
                try { ws.send(JSON.stringify({ type: 'turn', turn: issueTurn(peer.hostId) })); }
                catch { drop(peer); }
              }, 20 * 60_000);
              peer.turnRefresh.unref();
            }
          } catch {
            drop(peer);
          }
          return;
        }
        if (frame.type !== 'answer' || !matches(ID, frame.id)) return drop(peer);
        if (!peer.pending.has(frame.id)) return;
        const answer = parseAnswer(frame.status, frame.body, peer.hostId);
        if (!answer) {
          finish(peer, frame.id, 502, { error: 'connection' });
          return drop(peer);
        }
        finish(peer, frame.id, frame.status, answer);
      });
    });
  });

  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) { drop(peer); continue; }
      peer.alive = false;
      try { peer.ws.ping(); } catch { drop(peer); }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    server,
    close() {
      if (closing) return closing;
      clearInterval(heartbeat);
      for (const peer of peers) drop(peer);
      wss.close();
      closing = new Promise((done, reject) => {
        server.close(error => {
          if (!error || error.code === 'ERR_SERVER_NOT_RUNNING') done();
          else reject(error);
        });
        server.closeAllConnections();
      });
      return closing;
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const host = process.env.MUSTER_MOBILE_RENDEZVOUS_HOST || '127.0.0.1';
    const port = Number(process.env.MUSTER_MOBILE_RENDEZVOUS_PORT ?? '7951');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Invalid MUSTER_MOBILE_RENDEZVOUS_PORT');
    const { server, close } = createMobileRendezvousServer({
      key: process.env.MUSTER_MOBILE_RENDEZVOUS_KEY,
      hostedDirectory: process.env.MUSTER_MOBILE_HOSTED_DIR,
      turnSecret: process.env.MUSTER_MOBILE_TURN_SECRET,
      turnUrls: process.env.MUSTER_MOBILE_TURN_URLS,
      turnHostIds: process.env.MUSTER_MOBILE_TURN_HOST_IDS
    });
    server.on('error', error => {
      console.error('[mobile-rendezvous] Could not start:', error.code ?? 'server error');
      process.exitCode = 1;
      void close().catch(() => { process.exitCode = 1; });
    });
    server.listen(port, host, () => console.log(`[mobile-rendezvous] Listening on ${host}:${port}`));
    const shutdown = () => void close().catch(() => { process.exitCode = 1; });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    console.error('[mobile-rendezvous]', error.message);
    process.exitCode = 1;
  }
}
