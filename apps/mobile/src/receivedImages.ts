import { Buffer } from 'buffer';
import { Directory, File, Paths } from 'expo-file-system';
import { MOBILE_IMAGE_CHUNK_BYTES, MOBILE_IMAGE_MAX_BYTES, type MobileAction, type MobilePayload } from '@muster/mobile-protocol';
import { randomHex } from './connection';

type ImageAction = Extract<MobileAction, { type: 'image' | 'workspaceAvatar' }>;
type Entry = { file: File; size: number };
const CACHE_LIMIT = 48 * 1024 * 1024;
const CACHE_FILES = 96;
const extensions = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif']]);

function deleteFile(file: File): void {
  try { if (file.exists) file.delete(); } catch { /* The system can discard cache files at any time. */ }
}

export class ReceivedImages {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<string>>();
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
    if (pending) return pending;
    const next = this.tail.then(() => this.download(action, request)).then(entry => {
      this.entries.set(key, entry);
      let total = [...this.entries.values()].reduce((size, item) => size + item.size, 0);
      for (const [oldKey, old] of this.entries) {
        if (this.entries.size <= CACHE_FILES && total <= CACHE_LIMIT) break;
        this.entries.delete(oldKey);
        total -= old.size;
        deleteFile(old.file);
      }
      return entry.file.uri;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, next);
    this.tail = next.catch(() => {});
    return next;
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

  private async download(action: ImageAction, request: (action: ImageAction) => Promise<MobilePayload>): Promise<Entry> {
    let file: File | undefined;
    let handle: ReturnType<File['open']> | undefined;
    let size = 0;
    let mimeType: string | undefined;
    let revision: string | undefined;
    const invalid = () => new Error('图片数据不完整，请点按重试。');
    try {
      let offset = 0;
      do {
        const chunk = await request({ ...action, offset, revision });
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
      if (!file) throw invalid();
      return { file, size };
    } catch (error) {
      try { handle?.close(); } finally { if (file) deleteFile(file); }
      throw error;
    }
  }
}
