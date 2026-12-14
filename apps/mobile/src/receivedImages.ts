import { Buffer } from 'buffer';
import { Directory, File, Paths } from 'expo-file-system';
import { MOBILE_IMAGE_CHUNK_BYTES, MOBILE_IMAGE_MAX_BYTES, type MobilePayload, type MobileTarget } from '@muster/mobile-protocol';
import { MOBILE_CREDENTIAL_ID } from '@muster/mobile-protocol/wire';
import { t } from './i18n';
import { randomHex } from './connection';
import type { ConversationCache, MobileCacheScope, ReceivedMedia, ReceivedMediaAction, ReceivedMediaType } from './conversationCache';

type ImageOwner = { pairing: string; thread?: string };
type Entry = ImageOwner & { file: File; size: number };
type RequestImage = (action: ReceivedMediaAction) => Promise<MobilePayload>;
type Pending = ImageOwner & { promise: Promise<string>; controller: AbortController; request?: RequestImage };
type BackgroundImage = Extract<ReceivedMediaAction, { type: 'image' }>;
type BackgroundTransfer = { stillCurrent: () => boolean; budget: BackgroundImageBudget };
export interface BackgroundImageBudget { remainingBytes: number }
export const BACKGROUND_IMAGE_MAX_BYTES = 1024 * 1024;
const CACHE_LIMIT = 48 * 1024 * 1024;
const CACHE_FILES = 96;
const extensions: Record<ReceivedMediaType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const pairingKey = ({ hostId, credentialId }: MobileCacheScope) => JSON.stringify([hostId, credentialId]);
const targetKey = ({ kind, id }: MobileTarget) => JSON.stringify([kind, id]);

function imageIdentity(scope: MobileCacheScope, action: ReceivedMediaAction): { key: string; owner: ImageOwner } {
  const target = targetKey(action.target);
  const owner = { pairing: pairingKey(scope), thread: action.type === 'image' ? target : undefined };
  const key = JSON.stringify([owner.pairing, action.type, target, action.type === 'image' ? action.messageId : null, action.imageId]);
  return { key, owner };
}

function supportedMime(type: string): type is ReceivedMediaType { return Object.hasOwn(extensions, type); }

function deleteFile(file: File): void {
  try { if (file.exists) file.delete(); } catch { /* The system can discard cache files at any time. */ }
}

function revoked(): Error { return new Error(t('此配对已断开，无法读取图片。')); }

export class ReceivedImages {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Pending>();
  private readonly prefetching = new Map<string, ImageOwner & { controller: AbortController }>();
  private readonly directory = new Directory(Paths.cache, 'muster-received-images');
  private tail: Promise<unknown> = Promise.resolve();
  private clearedTemporaryFiles = false;

  constructor(private readonly cache: Pick<ConversationCache, 'hasThread' | 'readMedia' | 'writeMedia'>) {
    try { this.clearPriorFiles(); } catch { /* Retry before materializing the first preview. */ }
  }

  load(scope: MobileCacheScope, action: ReceivedMediaAction, request?: RequestImage): Promise<string> {
    const { key, owner } = imageIdentity(scope, action);
    const cached = this.entries.get(key);
    if (cached?.file.exists) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached.file.uri);
    }
    if (cached) this.entries.delete(key);
    const pending = this.pending.get(key);
    if (pending) {
      if (request) pending.request = request;
      return pending.promise;
    }
    if (request) this.prefetching.get(key)?.controller.abort();
    const controller = new AbortController();
    const signal = controller.signal;
    let job: Pending;
    const next = this.tail.then(async () => {
      if (signal.aborted) throw revoked();
      const cached = await this.cache.readMedia(scope, action);
      if (signal.aborted) throw revoked();
      if (cached) return cached;
      if (!job.request) throw new Error(t('电脑离线，图片暂时不可用。'));
      const media = await this.download(action, job.request, signal);
      if (signal.aborted) throw revoked();
      await this.cache.writeMedia(scope, action, media);
      return media;
    }).then(media => {
      if (signal.aborted) throw revoked();
      const entry = this.preview(media, owner);
      this.entries.set(key, entry);
      let total = [...this.entries.values()].reduce((size, item) => size + item.size, 0);
      for (const [oldKey, old] of this.entries) {
        if (this.entries.size <= CACHE_FILES && total <= CACHE_LIMIT) break;
        this.entries.delete(oldKey);
        total -= old.size;
        deleteFile(old.file);
      }
      return entry.file.uri;
    }).finally(() => {
      if (this.pending.get(key)?.controller === controller) this.pending.delete(key);
    });
    job = { ...owner, promise: next, controller, request };
    this.pending.set(key, job);
    this.tail = next.catch(() => {});
    return next;
  }

  async prefetch(scope: MobileCacheScope, action: BackgroundImage, request: RequestImage, signal: AbortSignal,
    stillCurrent: () => boolean, budget: BackgroundImageBudget): Promise<boolean> {
    const { key, owner } = imageIdentity(scope, action);
    if (signal.aborted || !stillCurrent() || this.pending.has(key) || this.prefetching.has(key) ||
        !this.cache.hasThread(scope, action.target)) return false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const current = () => !controller.signal.aborted && !signal.aborted && stillCurrent() &&
      this.cache.hasThread(scope, action.target);
    this.prefetching.set(key, { ...owner, controller });
    signal.addEventListener('abort', abort, { once: true });
    try {
      const existing = await this.cache.readMedia(scope, action, { touch: false });
      if (!current()) return false;
      if (existing) return true;
      const media = await this.download(action, request, controller.signal, { stillCurrent: current, budget });
      if (!current()) return false;
      await this.cache.writeMedia(scope, action, media, current);
      return current();
    } catch {
      return false;
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.prefetching.get(key)?.controller === controller) this.prefetching.delete(key);
    }
  }

  forgetScope(scope: MobileCacheScope): void {
    const pairing = pairingKey(scope);
    this.forget(owner => owner.pairing === pairing);
  }

  forgetThread(scope: MobileCacheScope, target: MobileTarget): void {
    const pairing = pairingKey(scope);
    const thread = targetKey(target);
    this.forget(owner => owner.pairing === pairing && owner.thread === thread);
  }

  private forget(matches: (owner: ImageOwner) => boolean): void {
    for (const [key, job] of this.pending) {
      if (!matches(job)) continue;
      this.pending.delete(key);
      job.controller.abort();
    }
    for (const [key, job] of this.prefetching) {
      if (!matches(job)) continue;
      this.prefetching.delete(key);
      job.controller.abort();
    }
    for (const [key, entry] of this.entries) {
      if (!matches(entry)) continue;
      this.entries.delete(key);
      deleteFile(entry.file);
    }
  }

  private clearPriorFiles(): void {
    if (this.clearedTemporaryFiles) return;
    if (this.directory.exists) this.directory.delete();
    this.clearedTemporaryFiles = true;
  }

  private preview(media: ReceivedMedia, owner: ImageOwner): Entry {
    this.clearPriorFiles();
    this.directory.create({ intermediates: true, idempotent: true });
    const file = new File(this.directory, `${randomHex(16)}.${extensions[media.mimeType]}`);
    try {
      file.write(media.bytes);
      if (file.size !== media.bytes.length) throw new Error(t('图片预览保存失败。'));
      return { ...owner, file, size: media.bytes.length };
    } catch (error) {
      deleteFile(file);
      throw error;
    }
  }

  private async download(action: ReceivedMediaAction, request: RequestImage, signal: AbortSignal,
    background?: BackgroundTransfer): Promise<ReceivedMedia> {
    let media: ReceivedMedia | undefined;
    let revision: string | undefined;
    const invalid = () => new Error(t('图片数据不完整，请点按重试。'));
    if (signal.aborted) throw revoked();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(revoked());
    });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      let offset = 0;
      do {
        const reserved = media ? Math.min(MOBILE_IMAGE_CHUNK_BYTES, media.bytes.length - offset) : MOBILE_IMAGE_CHUNK_BYTES;
        if (background) {
          if (!background.stillCurrent()) throw revoked();
          const { budget } = background;
          if (!Number.isSafeInteger(budget.remainingBytes) || budget.remainingBytes < reserved) throw invalid();
          budget.remainingBytes -= reserved;
        }
        const chunk = await Promise.race([request({ ...action, offset, revision }), cancelled]);
        if (signal.aborted || (background && !background.stillCurrent())) throw revoked();
        if (chunk.type !== 'image' || chunk.id !== action.imageId || chunk.offset !== offset ||
            !Number.isSafeInteger(chunk.size) || chunk.size < 1 || chunk.size > MOBILE_IMAGE_MAX_BYTES ||
            typeof chunk.data !== 'string' || chunk.data.length > Math.ceil(MOBILE_IMAGE_CHUNK_BYTES / 3) * 4) throw invalid();
        const bytes = Buffer.from(chunk.data, 'base64');
        if (bytes.length !== Math.min(MOBILE_IMAGE_CHUNK_BYTES, chunk.size - offset) || bytes.toString('base64') !== chunk.data) throw invalid();
        if (media && (chunk.size !== media.bytes.length || chunk.mimeType !== media.mimeType || chunk.revision !== revision)) throw invalid();
        if (background) {
          if (bytes.length > reserved) throw invalid();
          background.budget.remainingBytes += reserved - bytes.length;
          if (chunk.size > BACKGROUND_IMAGE_MAX_BYTES || chunk.size - offset - bytes.length > background.budget.remainingBytes ||
              ((chunk.revision !== undefined || chunk.size > bytes.length) &&
                (typeof chunk.revision !== 'string' || !MOBILE_CREDENTIAL_ID.test(chunk.revision)))) throw invalid();
        }
        if (!media) {
          if (!supportedMime(chunk.mimeType)) throw new Error(t('这张图片的格式暂时无法预览。'));
          media = { mimeType: chunk.mimeType, bytes: new Uint8Array(chunk.size) };
          revision = chunk.revision;
        }
        media.bytes.set(bytes, offset);
        offset += bytes.length;
      } while (offset < media.bytes.length);
      return media;
    } finally { signal.removeEventListener('abort', cancel); }
  }
}
