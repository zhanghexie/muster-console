import {
  MOBILE_ATTACHMENT_CHUNK_BYTES,
  MOBILE_ATTACHMENT_MAX_FILE_BYTES,
  MOBILE_ATTACHMENT_MAX_FILES,
  MOBILE_IMAGE_CHUNK_BYTES,
  MOBILE_IMAGE_MAX_BYTES,
  MOBILE_CONNECT_PATH, MOBILE_GLOBAL_ORIGIN, MOBILE_CN_ORIGIN,
  MOBILE_PAIR_SCHEME,
  MOBILE_PAIRING_CODE_MAX_BYTES,
  MOBILE_PROTOCOL_VERSION,
  type MobileConnectOffer,
  type MobileHost,
  type MobileRequest,
  type MobileTarget,
  type MobileUploadAction
} from './index';

export const MOBILE_MAX_JSON = 2 * 1024 * 1024;
const PART_SIZE = 6_000;
const MAX_PARTS = Math.ceil(MOBILE_MAX_JSON / PART_SIZE);
const MAX_FRAME = PART_SIZE * 6 + 240;
export const MOBILE_CREDENTIAL_ID = /^[a-f0-9]{32}$/;
export const MOBILE_SECRET = /^[a-f0-9]{64}$/;
export const MOBILE_SNAPSHOT_REVISION = /^[a-f0-9]{64}$/;
export const MOBILE_THREAD_REVISION = /^[a-f0-9]{64}$/;
export const MOBILE_STUN_URL = /^stun:(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[1-9]\d{0,4})?$/i;
const MAX_SIGNAL_ENDPOINT_LENGTH = 2048 + MOBILE_CONNECT_PATH.length;
const MAX_ENCODED_CHUNK = 4 * Math.ceil(MOBILE_ATTACHMENT_CHUNK_BYTES / 3);

export interface MobileInvite {
  host: MobileHost;
  credentialId: string;
  secret: string;
  endpoints: string[];
  stunUrls?: string[];
}

export interface MobileSignalRoutes {
  endpoints: string[];
  stunUrls: string[];
}

export interface MobilePairingCode {
  endpoint: string;
  /** Only automatic invitations may include additional, explicitly bound routes. */
  alternates?: string[];
  /** Base64url of the 16-byte host ID followed by the 16-byte pending invite ID. */
  pairingId: string;
  /** Base64url of the 32-byte one-time key for the signed offer. */
  exchangeToken: string;
}

const PAIRING_CODE_PREFIX = MOBILE_PAIR_SCHEME + '//pair/v2?';
const PAIRING_CODE_FIELDS = /^address=((?:http:\/\/)?[a-zA-Z0-9.:[\]-]+)&pairingId=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])&exchangeToken=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/;

const MULTI_PREFIX = MOBILE_PAIR_SCHEME + '//pair/v3?';
const REGIONS: Record<string, string> = { cn: MOBILE_CN_ORIGIN, cf: MOBILE_GLOBAL_ORIGIN };

function shortRoute(endpoint: string): string | undefined {
  const normalized = parseSignalEndpoint(endpoint);
  if (!normalized) return;
  const url = new URL(normalized);
  if (url.protocol === 'http:') return url.origin;
  if (Object.prototype.hasOwnProperty.call(REGIONS, url.host)) return;
  return Object.keys(REGIONS).find(id => REGIONS[id] === url.origin) ?? url.host;
}

export function formatMobilePairingCode(code: MobilePairingCode): string | null {
  const endpoint = parseSignalEndpoint(code.endpoint);
  if (!endpoint) return null;
  if (code.alternates?.length) {
    const addresses = [endpoint, ...code.alternates].map(shortRoute);
    if (addresses.length > 3 || new Set(addresses).size !== addresses.length ||
        addresses.some(addr => !addr || !/^(?:http:\/\/)?[a-zA-Z0-9.:[\]-]+$/.test(addr))) return null;
    const proof = '&pairingId=' + code.pairingId + '&exchangeToken=' + code.exchangeToken;
    if (!PAIRING_CODE_FIELDS.test('address=cf' + proof)) return null;
    const link = MULTI_PREFIX + 'routes=' + addresses.join(',') + proof;
    return link.length <= MOBILE_PAIRING_CODE_MAX_BYTES ? link : null;
  }
  const url = new URL(endpoint);
  const address = url.protocol === 'http:' ? `http://${url.host}` : url.host;
  const fields = `address=${address}&pairingId=${code.pairingId}&exchangeToken=${code.exchangeToken}`;
  const link = PAIRING_CODE_PREFIX + fields;
  return link.length <= MOBILE_PAIRING_CODE_MAX_BYTES && PAIRING_CODE_FIELDS.test(fields) ? link : null;
}

export function parseMobilePairingCode(raw: string): MobilePairingCode | null {
  const link = raw.trim();
  if (link.length > MOBILE_PAIRING_CODE_MAX_BYTES) return null;
  if (link.startsWith(MULTI_PREFIX)) {
    const fields = /^routes=([^&]+)&pairingId=([\w-]{43})&exchangeToken=([\w-]{43})$/.exec(link.slice(MULTI_PREFIX.length));
    if (!fields) return null;
    const routes = fields[1]!.split(',').map(addr => {
      const origin = Object.prototype.hasOwnProperty.call(REGIONS, addr) ? REGIONS[addr]
        : addr.startsWith('http://') ? addr : 'https://' + addr;
      return origin + MOBILE_CONNECT_PATH;
    });
    const code = { endpoint: routes[0]!, alternates: routes.slice(1), pairingId: fields[2]!, exchangeToken: fields[3]! };
    return formatMobilePairingCode(code) === link ? code : null;
  }
  if (!link.startsWith(PAIRING_CODE_PREFIX)) return null;
  const fields = PAIRING_CODE_FIELDS.exec(link.slice(PAIRING_CODE_PREFIX.length));
  if (!fields) return null;
  const [, address, pairingId, exchangeToken] = fields;
  const origin = address.startsWith('http://') ? address : `https://${address}`;
  const code = { endpoint: origin + MOBILE_CONNECT_PATH, pairingId, exchangeToken };
  return formatMobilePairingCode(code) === link ? code : null;
}

export function mobilePlatform(value: unknown): value is MobileHost['platform'] {
  return value === 'darwin' || value === 'win32' || value === 'linux';
}

export function localSignalHostname(host: string): boolean {
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.local')) return true;
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  const parts = host.split('.').map(Number);
  if (parts.some(value => value > 255)) return false;
  const [a, b] = parts;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export function parseSignalEndpoint(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || url.pathname !== MOBILE_CONNECT_PATH) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && localSignalHostname(url.hostname))) return url.href;
  } catch { /* Invalid input. */ }
  return null;
}

export function parseMobileSignalRoutes(value: unknown): MobileSignalRoutes | null {
  const data = ownObject(value);
  if (!data || Object.keys(data).length !== 2 || !Array.isArray(data.endpoints) ||
      !data.endpoints.length || data.endpoints.length > 8 || !Array.isArray(data.stunUrls) || data.stunUrls.length > 4) return null;

  const endpoints = new Set<string>();
  for (const address of data.endpoints) {
    if (typeof address !== 'string' || address.length > MAX_SIGNAL_ENDPOINT_LENGTH) return null;
    const endpoint = parseSignalEndpoint(address);
    if (!endpoint || endpoint.length > MAX_SIGNAL_ENDPOINT_LENGTH) return null;
    endpoints.add(endpoint);
  }
  const stunUrls = new Set<string>();
  for (const address of data.stunUrls) {
    if (typeof address !== 'string' || address.length > 160 || !MOBILE_STUN_URL.test(address)) return null;
    stunUrls.add(address);
  }
  return { endpoints: [...endpoints], stunUrls: [...stunUrls] };
}

export function formatMobileInvite(invite: MobileInvite): string {
  const query = new URLSearchParams({
    v: String(MOBILE_PROTOCOL_VERSION),
    host: invite.host.id,
    name: invite.host.name,
    platform: invite.host.platform,
    id: invite.credentialId,
    secret: invite.secret
  });
  for (const endpoint of invite.endpoints) query.append('endpoint', endpoint);
  for (const stun of invite.stunUrls ?? []) query.append('stun', stun);
  return MOBILE_PAIR_SCHEME + '//pair?' + query.toString();
}

export function parseMobileInvite(raw: string): MobileInvite | null {
  if (raw.length > 4096) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== MOBILE_PAIR_SCHEME || url.hostname !== 'pair' || url.username || url.password || url.hash) return null;
    const params = url.searchParams;
    const id = params.get('host') ?? '';
    const credentialId = params.get('id') ?? '';
    const secret = params.get('secret') ?? '';
    const name = params.get('name')?.trim();
    const platform = params.get('platform');
    if (params.get('v') !== String(MOBILE_PROTOCOL_VERSION) || !MOBILE_CREDENTIAL_ID.test(id) ||
        !MOBILE_CREDENTIAL_ID.test(credentialId) || !MOBILE_SECRET.test(secret) ||
        !name || name.length > 96 || !mobilePlatform(platform)) return null;
    const endpoints = [...new Set(params.getAll('endpoint').map(parseSignalEndpoint))];
    if (!endpoints.length || endpoints.length > 8 || endpoints.some(x => x === null)) return null;
    const stunUrls = [...new Set(params.getAll('stun'))];
    if (stunUrls.length > 4 || stunUrls.some(url => url.length > 160 || !MOBILE_STUN_URL.test(url))) return null;
    return { host: { id, name, platform }, credentialId, secret, endpoints: endpoints as string[], stunUrls };
  } catch { return null; }
}

export function ownObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function shortText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
}

// The offer and answer MACs cover these attributes. Strip them before calling
// native WebRTC. An unmarked legacy session still cannot negotiate a relay.
export interface MobileDial {
  id: string;
  sequence: number;
  relay: boolean;
}

export function withDial(sdp: string, dial: MobileDial): string {
  return sdp.replace(/\r?\n?$/, '') + '\r\na=x-muster-dial:' + dial.id + ':' + dial.sequence + ':' +
    (dial.relay ? 'relay' : 'direct') + '\r\n';
}

export function readDial(sdp: string): MobileDial | undefined {
  const attrs = sdp.match(/^a=x-muster-dial:.*$/gim);
  if (attrs?.length !== 1) return;
  const parts = /^a=x-muster-dial:([a-f0-9]{32}):([1-9]|1[0-6]):(relay|direct)$/.exec(attrs[0]!);
  return parts ? { id: parts[1]!, sequence: Number(parts[2]), relay: parts[3] === 'relay' } : undefined;
}

export function nativeSdp(sdp: string): string {
  return sdp.replace(/^a=x-muster-(?:dial|turn):[^\r\n]*\r?\n?/gim, '');
}

export function validMobileTransport(sdp: string): boolean {
  const dial = readDial(sdp);
  if (sdp.includes('\0') || (!dial && /^a=x-muster-dial:/im.test(sdp))) return false;
  return !/[ \t]typ[ \t]+relay\b/i.test(sdp) || !!dial?.relay;
}

export interface MobileTurnGrant {
  urls: string[];
  username: string;
  credential: string;
  expiresAt: number;
}

export function parseTurnGrant(value: unknown, now = Date.now()): MobileTurnGrant | undefined {
  const v = ownObject(value);
  if (!v || !Array.isArray(v.urls) || !v.urls.length || v.urls.length > 4 ||
      typeof v.expiresAt !== 'number' || !Number.isSafeInteger(v.expiresAt) ||
      v.expiresAt < now + 60_000 || v.expiresAt > now + 86_400_000 ||
      typeof v.username !== 'string' || !/^\d{10}:[a-zA-Z0-9_-]{1,64}$/.test(v.username) ||
      Number(v.username.split(':')[0]) * 1000 !== v.expiresAt ||
      typeof v.credential !== 'string' || !/^[a-zA-Z0-9+/]{27}=$/.test(v.credential)) return;
  for (const url of v.urls) {
    if (typeof url !== 'string' || url.length > 200) return;
    const match = /^(turns?):([a-z0-9.-]+|\[[a-f0-9:]+\]):([1-9]\d{0,4})(?:\?transport=(tcp|udp))?$/.exec(url);
    if (!match || Number(match[3]) > 65535 || (match[1] === 'turns' && match[4] === 'udp')) return;
  }
  return { urls: [...new Set<string>(v.urls)], username: v.username, credential: v.credential, expiresAt: v.expiresAt };
}

export function turnKeyInput(offer: MobileConnectOffer): string {
  return JSON.stringify(['muster-mobile-turn-v1', offer.hostId, offer.credentialId, offer.nonce, offer.proof]);
}

export function parseMobileOffer(value: unknown): MobileConnectOffer | null {
  const body = ownObject(value);
  if (!body || body.v !== MOBILE_PROTOCOL_VERSION || !shortText(body.hostId, 32) ||
      !MOBILE_CREDENTIAL_ID.test(body.hostId) || !shortText(body.credentialId, 32) ||
      !MOBILE_CREDENTIAL_ID.test(body.credentialId) || !shortText(body.deviceName, 80) ||
      !shortText(body.nonce, 64) || !MOBILE_SECRET.test(body.nonce) ||
      !shortText(body.sdp, 65_536) || !body.sdp.startsWith('v=0') || !validMobileTransport(body.sdp) ||
      !shortText(body.proof, 64) || !MOBILE_SECRET.test(body.proof)) return null;
  return body as unknown as MobileConnectOffer;
}

function validInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function validAttachmentIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MOBILE_ATTACHMENT_MAX_FILES &&
    value.every(item => typeof item === 'string' && MOBILE_CREDENTIAL_ID.test(item)) &&
    new Set(value).size === value.length;
}

function parseUpload(msg: Record<string, unknown>, target: MobileTarget): MobileUploadAction | null {
  const { fileId, name, mimeType, size, offset, data } = msg;
  if (typeof fileId !== 'string' || !MOBILE_CREDENTIAL_ID.test(fileId) ||
      !shortText(name, 255) || name === '.' || name === '..' || /[/\\\u0000-\u001f\u007f]/.test(name) ||
      !shortText(mimeType, 160) || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mimeType) ||
      !validInteger(size, 1, MOBILE_ATTACHMENT_MAX_FILE_BYTES) ||
      !validInteger(offset, 0, size - 1) || offset % MOBILE_ATTACHMENT_CHUNK_BYTES !== 0 ||
      typeof data !== 'string' || !data.length || data.length > MAX_ENCODED_CHUNK || data.length % 4 !== 0 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return null;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (data.length / 4 * 3 - padding !== Math.min(MOBILE_ATTACHMENT_CHUNK_BYTES, size - offset)) return null;
  return { type: 'upload', target, fileId, name, mimeType, size, offset, data };
}

export function parseMobileRequest(value: unknown): MobileRequest | null {
  const msg = ownObject(value);
  if (!msg || typeof msg.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(msg.id)) return null;
  const { id, type } = msg;
  if (type === 'snapshot') return { id, type };
  if (type === 'snapshotPage') {
    if (msg.cursor !== undefined) {
      return typeof msg.cursor === 'string' && MOBILE_CREDENTIAL_ID.test(msg.cursor) && msg.revision === undefined
        ? { id, type, cursor: msg.cursor } : null;
    }
    return msg.revision === undefined || (typeof msg.revision === 'string' && MOBILE_SNAPSHOT_REVISION.test(msg.revision))
      ? { id, type, revision: msg.revision } : null;
  }
  const remote = ownObject(msg.target);
  if (!remote || (remote.kind !== 'agent' && remote.kind !== 'worker') || !shortText(remote.id, 256)) return null;
  const target: MobileTarget = { kind: remote.kind, id: remote.id };
  if (type === 'workspaceAvatar' && target.kind === 'agent' && typeof msg.imageId === 'string' && MOBILE_CREDENTIAL_ID.test(msg.imageId) &&
      (msg.offset === undefined || (validInteger(msg.offset, 0, MOBILE_IMAGE_MAX_BYTES - 1) && msg.offset % MOBILE_IMAGE_CHUNK_BYTES === 0)) &&
      (msg.revision === undefined || typeof msg.revision === 'string' && MOBILE_CREDENTIAL_ID.test(msg.revision))) {
    return { id, type, target: { kind: 'agent', id: target.id }, imageId: msg.imageId, offset: msg.offset, revision: msg.revision };
  }
  if (type === 'thread') {
    const { before, revision } = msg;
    if (before !== undefined) {
      return validInteger(before, 0, Number.MAX_SAFE_INTEGER) && revision === undefined ? { id, type, target, before } : null;
    }
    return revision === undefined || (typeof revision === 'string' && MOBILE_THREAD_REVISION.test(revision))
      ? { id, type, target, revision } : null;
  }
  if (type === 'image' && shortText(msg.messageId, 256) && typeof msg.imageId === 'string' && MOBILE_CREDENTIAL_ID.test(msg.imageId) &&
      (msg.offset === undefined || (validInteger(msg.offset, 0, MOBILE_IMAGE_MAX_BYTES - 1) && msg.offset % MOBILE_IMAGE_CHUNK_BYTES === 0)) &&
      (msg.revision === undefined || (typeof msg.revision === 'string' && MOBILE_CREDENTIAL_ID.test(msg.revision)))) {
    return { id, type, target, messageId: msg.messageId, imageId: msg.imageId, offset: msg.offset, revision: msg.revision };
  }
  if (type === 'setModel' && shortText(msg.modelId, 512)) return { id, type, target, modelId: msg.modelId };
  if (type === 'discardUploads' && validAttachmentIds(msg.attachmentIds) && msg.attachmentIds.length) {
    return { id, type, target, attachmentIds: msg.attachmentIds };
  }
  if (type === 'upload') {
    const upload = parseUpload(msg, target);
    return upload && { ...upload, id };
  }
  if (type === 'send') {
    const { text, attachmentIds } = msg;
    if (typeof text !== 'string' || text.length > 65_536 ||
        (attachmentIds !== undefined && !validAttachmentIds(attachmentIds))) return null;
    if (!text.trim() && !attachmentIds?.length) return null;
    return attachmentIds?.length ? { id, type, target, text, attachmentIds } : { id, type, target, text };
  }
  if (type === 'approve' && shortText(msg.approvalId, 256) && typeof msg.approved === 'boolean') {
    return { id, type, target, approvalId: msg.approvalId, approved: msg.approved };
  }
  if (type === 'answer' && shortText(msg.questionId, 256)) {
    if (msg.abort !== undefined) {
      return msg.abort === true && msg.answer === undefined && msg.answers === undefined ? { id, type, target, questionId: msg.questionId, abort: true } : null;
    }
    if (shortText(msg.answer, 4096) && msg.answers === undefined) {
      return { id, type, target, questionId: msg.questionId, answer: msg.answer };
    }
    if (msg.answer !== undefined || !Array.isArray(msg.answers) || msg.answers.length < 1 || msg.answers.length > 16) return null;
    const answers = [];
    for (const answer of msg.answers) {
      const item = ownObject(answer);
      if (!item || !shortText(item.id, 256) || !Array.isArray(item.selected) || item.selected.length > 32 ||
          !item.selected.every(entry => shortText(entry, 2_048)) ||
          (item.custom !== undefined && (typeof item.custom !== 'string' || item.custom.length > 4_096))) return null;
      answers.push({ id: item.id, selected: item.selected as string[], custom: item.custom as string | undefined });
    }
    return { id, type, target, questionId: msg.questionId, answers };
  }
  return null;
}

/** SCTP messages stay bounded, including JSON escaping and astral Unicode characters. */
export function packMobileFrames(value: unknown): string[] {
  const json = JSON.stringify(value);
  if (!json || json.length > MOBILE_MAX_JSON) throw new Error('手机消息超出大小限制');
  const count = Math.ceil(json.length / PART_SIZE);
  return Array.from({ length: count }, (_, index) => JSON.stringify([
    index, count, json.slice(index * PART_SIZE, (index + 1) * PART_SIZE)
  ]));
}

/** A dedicated ordered, reliable DataChannel serializes outgoing frames for each message. */
export class MobileFrameReader {
  private parts: string[] = [];
  private expected = 0;
  private received = 0;

  read(raw: string): { kind: 'partial' } | { kind: 'invalid' } | { kind: 'complete'; value: unknown } {
    try {
      if (raw.length > MAX_FRAME) return this.invalid();
      const record = JSON.parse(raw);
      if (!Array.isArray(record) || record.length !== 3) return this.invalid();
      const [index, count, chunk] = record;
      if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || count > MAX_PARTS ||
          typeof chunk !== 'string' || !chunk.length || chunk.length > PART_SIZE ||
          index !== this.parts.length || index >= count || (index > 0 && this.expected !== count)) return this.invalid();
      this.expected = count;
      this.received += chunk.length;
      if (this.received > MOBILE_MAX_JSON) return this.invalid();
      this.parts.push(chunk);
      if (this.parts.length < count) return { kind: 'partial' };
      const content = this.parts.join('');
      this.reset();
      return { kind: 'complete', value: JSON.parse(content) };
    } catch { return this.invalid(); }
  }

  private reset(): void {
    this.parts = [];
    this.expected = 0;
    this.received = 0;
  }

  private invalid(): { kind: 'invalid' } {
    this.reset();
    return { kind: 'invalid' };
  }
}
