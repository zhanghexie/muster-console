import { Buffer } from 'buffer';
import { Directory, File, Paths } from 'expo-file-system';
import { MOBILE_IMAGE_CHUNK_BYTES, MOBILE_IMAGE_MAX_BYTES, type MobileAction, type MobilePayload } from '@muster/mobile-protocol';
import { randomHex } from './connection';
import type { MobileCacheScope } from './conversationCache';

type ImageAction = Extract<MobileAction, { type: 'image' | 'workspaceAvatar' }>;
type Entry = { file: File; size: number };
type Pending = { promise: Promise<string>; controller: AbortController };
const CACHE_LIMIT = 48 * 1024 * 1024;
const CACHE_FILES = 96;
const extensions = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif']]);

function deleteFile(file: File): void {
  try { if (file.exists) file.delete(); } catch { /* The system can discard cache files at any time. */ }
}

function revoked(): Error { return new Error('此配对已断开，无法读取图片。'); }

export class ReceivedImages {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Pending>();
  private tail: Promise<unknown> = Promise.resolve();
  private directory?: Directory;

  load(key: string, action: ImageAction, request: (action: ImageAction) => Promise<MobilePayload>): Promise<string> {
    const cached = this.entries.get(key);
    if (cached?.file.exists) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached.file.uri);
    }
    if (cached) this.entries.delete(key);
    const pending = this.pending.get(key);
    if (pending) return pending.promise;
    const controller = new AbortController();
    const next = this.tail.then(() => this.download(action, request, controller.signal)).then(entry => {
      if (controller.signal.aborted) { deleteFile(entry.file); throw revoked(); }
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
    this.pending.set(key, { promise: next, controller });
    this.tail = next.catch(() => {});
    return next;
  }

  forgetScope({ hostId, credentialId }: MobileCacheScope): void {
    const prefix = JSON.stringify([hostId, credentialId]).slice(0, -1) + ',';
    for (const [key, job] of this.pending) {
      if (!key.startsWith(prefix)) continue;
      this.pending.delete(key);
      job.controller.abort();
    }
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue;
      this.entries.delete(key);
      deleteFile(entry.file);
    }
  }

  private createFile(extension: string): File {
    if (!this.directory) {
      const directory = new Directory(Paths.cache, 'muster-received-images');
      if (directory.exists) directory.delete();
      directory.create({ intermediates: true, idempotent: true });
      this.directory = directory;
    }
    const file = new File(this.directory, `${randomHex(16)}.${extension}`);
    file.create();
    return file;
  }

  private async download(action: ImageAction, request: (action: ImageAction) => Promise<MobilePayload>, signal: AbortSignal): Promise<Entry> {
    let file: File | undefined;
    let handle: ReturnType<File['open']> | undefined;
    let size = 0;
    let mimeType: string | undefined;
    let revision: string | undefined;
    const invalid = () => new Error('图片数据不完整，请点按重试。');
    const cleanup = () => {
      try { handle?.close(); } catch { /* Continue removing the incomplete file. */ }
      finally {
        handle = undefined;
        if (file) deleteFile(file);
        file = undefined;
      }
    };
    if (signal.aborted) throw revoked();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => { cleanup(); reject(revoked()); };
    });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      let offset = 0;
      do {
        const chunk = await Promise.race([request({ ...action, offset, revision }), cancelled]);
        if (signal.aborted) throw revoked();
        if (chunk.type !== 'image' || chunk.id !== action.imageId || chunk.offset !== offset ||
            !Number.isSafeInteger(chunk.size) || chunk.size < 1 || chunk.size > MOBILE_IMAGE_MAX_BYTES ||
            typeof chunk.data !== 'string' || chunk.data.length > Math.ceil(MOBILE_IMAGE_CHUNK_BYTES / 3) * 4) throw invalid();
        const bytes = Buffer.from(chunk.data, 'base64');
        if (bytes.length !== Math.min(MOBILE_IMAGE_CHUNK_BYTES, chunk.size - offset) || bytes.toString('base64') !== chunk.data) throw invalid();
        if (!handle) {
          const extension = extensions.get(chunk.mimeType);
          if (!extension) throw new Error('这张图片的格式暂时无法预览。');
          size = chunk.size;
          mimeType = chunk.mimeType;
          revision = chunk.revision;
          file = this.createFile(extension);
          handle = file.open();
        } else if (chunk.size !== size || chunk.mimeType !== mimeType || chunk.revision !== revision) throw invalid();
        // The iOS Expo bridge classifies typed arrays by constructor name.
        handle.writeBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        offset += bytes.length;
      } while (offset < size);
      handle?.close();
      handle = undefined;
      if (!file) throw invalid();
      return { file, size };
    } catch (error) {
      cleanup();
      throw error;
    } finally { signal.removeEventListener('abort', cancel); }
  }
}
