import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { MOBILE_IMAGE_CHUNK_BYTES, MOBILE_IMAGE_MAX_BYTES, type MobileImageChunk, type MobileImageRef } from '../../../packages/mobile-protocol';
import type { DisplayAttachment } from '../../shared/attachmentDisplay';
import type { ChatImageAttachment } from '../../shared/types';
import { generatedImagesRootFor } from '../agentSession/drivers/codex/generatedImageRef';
import { attachmentDir } from '../attachments/service';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';

const IMAGE_PREFIX = 'muster-mobile-image:';
const EMBEDDED_PREFIX = 'muster-mobile-embedded:';
const MAX_IMAGES = 24;
const MAX_SCAN = 96 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FORMATS: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'
});

type ImageInput = { base64: string } | { filePath: string; scope: 'attachment' | 'workspace' | 'generated' | 'terminalCapture' };
type Asset = { ref: MobileImageRef; input: ImageInput };

export interface MobileImageScope {
  owner: string;
  cwd?: string;
  roots: readonly string[];
}

function identity(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function imageType(filePath: string): string | undefined {
  return FORMATS[path.extname(filePath).toLowerCase()];
}

function checkedBase64(base64: string): number | undefined {
  if (!base64 || base64.length > Math.ceil(MOBILE_IMAGE_MAX_BYTES / 3) * 4 || base64.length % 4) return undefined;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const size = base64.length / 4 * 3 - padding;
  return size > 0 && size <= MOBILE_IMAGE_MAX_BYTES ? size : undefined;
}

function sniffMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, PNG.length).equals(PNG)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

function localImagePath(source: string): string | undefined {
  if (!source || source.length > 1_024 || /^[\\/]{2}/.test(source)) return undefined;
  try {
    let decoded: string;
    if (/^file:\/\//i.test(source)) {
      const url = new URL(source);
      if (url.hostname || url.search || url.hash) return undefined;
      decoded = fileURLToPath(url);
    } else {
      decoded = decodeURIComponent(source);
      if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) && !/^[a-z]:[\\/]/i.test(decoded)) return undefined;
    }
    if (/[\u0000-\u001f\u007f]/u.test(decoded) || /^[\\/]{2}/.test(decoded)) return undefined;
    return imageType(decoded) ? decoded : undefined;
  } catch { return undefined; }
}

function privateRelative(relative: string): boolean {
  return relative.split(path.sep).some(name => /^(?:\.muster|\.git|local)$/i.test(name));
}

function contained(candidate: string, root: string, rejectPrivate: boolean): boolean {
  const relative = path.relative(root, candidate);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) &&
    (!rejectPrivate || !privateRelative(relative));
}

function cleanName(name: string | undefined): string | undefined {
  return name?.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 180) || undefined;
}

function markdownEscape(value: string): string {
  return value.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ');
}

/** Reconstructed from one authorized message, so the phone never supplies a filesystem path. */
export class MobileTranscriptMedia {
  private readonly assets = new Map<string, Asset>();

  private add(key: string, input: ImageInput, name?: string, mimeType?: string, inline = false): string | undefined {
    const id = identity(key);
    if (this.assets.has(id)) return id;
    if (this.assets.size >= MAX_IMAGES) return undefined;
    this.assets.set(id, { input, ref: { id, ...(name ? { name } : {}), ...(mimeType ? { mimeType } : {}), ...(inline ? { source: IMAGE_PREFIX + id } : {}) } });
    return id;
  }

  attached(images?: readonly ChatImageAttachment[], attachments: readonly DisplayAttachment[] = []): void {
    const represented = new Set<string>();
    for (const [index, image] of (images ?? []).slice(0, MAX_IMAGES).entries()) {
      const key = `attached:${image.id}:${index}`;
      const name = cleanName(image.name);
      const inlineData = image.url?.match(/^data:image\/(png|jpeg|webp|gif);base64,/i)?.[0];
      const base64 = image.data || (inlineData ? image.url!.slice(inlineData.length) : undefined);
      if (base64 && checkedBase64(base64)) {
        const mimeType = sniffMime(Buffer.from(base64.slice(0, 24), 'base64'));
        if (mimeType && this.add(key, { base64 }, name, mimeType) && name) represented.add(name);
      } else {
        const filePath = localImagePath(image.sourcePath ?? image.url ?? '');
        if (filePath && this.add(key, { filePath, scope: 'attachment' }, name, imageType(filePath)) && name) represented.add(name);
      }
    }
    for (const [index, attachment] of attachments.slice(0, MAX_IMAGES).entries()) {
      const filePath = localImagePath(attachment.sourcePath);
      const name = cleanName(attachment.name);
      if (!filePath || (name && represented.has(name))) continue;
      this.add(`owned:${index}:${filePath}`, { filePath, scope: 'attachment' }, name, imageType(filePath));
    }
  }

  generated(toolName: string, toolId: string, raw: unknown): void {
    if (!/^image[_\s.-]?generation$/i.test(toolName) || typeof raw !== 'string') return;
    const filePath = localImagePath(raw);
    if (filePath && path.isAbsolute(filePath)) {
      this.add(`generated:${toolId}:${filePath}`, { filePath, scope: 'generated' }, cleanName(filePath), imageType(filePath));
    }
  }

  terminalCapture(toolId: string, previewPath?: string): void {
    const filePath = previewPath && localImagePath(previewPath);
    if (!filePath || !path.isAbsolute(filePath) || imageType(filePath) !== 'image/png') return;
    this.add(`terminal-capture:${toolId}:${filePath}`, { filePath, scope: 'terminalCapture' }, cleanName(filePath), 'image/png');
  }

  markdown(original: string): string {
    if (!original.includes('![')) return original;
    // Replace long payloads before applying the parser's text budget. Markdown
    // determines whether each occurrence is actually an image or just text.
    const embedded = new Map<string, string>();
    const compact = original.length <= MAX_SCAN ? original
      : original.replace(/data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]{16384,}={0,2}/gi,
        (value: string, offset: number) => {
          if (embedded.size >= MAX_IMAGES) return value;
          const key = EMBEDDED_PREFIX + offset;
          embedded.set(key, value);
          return key;
        });
    const scanned = compact.length <= MAX_SCAN ? compact : `${compact.slice(0, MAX_SCAN)}…`;
    const tree = fromMarkdown(scanned);
    const definitions = new Map<string, { source: string; title?: string; start: number; end: number }>();
    const linkedDefinitions = new Set<string>();
    const imageDefinitions = new Set<string>();
    const references: { source: string; alt: string; title?: string; start: number; end: number; definition?: string }[] = [];
    const stack: unknown[] = [tree];
    const pending: { identifier: string; alt: string; start: number; end: number }[] = [];
    while (stack.length) {
      const node = stack.pop() as { type: string; children?: unknown[]; url?: string; identifier?: string; alt?: string; title?: string;
        position?: { start: { offset?: number }; end: { offset?: number } } };
      if (node.children) for (let index = node.children.length - 1; index >= 0; index--) stack.push(node.children[index]);
      if (node.type === 'linkReference' && node.identifier) linkedDefinitions.add(node.identifier);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) continue;
      if (node.type === 'definition' && node.identifier && node.url && !definitions.has(node.identifier)) {
        definitions.set(node.identifier, { source: node.url, title: node.title, start, end });
      }
      if (node.type !== 'image' && node.type !== 'imageReference') continue;
      const common = { alt: node.alt ?? '', start, end };
      if (node.url) references.push({ ...common, source: node.url, title: node.title });
      else if (node.identifier) pending.push({ ...common, identifier: node.identifier });
    }
    for (const item of pending) {
      const definition = definitions.get(item.identifier);
      if (definition) references.push({ ...item, source: definition.source, title: definition.title, definition: item.identifier });
    }
    const replacements: { start: number; end: number; value: string }[] = [];
    for (const reference of references.sort((a, b) => a.start - b.start)) {
      const { alt, start, end, definition } = reference;
      const source = embedded.get(reference.source) ?? reference.source;
      if (/^https?:\/\//i.test(source)) continue;
      if (definition) imageDefinitions.add(definition);
      let id: string | undefined;
      if (replacements.length < MAX_IMAGES) {
        const data = source.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/i);
        if (data && checkedBase64(data[2])) {
          const mimeType = sniffMime(Buffer.from(data[2].slice(0, 24), 'base64'));
          if (mimeType === data[1].toLowerCase()) id = this.add(`inline:${source}`, { base64: data[2] }, cleanName(alt), mimeType, true);
        } else {
          const filePath = localImagePath(source);
          if (filePath) id = this.add(`markdown:${source}`, { filePath, scope: 'workspace' }, cleanName(alt || filePath), imageType(filePath), true);
        }
      }
      const title = reference.title ? ` "${reference.title.replace(/[\\"]/g, '\\$&').replace(/[\r\n]/g, ' ')}"` : '';
      replacements.push({ start, end, value: `![${markdownEscape(alt)}](${IMAGE_PREFIX}${id ?? 'unavailable'}${title})` });
    }
    for (const definition of imageDefinitions) {
      if (!linkedDefinitions.has(definition)) replacements.push({ ...definitions.get(definition)!, value: '' });
    }
    let result = '';
    let cursor = 0;
    for (const { start, end, value } of replacements.sort((a, b) => a.start - b.start)) {
      if (start < cursor) continue;
      result += scanned.slice(cursor, start) + value;
      cursor = end;
    }
    result += scanned.slice(cursor);
    if (!embedded.size) return result;
    return result.replace(/muster-mobile-embedded:\d+/g, key => embedded.get(key)?.slice(0, MAX_SCAN) ?? key);
  }

  references(): MobileImageRef[] { return [...this.assets.values()].map(asset => asset.ref); }

  async read(id: string, scope: MobileImageScope, offset: number, revision: string | undefined, signal?: AbortSignal): Promise<MobileImageChunk | undefined> {
    const asset = this.assets.get(id);
    if (!asset || signal?.aborted) return undefined;
    if ('base64' in asset.input) {
      const { base64 } = asset.input;
      const size = checkedBase64(base64);
      const mimeType = asset.ref.mimeType;
      if (!size || !mimeType || offset >= size) return undefined;
      const currentRevision = identity(base64);
      if (revision && revision !== currentRevision) return undefined;
      const data = base64.slice(offset / 3 * 4, Math.ceil(Math.min(size, offset + MOBILE_IMAGE_CHUNK_BYTES) / 3) * 4);
      if (Buffer.from(data, 'base64').toString('base64') !== data) return undefined;
      return { type: 'image', id, mimeType, data, offset, size, revision: currentRevision };
    }
    return readLocalImage(asset, asset.input, scope, offset, revision, signal);
  }
}

async function readLocalImage(asset: Asset, input: Extract<ImageInput, { filePath: string }>, scope: MobileImageScope,
  offset: number, revision?: string, signal?: AbortSignal): Promise<MobileImageChunk | undefined> {
  try {
    const roots = imageRoots(input.scope, scope);
    const cwd = input.scope === 'workspace' ? scope.cwd : roots[0];
    const candidate = path.isAbsolute(input.filePath) ? path.normalize(input.filePath) : cwd && path.resolve(cwd, input.filePath);
    if (!candidate) return undefined;
    const rejectPrivate = input.scope === 'workspace';
    const approvedRoots = roots.filter(root => typeof root === 'string' && path.isAbsolute(root) && contained(candidate, root, rejectPrivate));
    if (!approvedRoots.length) return undefined;
    const realFile = await fs.realpath(candidate);
    let allowed = false;
    for (const root of approvedRoots) {
      const realRoot = await fs.realpath(root).catch(() => undefined);
      if (!realRoot || !contained(realFile, realRoot, rejectPrivate)) continue;
      if (input.scope === 'attachment' && (path.dirname(realFile) !== realRoot || !/^(?:[a-f0-9]{12}|[a-f0-9]{64})-/i.test(path.basename(realFile)))) continue;
      if (input.scope === 'terminalCapture' && (path.dirname(realFile) !== realRoot || !/^capture-\d+-[\w-]+\.png$/i.test(path.basename(realFile)))) continue;
      allowed = true;
      break;
    }
    if (!allowed || !imageType(realFile) || signal?.aborted) return undefined;
    const before = await fs.lstat(realFile);
    if (!before.isFile() || before.size <= offset || before.size > MOBILE_IMAGE_MAX_BYTES) return undefined;
    const noFollow = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0);
    const handle = await fs.open(realFile, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.mtimeMs !== before.mtimeMs ||
          stat.ctimeMs !== before.ctimeMs ||
          await fs.realpath(candidate) !== realFile || signal?.aborted) return undefined;
      const currentRevision = identity(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
      if (revision && revision !== currentRevision) return undefined;
      const { buffer: head, bytesRead: headerLength } = await handle.read(Buffer.alloc(12), 0, 12, 0);
      const mimeType = sniffMime(head.subarray(0, headerLength));
      if (!mimeType || mimeType !== imageType(realFile)) return undefined;
      const bytes = Buffer.alloc(Math.min(stat.size - offset, MOBILE_IMAGE_CHUNK_BYTES));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
      const after = await handle.stat();
      if (bytesRead !== bytes.length || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
          after.size !== stat.size || signal?.aborted) return undefined;
      return { type: 'image', id: asset.ref.id, mimeType, data: bytes.toString('base64'), offset, size: stat.size, revision: currentRevision };
    } finally { await handle.close(); }
  } catch { return undefined; }
}

function imageRoots(kind: Extract<ImageInput, { filePath: string }>['scope'], scope: MobileImageScope): readonly string[] {
  switch (kind) {
    case 'attachment': return [attachmentDir(app.getPath('userData'), scope.owner)];
    case 'generated': return [generatedImagesRootFor(process.env)];
    case 'terminalCapture': return [userDataStorage(app.getPath('userData')).resolve('app', 'terminal-captures')];
    case 'workspace': return scope.roots;
  }
}
