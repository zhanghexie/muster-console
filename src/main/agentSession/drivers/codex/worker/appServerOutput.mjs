// Keep large display payloads out of the workbench event stream while
// preserving the native item and its status.
export const MAX_APP_SERVER_FRAME_BYTES = 1024 * 1024;
export const MAX_APP_SERVER_IMAGE_FRAME_BYTES = MAX_APP_SERVER_FRAME_BYTES + Math.ceil(20 * 1024 * 1024 / 3) * 4 + 4096;
export const DESKTOP_IMAGE_EVENT_SUMMARY = '[Desktop screenshot image omitted from host event]';
const COMMAND_OUTPUT_EDGE_CHARS = 16 * 1024;

// Image payloads arrive through several shapes: a bare base64 string (Codex
// `imageGeneration.result`), a content part (`{type:'image', data}`), or an
// inline `data:image/...;base64,` URL inside a longer string. Recognizing them
// by their base64 signature keeps ordinary text from being projected into an
// image reference.
const IMAGE_DATA_URL_PREFIX = 'data:image/';
const IMAGE_DATA_URL_MARKER = ';base64,';
const BASE64_ONLY = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_SIGNATURES = [
  ['image/png', 'iVBORw0KGgo'],
  ['image/jpeg', '/9j/'],
  ['image/gif', 'R0lGOD'],
  ['image/webp', 'UklGR'],
  ['image/bmp', 'Qk']
];
// Shorter base64 images stay inline: they are cheap and may be icons. The
// threshold only exists so a long unrelated base64 blob is not mistaken for an
// image, and the signature check still has to agree.
const MIN_BASE64_IMAGE_CHARS = 64 * 1024;
const MIN_EMBEDDED_DATA_URL_CHARS = 4096;
const MAX_PROJECTION_DEPTH = 32;
const MAX_PROJECTION_NODES = 50_000;
const IMAGE_PART_TYPES = new Set(['image', 'input_image']);
const IMAGE_PART_VALUE_KEYS = ['data', 'url', 'image_url'];
// Item fields that carry the payload of a declared image item (image generation
// extension, `imageGeneration` item, another server's MCP image). They are only
// treated as images when the item itself declares an image kind/mime, so a large
// unrelated string in the same field keeps the hard limit.
const IMAGE_FIELD_KEYS = new Set(['result', 'data', 'url', 'image_url', 'b64_json', 'base64', 'image']);
const IMAGE_KIND_HINT = /image/i;

function isBase64Char(code) {
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) || code === 43 || code === 47
  );
}

function imageSummary(mime, base64Length) {
  const kilobytes = Math.max(1, Math.round((base64Length * 3) / 4 / 1024));
  return `[Image omitted from host event: ${mime}, ${kilobytes} KB]`;
}

function declaredMime(value) {
  for (const key of ['mimeType', 'mime_type', 'mediaType', 'media_type']) {
    const raw = value?.[key];
    if (typeof raw === 'string' && /^image\/[a-z0-9.+-]{1,32}$/i.test(raw)) return raw.toLowerCase();
  }
  return '';
}

function base64ImageMime(value) {
  for (const [mime, signature] of IMAGE_SIGNATURES) {
    if (value.startsWith(signature)) return mime;
  }
  return '';
}

/** An image payload the producer declared as an image, so any mime qualifies. */
function looseImagePayload(candidate, declared) {
  const text = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
    ? (typeof candidate.url === 'string' ? candidate.url : candidate.data)
    : candidate;
  if (typeof text !== 'string') return null;
  const dataUrl = imageDataUrl(text);
  if (dataUrl) return dataUrl;
  if (text.length < MIN_BASE64_IMAGE_CHARS || !BASE64_ONLY.test(text)) return null;
  // Signatures cover png/jpeg/gif/webp/bmp; anything else declared as an image
  // (avif, svg, a truncated payload) still projects instead of failing the turn.
  return { mime: declared || base64ImageMime(text) || 'image/*', base64Length: text.length };
}

function imageDataUrl(value) {
  if (!value.startsWith(IMAGE_DATA_URL_PREFIX)) return null;
  const markerAt = value.indexOf(IMAGE_DATA_URL_MARKER, IMAGE_DATA_URL_PREFIX.length);
  if (markerAt < 0 || markerAt > IMAGE_DATA_URL_PREFIX.length + 32) return null;
  const subtype = value.slice(IMAGE_DATA_URL_PREFIX.length, markerAt).toLowerCase();
  if (!/^[a-z0-9.+-]{1,32}$/.test(subtype)) return null;
  const data = value.slice(markerAt + IMAGE_DATA_URL_MARKER.length);
  if (data.length < 256 || !BASE64_ONLY.test(data)) return null;
  return { mime: `image/${subtype}`, base64Length: data.length };
}

/** The whole string is one image payload (base64 or data URL), otherwise null. */
function imagePayload(value) {
  if (typeof value !== 'string' || value.length < 256) return null;
  const dataUrl = imageDataUrl(value);
  if (dataUrl) return dataUrl;
  if (value.length < MIN_BASE64_IMAGE_CHARS) return null;
  const mime = base64ImageMime(value);
  return mime && BASE64_ONLY.test(value) ? { mime, base64Length: value.length } : null;
}

/** Replace inline `data:image/...;base64,...` runs embedded in longer text. */
function scrubEmbeddedDataUrls(value) {
  let out = '';
  let cursor = 0;
  while (cursor < value.length) {
    const at = value.indexOf(IMAGE_DATA_URL_PREFIX, cursor);
    if (at < 0) break;
    const markerAt = value.indexOf(IMAGE_DATA_URL_MARKER, at + IMAGE_DATA_URL_PREFIX.length);
    const subtype = markerAt < 0 ? '' : value.slice(at + IMAGE_DATA_URL_PREFIX.length, markerAt).toLowerCase();
    if (markerAt < 0 || markerAt > at + IMAGE_DATA_URL_PREFIX.length + 32 || !/^[a-z0-9.+-]{1,32}$/.test(subtype)) {
      out += value.slice(cursor, at + IMAGE_DATA_URL_PREFIX.length);
      cursor = at + IMAGE_DATA_URL_PREFIX.length;
      continue;
    }
    const dataStart = markerAt + IMAGE_DATA_URL_MARKER.length;
    let end = dataStart;
    while (end < value.length && isBase64Char(value.charCodeAt(end))) end++;
    let padded = 0;
    while (end < value.length && value[end] === '=' && padded < 2) { end++; padded++; }
    if (end - dataStart < MIN_EMBEDDED_DATA_URL_CHARS) {
      out += value.slice(cursor, end);
      cursor = end;
      continue;
    }
    out += value.slice(cursor, at) + imageSummary(`image/${subtype}`, end - dataStart);
    cursor = end;
  }
  return cursor === 0 ? value : out + value.slice(cursor);
}

/**
 * Copy-on-write scrub of image payloads. Returns the original value when there
 * is nothing to project; unrelated bytes are left untouched so the caller's
 * frame limit still applies to them.
 */
function scrubImages(value, state, depth) {
  if (depth > MAX_PROJECTION_DEPTH || ++state.nodes > MAX_PROJECTION_NODES) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(entry => {
      const projected = scrubImages(entry, state, depth + 1);
      if (projected !== entry) changed = true;
      return projected;
    });
    return changed ? next : value;
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const declared = declaredMime(value);
    // An image content part becomes a text part so downstream projections keep
    // a readable summary instead of an empty `{type:'image', data: summary}`.
    if (IMAGE_PART_TYPES.has(value.type)) {
      for (const key of IMAGE_PART_VALUE_KEYS) {
        const payload = imagePayload(value[key]) || looseImagePayload(value[key], declared);
        if (!payload) continue;
        state.images++;
        return { type: 'text', text: imageSummary(payload.mime, payload.base64Length) };
      }
    }
    // A declared image item (image generation, another server's MCP image) may
    // carry its bytes under a payload field without a recognizable signature.
    const declaredImageKind = Boolean(declared) || [value.kind, value.type, value.server].some(
      hint => typeof hint === 'string' && IMAGE_KIND_HINT.test(hint));
    const next = {};
    for (const [key, entry] of Object.entries(value)) {
      let projected;
      if (declaredImageKind && IMAGE_FIELD_KEYS.has(key) && !imagePayload(entry)) {
        const payload = looseImagePayload(entry, declared);
        if (payload) {
          state.images++;
          projected = imageSummary(payload.mime, payload.base64Length);
        }
      }
      if (projected === undefined) projected = scrubImages(entry, state, depth + 1);
      if (projected !== entry) changed = true;
      next[key] = projected;
    }
    return changed ? next : value;
  }
  // Primitives below: only strings can carry an image payload. Numbers, booleans
  // and nulls (every Codex item has `failure: null`) must pass through instead of
  // throwing into the caller's frame-error path.
  if (typeof value !== 'string') return value;
  const payload = imagePayload(value);
  if (payload) {
    state.images++;
    return imageSummary(payload.mime, payload.base64Length);
  }
  if (value.length > MIN_EMBEDDED_DATA_URL_CHARS && value.includes(IMAGE_DATA_URL_PREFIX)) {
    const projected = scrubEmbeddedDataUrls(value);
    if (projected !== value) state.images++;
    return projected;
  }
  return value;
}

export function projectAppServerOutput(value, frameBytes) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isSafeInteger(frameBytes) || frameBytes < 0 ||
      frameBytes > MAX_APP_SERVER_IMAGE_FRAME_BYTES) throw new Error('Codex app-server 输出超限');
  const item = value?.params?.item, result = item?.result, content = result?.content;
  // Codex 0.166 serializes oversized MCP results as a single truncated text
  // preview in its event, while delivering the original result to the model.
  // Recognize only the screenshot tool's successful PNG preview; never turn
  // other large output or a failed tool result into an apparent success.
  const preview = Array.isArray(content) && content.length === 1 ? content[0] : null;
  if (value.method === 'item/completed' && item?.type === 'mcpToolCall' && item.server === 'muster' &&
      item.tool === 'host_desktop_look' && item.status === 'completed' && !item.error && result?.isError !== true &&
      preview?.type === 'text' && typeof preview.text === 'string' &&
      preview.text.length >= MAX_APP_SERVER_FRAME_BYTES - 4096 &&
      preview.text.startsWith('{"content":[') && preview.text.includes('"type":"image"') &&
      preview.text.includes('iVBORw0KGgo') && /…\d+ chars truncated…/.test(preview.text)) {
    const projected = { ...value, params: { ...value.params, item: { ...item, result: { ...result,
      content: [{ type: 'text', text: DESKTOP_IMAGE_EVENT_SUMMARY }] } } } };
    if (Buffer.byteLength(JSON.stringify(projected)) > MAX_APP_SERVER_FRAME_BYTES) throw new Error('Codex app-server 输出超限');
    return projected;
  }
  if (value.method === 'item/completed' && item?.type === 'mcpToolCall' && item.server === 'muster' &&
      item.tool === 'host_desktop_look' && Array.isArray(content) && content.some(part => part?.type === 'image')) {
    const images = content.filter(part => part?.type === 'image');
    const image = images[0];
    if (images.length !== 1 || content.length !== 2 || content.some(part => !part || typeof part !== 'object' || Array.isArray(part)) ||
        content.filter(part => part.type === 'text' && typeof part.text === 'string').length !== 1 ||
        image.mimeType !== 'image/png' || typeof image.data !== 'string' || image.data.length < 60 ||
        image.data.length > Math.ceil(20 * 1024 * 1024 / 3) * 4 || image.data.length % 4 !== 0 ||
        !image.data.startsWith('iVBORw0KGgo') || !BASE64_ONLY.test(image.data)) {
      throw new Error('Codex screenshot image event is invalid');
    }
    const projected = { ...value, params: { ...value.params, item: { ...item, result: { ...result,
      content: content.map(part => part.type === 'image' ? { type: 'text', text: DESKTOP_IMAGE_EVENT_SUMMARY } : part) } } } };
    if (Buffer.byteLength(JSON.stringify(projected)) > MAX_APP_SERVER_FRAME_BYTES) throw new Error('Codex app-server 输出超限');
    return projected;
  }
  if (frameBytes > MAX_APP_SERVER_FRAME_BYTES) {
    // Any other image-carrying frame (image generation, other MCP tools, an
    // inline data URL in tool output) is projected to a reference summary. The
    // item keeps its status, failure, prompt and saved path, so a failed or
    // partial image never becomes an apparent success.
    const state = { images: 0, nodes: 0 };
    let projected;
    try {
      projected = scrubImages(value, state, 0);
    } catch (error) {
      // A projection bug must never be reported as an invalid JSON-RPC frame.
      throw new Error(`Codex app-server 输出投影失败：${String(error?.message ?? error).slice(0, 300)}`);
    }
    if (state.images && Buffer.byteLength(JSON.stringify(projected)) <= MAX_APP_SERVER_FRAME_BYTES) return projected;

    // The native command summary alone can already be 1 MiB before JSON
    // encoding. Keep the diagnostic edges without losing the command result.
    const command = projected.params?.item;
    const output = command?.aggregatedOutput;
    if (value.method !== 'item/completed' || command?.type !== 'commandExecution' ||
        typeof output !== 'string' || output.length <= 2 * COMMAND_OUTPUT_EDGE_CHARS) {
      throw new Error('Codex app-server 输出超限');
    }
    const head = output.slice(0, COMMAND_OUTPUT_EDGE_CHARS).replace(/[\uD800-\uDBFF]$/, '');
    const tail = output.slice(-COMMAND_OUTPUT_EDGE_CHARS).replace(/^[\uDC00-\uDFFF]/, '');
    const aggregatedOutput = `${head}\n\n[Command output truncated by Muster]\n\n${tail}`;
    projected = { ...projected, params: { ...projected.params, item: { ...command, aggregatedOutput } } };
    if (Buffer.byteLength(JSON.stringify(projected)) > MAX_APP_SERVER_FRAME_BYTES) throw new Error('Codex app-server 输出超限');
    return projected;
  }
  return value;
}
