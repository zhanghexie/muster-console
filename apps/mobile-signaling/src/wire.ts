import {
  MOBILE_PROTOCOL_VERSION, type MobileConnectAnswer, type MobileConnectOffer
} from '../../../packages/mobile-protocol/index';
import {
  MOBILE_CREDENTIAL_ID, MOBILE_SECRET, mobilePlatform, ownObject, parseMobileOffer
} from '../../../packages/mobile-protocol/wire';

export const HOST_PATH = '/mobile/v1/host';
export const HOST_HEADER = 'X-Muster-Host-Id';
export const MAX_SIGNAL_BYTES = 160_000;
export const MAX_FRAME_BYTES = MAX_SIGNAL_BYTES + 256;
const DEPLOY_KEY = /^[a-zA-Z0-9_-]{32,128}$/;

const errors = new Set(['method', 'unavailable', 'offer', 'pairing', 'nonce', 'busy', 'connection']);
const errorStatuses = new Set([400, 401, 405, 409, 429, 503]);
const encoder = new TextEncoder();

export function validHostId(value: unknown): value is string {
  return typeof value === 'string' && MOBILE_CREDENTIAL_ID.test(value);
}

export function validResumeKey(value: unknown): value is string {
  return typeof value === 'string' && MOBILE_SECRET.test(value);
}

export function equalSecret(expected: string, supplied: string): boolean {
  const a = encoder.encode(expected);
  const b = encoder.encode(supplied);
  return a.length === b.length ? crypto.subtle.timingSafeEqual(a, b) : !crypto.subtle.timingSafeEqual(a, a);
}

export function configured(key: unknown): key is string {
  return typeof key === 'string' && DEPLOY_KEY.test(key);
}

function directDataSdp(value: string): boolean {
  if (!/^v=0\r?\n/.test(value) || value.length > 65_536 || /[\u0000]/.test(value)) return false;
  const media = value.match(/^m=.*$/gim) ?? [];
  return media.length === 1 && /^m=application[ \t]+\d{1,5}[ \t]+(?:UDP\/)?DTLS\/SCTP[ \t]+(?:webrtc-datachannel|\d{1,5})[ \t]*\r?$/i.test(media[0]!) &&
    !/^a=candidate:.*[ \t]typ[ \t]+relay\b/im.test(value);
}

export function signalOffer(value: unknown): MobileConnectOffer | null {
  const offer = parseMobileOffer(value);
  return offer && Object.keys(offer).length === 7 && directDataSdp(offer.sdp) ? offer : null;
}

function signalAnswer(value: unknown, hostId: string): MobileConnectAnswer | null {
  const answer = ownObject(value);
  const host = ownObject(answer?.host);
  if (!answer || Object.keys(answer).length !== 4 || answer.v !== MOBILE_PROTOCOL_VERSION ||
      !host || Object.keys(host).length !== 3 || host.id !== hostId ||
      typeof host.name !== 'string' || !host.name.trim() || host.name.length > 96 || !mobilePlatform(host.platform) ||
      typeof answer.sdp !== 'string' || !directDataSdp(answer.sdp) || !validResumeKey(answer.proof)) return null;
  return { v: MOBILE_PROTOCOL_VERSION, host: { id: hostId, name: host.name, platform: host.platform }, sdp: answer.sdp, proof: answer.proof };
}

export function signalReply(status: unknown, value: unknown, hostId: string): Response | undefined {
  if (status === 200) {
    const answer = signalAnswer(value, hostId);
    return answer ? signalResponse(200, answer) : undefined;
  }
  const body = ownObject(value);
  if (typeof status !== 'number' || !errorStatuses.has(status) || !body || Object.keys(body).length !== 1 ||
      typeof body.error !== 'string' || !errors.has(body.error)) return undefined;
  return signalResponse(status, body);
}

export function signalResponse(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function signalError(status: number, error: string): Response {
  return signalResponse(status, { error });
}

export async function readOffer(request: Request): Promise<MobileConnectOffer | Response> {
  if (Number(request.headers.get('Content-Length')) > MAX_SIGNAL_BYTES) return signalError(413, 'offer');
  const reader = request.body?.getReader();
  if (!reader) return signalError(400, 'offer');
  const bytes = new Uint8Array(MAX_SIGNAL_BYTES);
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.length > MAX_SIGNAL_BYTES - length) {
        void reader.cancel().catch(() => {});
        return signalError(413, 'offer');
      }
      bytes.set(chunk.value, length);
      length += chunk.value.length;
    }
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, length));
    return signalOffer(JSON.parse(decoded)) ?? signalError(400, 'offer');
  } catch {
    return signalError(400, 'offer');
  } finally {
    reader.releaseLock();
  }
}

export function readFrame(message: ArrayBuffer | string): Record<string, unknown> | undefined {
  if (typeof message !== 'string' || message.length > MAX_FRAME_BYTES || encoder.encode(message).length > MAX_FRAME_BYTES) return undefined;
  try { return ownObject(JSON.parse(message)); } catch { return undefined; }
}

export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), value => value.toString(16).padStart(2, '0')).join('');
}
