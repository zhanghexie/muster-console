import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { MOBILE_IMAGE_CHUNK_BYTES, type MobileAction, type MobileConversation, type MobilePayload, type MobileSnapshot, type MobileThread } from '@muster/mobile-protocol';
import type { MobileInvite } from '@muster/mobile-protocol/wire';
import { Directory, Paths } from 'expo-file-system';
import { MobileController } from '../controller';
import { ConversationCache, type MobileCacheScope, type RecentActivity, type ReceivedMediaAction } from '../conversationCache';
import { saveHost } from '../credentials';
import type { MobileDraftAttachment } from '../model';
import { ReceivedImages } from '../receivedImages';

const mockFiles = new Map<string, Uint8Array>();
const mockDirectories = new Set<string>();
const mockKeys = new Map<string, string>();
const mockConnect = jest.fn();
let mockImageName = 0;
let mockFailMove = false;
let mockFailKeyDelete = false;
let mockBlockKeyRead: (() => Promise<void>) | undefined;
let mockBlockEncryption: (() => Promise<void>) | undefined;
let mockBlockDecryption: (() => Promise<void>) | undefined;
let mockBlockMove: (() => Promise<void>) | undefined;
let mockCannotDelete: string | undefined;

jest.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(directory: Directory | string, name?: string) {
      this.uri = typeof directory === 'string' ? directory : `${directory.uri}/${name}`;
    }
    get name() { return this.uri.split('/').at(-1)!; }
    get exists() { return mockFiles.has(this.uri); }
    get size() { return mockFiles.get(this.uri)?.length ?? 0; }
    async bytes() { return mockFiles.get(this.uri)!.slice(); }
    create() { mockFiles.set(this.uri, new Uint8Array()); }
    write(bytes: Uint8Array) { mockFiles.set(this.uri, bytes.slice()); }
    open() {
      const uri = this.uri;
      let offset = 0;
      return {
        get offset() { return offset; },
        set offset(value: number) { offset = value; },
        readBytes(length: number) {
          const bytes = mockFiles.get(uri)!.slice(offset, offset + length);
          offset += bytes.length;
          return bytes;
        },
        writeBytes(bytes: Uint8Array) {
          const previous = mockFiles.get(uri)!;
          const next = new Uint8Array(Math.max(previous.length, offset + bytes.length));
          next.set(previous);
          next.set(bytes, offset);
          mockFiles.set(uri, next);
          offset += bytes.length;
        },
        close() {},
      };
    }
    delete() {
      if (this.uri === mockCannotDelete) throw new Error('File deletion failed');
      mockFiles.delete(this.uri);
    }
    async move(destination: File) {
      this.moveSync(destination);
      await mockBlockMove?.();
    }
    moveSync(destination: File) {
      if (mockFailMove || destination.exists || !this.exists) throw new Error('Move failed');
      mockFiles.set(destination.uri, mockFiles.get(this.uri)!);
      mockFiles.delete(this.uri);
      this.uri = destination.uri;
    }
  }
  class Directory {
    readonly uri: string;
    constructor(parent: string, name: string) { this.uri = `${parent}/${name}`; }
    get exists() { return mockDirectories.has(this.uri); }
    create() { mockDirectories.add(this.uri); }
    delete() {
      this.list().forEach(file => file.delete());
      mockDirectories.delete(this.uri);
    }
    list() {
      const prefix = this.uri + '/';
      return [...mockFiles.keys()].filter(uri => uri.startsWith(prefix)).map(uri => new File(this, uri.slice(prefix.length)));
    }
  }
  return { Directory, File, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths: { document: 'file:///app/documents', cache: 'file:///app/cache' } };
});

jest.mock('../connection', () => ({
  randomHex: () => (++mockImageName).toString(16).padStart(32, '0'),
  connectMobileHost: (...args: unknown[]) => mockConnect(...args),
  MobileActionError: class extends Error {},
  MobileConnectionError: class extends Error {},
}));

jest.mock('../attachments', () => ({ attachmentDraftPreviewsAvailable: () => true }));

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
  getItemAsync: async (key: string) => {
    await mockBlockKeyRead?.();
    return mockKeys.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => { mockKeys.set(key, value); },
  deleteItemAsync: async (key: string) => {
    if (mockFailKeyDelete) throw new Error('Key removal failed');
    mockKeys.delete(key);
  }
}));

// Jest has no native Expo bridge. Use Node's AES-GCM to exercise the same
// authenticated file and key lifecycle including tamper and scope checks.
jest.mock('expo-crypto', () => {
  const crypto = jest.requireActual('node:crypto');
  const { Buffer } = jest.requireActual<typeof import('buffer')>('buffer');
  class Key {
    readonly bytes: Uint8Array;
    constructor(bytes: Uint8Array) { this.bytes = bytes; }
    static async generate() { return new Key(crypto.randomBytes(32)); }
    static async import(value: string) { return new Key(Buffer.from(value, 'hex')); }
    async encoded() { return Buffer.from(this.bytes).toString('hex'); }
  }
  return {
    AESKeySize: { AES256: 256 },
    AESEncryptionKey: Key,
    AESSealedData: { fromCombined: (bytes: Uint8Array) => bytes },
    async aesEncryptAsync(data: Uint8Array, key: Key, { additionalData }: { additionalData: Uint8Array }) {
      await mockBlockEncryption?.();
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key.bytes, nonce);
      cipher.setAAD(additionalData);
      const sealed = Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
      return { combined: async () => new Uint8Array(sealed) };
    },
    async aesDecryptAsync(sealed: Uint8Array, key: Key, { additionalData }: { additionalData: Uint8Array }) {
      await mockBlockDecryption?.();
      const cipher = crypto.createDecipheriv('aes-256-gcm', key.bytes, sealed.subarray(0, 12));
      cipher.setAAD(additionalData);
      cipher.setAuthTag(sealed.subarray(-16));
      return new Uint8Array(Buffer.concat([cipher.update(sealed.subarray(12, -16)), cipher.final()]));
    }
  };
});

const scope = (host: string, key: string): MobileCacheScope => ({ hostId: host.repeat(32), credentialId: key.repeat(32) });
const first = scope('a', '1');
const second = scope('b', '1');
const replacement = scope('a', '2');
const idFor = (scope: MobileCacheScope) => scope.hostId + scope.credentialId;
const remoteImage = { type: 'image', target: { kind: 'agent', id: 'image-thread' }, messageId: 'image-message', imageId: 'remote-png' } as const;
const remoteAvatar = { type: 'workspaceAvatar', target: remoteImage.target, imageId: 'workspace-icon' } as const;
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4v5ThPwgDABhpBUfMxB5UAAAAAElFTkSuQmCC', 'base64'));
const media = { mimeType: 'image/png', bytes: png } as const;

test('unconfirmed send identities survive a cold launch but remain scoped to the target and grant', async () => {
  const target = { kind: 'worker', id: 'send-target' } as const;
  const attempt = { fingerprint: '3'.repeat(64), id: '4'.repeat(32) };
  const cache = new ConversationCache();
  await cache.initialize([first, second, replacement]);
  await cache.writeTextSendAttempts(first, target, [attempt]);
  expect([...mockFiles.keys()].every(file => !file.includes(attempt.fingerprint))).toBe(true);
  const restarted = new ConversationCache();
  await restarted.initialize([first, second, replacement]);
  await expect(restarted.readTextSendAttempts(first, target)).resolves.toEqual([attempt]);
  await expect(restarted.readTextSendAttempts(replacement, target)).resolves.toEqual([]);
  await expect(restarted.readTextSendAttempts(first, { ...target, kind: 'agent' })).resolves.toEqual([]);
  await restarted.forgetThread(first, target);
  await expect(restarted.readTextSendAttempts(first, target)).resolves.toEqual([]);
});

test('a corrupt unconfirmed-send record refuses to open rather than silently granting a new send identity', async () => {
  const target = { kind: 'agent', id: 'damaged-send' } as const;
  const cache = new ConversationCache();
  await cache.initialize([first]);
  await cache.writeTextSendAttempts(first, target, [{ fingerprint: '1'.repeat(64), id: '2'.repeat(32) }]);
  const file = [...mockFiles.keys()].find(name => name.includes('.send-'))!;
  mockFiles.get(file)![0] ^= 1;
  await expect(cache.readTextSendAttempts(first, target)).rejects.toThrow('无法读取本机发送状态');
  expect(mockFiles.has(file)).toBe(true);
});

test('cold storage restores encrypted text drafts by exact pairing and thread, including a confirmed clear', async () => {
  const target = { kind: 'agent', id: 'draft-target' } as const;
  const worker = { ...target, kind: 'worker' } as const;
  const text = '草稿只留在这台手机。\n第二行';
  const cache = new ConversationCache();
  await cache.initialize([first, second, replacement]);
  await cache.writeDraft(first, target, text);
  await cache.writeDraft(first, worker, '同 id 的 Worker');
  await cache.writeDraft(second, target, '另一台电脑');
  expect([...mockFiles.values()].every(bytes => !Buffer.from(bytes).includes(Buffer.from(text)))).toBe(true);

  const restarted = new ConversationCache();
  await restarted.initialize([first, second, replacement]);
  await expect(restarted.readDraft(first, target)).resolves.toBe(text);
  await expect(restarted.readDraft(first, worker)).resolves.toBe('同 id 的 Worker');
  await expect(restarted.readDraft(second, target)).resolves.toBe('另一台电脑');
  await expect(restarted.readDraft(replacement, target)).resolves.toBeUndefined();

  await restarted.writeDraft(first, target, '');
  const cleared = new ConversationCache();
  await cleared.initialize([first, second]);
  await expect(cleared.readDraft(first, target)).resolves.toBeUndefined();
  await cleared.forgetThread(first, worker);
  await expect(cleared.readDraft(first, worker)).resolves.toBeUndefined();
  await expect(cleared.readDraft(second, target)).resolves.toBe('另一台电脑');
});

test('sent drafts free their quota and cannot resurrect while an old encrypted copy is stuck', async () => {
  const target = { kind: 'agent', id: 'unfinished' } as const;
  const sent = { kind: 'agent', id: 'sent' } as const;
  const cache = new ConversationCache();
  await cache.initialize([first]);
  await cache.writeDraft(first, target, '仍在编辑');
  for (let index = 0; index < 64; index++) {
    const finished = { ...sent, id: 'sent-' + index };
    await cache.writeDraft(first, finished, '要发送的消息');
    await cache.writeDraft(first, finished, '');
  }
  expect([...mockFiles.keys()].filter(file => file.includes('.draft-'))).toHaveLength(1);
  const oldRecords = new Set(mockFiles.keys());
  await cache.writeDraft(first, sent, '确认后不应恢复');
  mockCannotDelete = [...mockFiles.keys()].find(file => !oldRecords.has(file));
  expect(mockCannotDelete).toBeDefined();
  await cache.writeDraft(first, sent, '');

  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readDraft(first, sent)).resolves.toBe('');
  await expect(restarted.readDraft(first, target)).resolves.toBe('仍在编辑');
});

test('queued encrypted draft writes cannot resurrect an unavailable thread', async () => {
  const target = { kind: 'worker', id: 'removed-draft' } as const;
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  await cache.writeDraft(first, target, '已保存的详情');
  await cache.writeDraft(second, target, '保留另一台');
  let unblock!: () => void;
  let enterWrite!: () => void;
  const waiting = new Promise<void>(resolve => { enterWrite = resolve; });
  mockBlockEncryption = () => new Promise<void>(resolve => { unblock = resolve; enterWrite(); });
  const writing = expect(cache.writeDraft(first, target, '尚未完成的写入')).rejects.toThrow('草稿未能保存');
  await waiting;
  const purge = cache.forgetThread(first, target);
  unblock();
  await Promise.all([writing, purge]);
  const restarted = new ConversationCache();
  await restarted.initialize([first, second]);
  await expect(restarted.readDraft(first, target)).resolves.toBeUndefined();
  await expect(restarted.readDraft(second, target)).resolves.toBe('保留另一台');
});

function imageChunk({ imageId, offset = 0 }: { imageId: string; offset?: number }): MobilePayload {
  return { type: 'image', id: imageId, revision: 'fixture', mimeType: 'image/png', offset, size: png.length,
    data: Buffer.from(png.subarray(offset, offset + MOBILE_IMAGE_CHUNK_BYTES)).toString('base64') };
}

function conversation(id: string, title = id): MobileConversation {
  return { target: { kind: 'agent', id }, workspaceId: id, workspaceName: title, title, updatedAt: 1, phase: 'idle' };
}

function thread(id: string, content: string, count = 1): MobileThread {
  return {
    ...conversation(id), type: 'thread', canSend: true, olderThan: 5,
    messages: Array.from({ length: count }, (_, index) => ({ id: String(index), role: 'user', text: content, createdAt: index }))
  };
}

function snapshot(title: string): MobileSnapshot {
  return { type: 'snapshot', agents: [conversation('same-target', title)], conversations: [] };
}

beforeEach(() => {
  mockFiles.clear();
  mockDirectories.clear();
  mockKeys.clear();
  mockFailMove = false;
  mockFailKeyDelete = false;
  mockBlockKeyRead = undefined;
  mockBlockEncryption = undefined;
  mockBlockDecryption = undefined;
  mockBlockMove = undefined;
  mockCannotDelete = undefined;
});

const attachmentTarget = { kind: 'agent', id: 'attachment-draft' } as const;
const attachmentFiles = () => [...mockFiles.keys()].filter(uri => uri.includes('.attachments-') && uri.endsWith('.sealed'));
const attachmentPreviews = () => [...mockFiles.keys()].filter(uri => uri.startsWith(`${Paths.cache}/muster-attachment-drafts-v1/`));

function diskAttachment(id: string, filename: string, content: string): MobileDraftAttachment {
  const uri = `file:///picker/${filename}`;
  const bytes = Uint8Array.from(Buffer.from(content));
  mockFiles.set(uri, bytes);
  return { id: id.repeat(32), uri, name: filename, mimeType: 'text/plain', size: bytes.length };
}

test('recovers encrypted attachment drafts after picker and app caches disappear, scoped to the target and pairing', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second, replacement]);
  const a = diskAttachment('a', 'secret-name.txt', 'private attachment content');
  const [staged] = await cache.writeAttachmentDraft(first, attachmentTarget, [a]);
  expect(staged?.uri).toContain(`${Paths.cache}/muster-attachment-drafts-v1/`);
  expect(Buffer.from(mockFiles.get(staged!.uri)!).toString()).toBe('private attachment content');
  expect(attachmentFiles()).toHaveLength(1);
  const ciphertext = Buffer.from(mockFiles.get(attachmentFiles()[0]!)!);
  expect(ciphertext.includes(Buffer.from('private attachment content'))).toBe(false);
  expect(ciphertext.includes(Buffer.from('secret-name.txt'))).toBe(false);
  expect(attachmentFiles()[0]).not.toContain(a.name);
  mockFiles.delete(a.uri);
  mockFiles.delete(staged!.uri);

  const restarted = new ConversationCache();
  await restarted.initialize([first, second, replacement]);
  await expect(restarted.readAttachmentDraft(second, attachmentTarget)).resolves.toBeUndefined();
  await expect(restarted.readAttachmentDraft(replacement, attachmentTarget)).resolves.toBeUndefined();
  await expect(restarted.readAttachmentDraft(first, { ...attachmentTarget, kind: 'worker' })).resolves.toBeUndefined();
  await expect(restarted.readAttachmentDraft(first, attachmentTarget)).resolves.toEqual([staged]);
  expect(Buffer.from(mockFiles.get(staged!.uri)!).toString()).toBe('private attachment content');

  const b = diskAttachment('b', 'next.txt', 'next attachment');
  mockFiles.delete(staged!.uri);
  const next = await restarted.writeAttachmentDraft(first, attachmentTarget, [staged!, b]);
  expect(next[0]).toEqual(staged);
  expect(Buffer.from(mockFiles.get(staged!.uri)!).toString()).toBe('private attachment content');
  expect(attachmentFiles()).toHaveLength(1);
  await restarted.writeAttachmentDraft(first, attachmentTarget, [next[1]!]);
  expect(attachmentPreviews()).toEqual([next[1]!.uri]);
  await restarted.writeAttachmentDraft(first, attachmentTarget, []);
  expect(attachmentPreviews()).toEqual([]);
  expect(attachmentFiles()).toEqual([]);
});

test('failed attachment draft publication preserves the previous complete record and cleans up staging files', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const a = diskAttachment('a', 'prior.txt', 'first file');
  const [prior] = await cache.writeAttachmentDraft(first, attachmentTarget, [a]);
  const b = diskAttachment('b', 'replacement.txt', 'second file');
  const files = attachmentFiles();
  mockFailMove = true;
  await expect(cache.writeAttachmentDraft(first, attachmentTarget, [b])).rejects.toThrow('之前保存的附件仍保留');
  mockFailMove = false;
  expect(attachmentFiles()).toEqual(files);
  expect(attachmentPreviews()).toEqual([prior!.uri]);
  expect([...mockFiles.keys()].some(uri => uri.endsWith('.part'))).toBe(false);
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readAttachmentDraft(first, attachmentTarget)).resolves.toEqual([prior]);
});

test('a confirmed empty attachment draft cannot restore an old generation left behind by failed deletion', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  await cache.writeAttachmentDraft(first, attachmentTarget, [diskAttachment('a', 'old.txt', 'already sent')]);
  mockCannotDelete = attachmentFiles()[0];
  const old = mockCannotDelete!;
  await cache.writeAttachmentDraft(first, attachmentTarget, []);
  expect(attachmentFiles()).toContain(old);
  expect(attachmentPreviews()).toEqual([]);
  const reopened = new ConversationCache();
  await reopened.initialize([first]);
  await expect(reopened.readAttachmentDraft(first, attachmentTarget)).resolves.toBeUndefined();

  mockCannotDelete = undefined;
  const recovered = new ConversationCache();
  await recovered.initialize([first]);
  expect(attachmentFiles()).toEqual([]);
});

test('attachment limits reject an additional draft and do not evict the earlier unsent data', async () => {
  const cache = new ConversationCache(undefined, undefined, { bytes: 300, entries: 64 });
  await cache.initialize([first]);
  const a = diskAttachment('a', 'prior.txt', 'first file'.repeat(9));
  const b = diskAttachment('b', 'other.txt', 'second file'.repeat(8));
  await expect(cache.writeAttachmentDraft(first, attachmentTarget, [{ ...a, size: 16 * 1024 * 1024 + 1 }])).rejects.toThrow('16 MiB');
  await expect(cache.writeAttachmentDraft(first, attachmentTarget, [{ ...a, name: '../outside.txt' }])).rejects.toThrow('附件草稿无效');
  await expect(cache.writeAttachmentDraft(first, attachmentTarget, [{ ...a, uri: 'https://example.test/private' }])).rejects.toThrow('附件草稿无效');
  const saved = await cache.writeAttachmentDraft(first, attachmentTarget, [a]);
  const other = { kind: 'agent', id: 'other-target' } as const;
  await expect(cache.writeAttachmentDraft(first, other, [b])).rejects.toThrow('空间已满');
  await expect(cache.readAttachmentDraft(first, attachmentTarget)).resolves.toEqual(saved);
  await cache.writeAttachmentDraft(first, attachmentTarget, []);
  await expect(cache.writeAttachmentDraft(first, other, [b])).resolves.toHaveLength(1);
});

test('forgetting the target invalidates in-flight attachment saves and deletes decrypted previews', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  await cache.writeThread(first, thread(attachmentTarget.id, 'to be deleted'));
  const a = diskAttachment('a', 'incoming.txt', 'first file');
  let release!: () => void;
  let reached!: () => void;
  const encryptedFile = new Promise<void>(resolve => { reached = resolve; });
  const suspended = new Promise<void>(resolve => { release = resolve; });
  let encryptions = 0;
  mockBlockEncryption = async () => {
    if (++encryptions === 2) { reached(); await suspended; }
  };
  const saving = expect(cache.writeAttachmentDraft(first, attachmentTarget, [a])).rejects.toThrow('无法保存附件草稿');
  await encryptedFile;
  expect(attachmentPreviews()).toHaveLength(1);
  const forgetting = cache.forgetThread(first, attachmentTarget);
  expect(attachmentPreviews()).toEqual([]);
  release();
  await Promise.all([saving, forgetting]);
  expect(attachmentFiles()).toEqual([]);
  await expect(cache.readAttachmentDraft(first, attachmentTarget)).resolves.toBeUndefined();
});

test('ciphertext tampering fails closed and revocation removes the cached preview and durable draft', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const a = diskAttachment('a', 'incoming.txt', 'first file');
  await cache.writeAttachmentDraft(first, attachmentTarget, [a]);
  const key = attachmentFiles()[0]!;
  mockFiles.get(key)![mockFiles.get(key)!.length - 1]! ^= 0x80;
  await expect(cache.readAttachmentDraft(first, attachmentTarget)).rejects.toThrow('无法读取已保存的附件草稿');
  expect(attachmentFiles()).toEqual([key]);
  await cache.forget(first);
  expect(attachmentFiles()).toEqual([]);
  expect(attachmentPreviews()).toEqual([]);
  await expect(cache.readAttachmentDraft(first, attachmentTarget)).resolves.toBeUndefined();
});

test('the send acknowledgement journal accepts the bounded cleanup metadata and preserves older send identifiers', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const old = { fingerprint: 'e'.repeat(64), id: 'a'.repeat(32) };
  const cleanup = { attachmentIds: Array.from({ length: 8 }, (_, index) => index.toString(16).repeat(32)), textHash: 'b'.repeat(64) };
  const attempts = [old, ...Array.from({ length: 63 }, (_, index) => ({
    fingerprint: index.toString(16).padStart(64, '0'), id: index.toString(16).padStart(32, '0'), cleanup,
  }))];
  await cache.writeTextSendAttempts(first, attachmentTarget, attempts);
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readTextSendAttempts(first, attachmentTarget)).resolves.toEqual(attempts);
  await expect(restarted.writeTextSendAttempts(first, attachmentTarget, [{ ...old, cleanup: {
    attachmentIds: ['1'.repeat(32), '1'.repeat(32)], textHash: 'not a hash',
  } }])).rejects.toThrow('草稿已保留');
  await expect(restarted.readTextSendAttempts(first, attachmentTarget)).resolves.toEqual(attempts);
});

test('encrypts summaries and history across cold launch, isolated by both device and credential', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  const content = thread('same-target', '只应该在授权设备上显示');
  await cache.writeSnapshot(first, snapshot('私密工作区'));
  await cache.writeSnapshot(second, snapshot('其他设备'));
  await cache.writeThread(first, content);
  await cache.writeThread(second, thread('same-target', '另一台宿主的记录'));
  expect(mockKeys.size).toBe(2);
  const immediatePaths = [...mockFiles.keys()];
  await cache.writeThread(first, content);
  expect([...mockFiles.keys()]).toEqual(immediatePaths);
  for (const [path, data] of mockFiles) {
    expect(path).not.toContain('same-target');
    expect(Buffer.from(data).toString('utf8')).not.toMatch(/私密工作区|只应该在授权设备上显示|另一台宿主的记录/);
  }

  const relaunched = new ConversationCache();
  await relaunched.initialize([first, second]);
  expect(await relaunched.readSnapshot(first)).toEqual(snapshot('私密工作区'));
  expect(await relaunched.readSnapshot(second)).toEqual(snapshot('其他设备'));
  expect(await relaunched.readThread(first, content.target)).toEqual(content);
  expect((await relaunched.readThread(second, content.target))?.messages[0].text).toBe('另一台宿主的记录');
  relaunched.allow(replacement);
  expect(await relaunched.readThread(replacement, content.target)).toBeUndefined();
  expect(await relaunched.readThread(first, { kind: 'worker', id: 'same-target' })).toBeUndefined();
});

test('honors persisted least-recent use and retains the latest bounded thread messages', async () => {
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: 800, totalEntries: 5, threadEntries: 2, messages: 3 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  const one = thread('one', 'message', 6);
  const two = thread('two', 'later');
  const three = thread('three', 'newest');
  await cache.writeThread(first, one);
  await cache.writeThread(first, two);
  const latest = await cache.readThread(first, one.target);
  expect(latest?.messages.map(message => message.id)).toEqual(['3', '4', '5']);
  expect(latest?.olderThan).toBeUndefined();

  const reopened = new ConversationCache(limits);
  await reopened.initialize([first]);
  await reopened.writeThread(first, three);
  expect(await reopened.readThread(first, two.target)).toBeUndefined();
  expect(await reopened.readThread(first, one.target)).toEqual(latest);
  expect(await reopened.readThread(first, three.target)).toEqual(three);
  expect(mockFiles.size).toBe(2);
});

test('passive thread membership and reads keep the exact scope and existing disk recency', async () => {
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: 800, totalEntries: 5, threadEntries: 2, messages: 3 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first, second, replacement]);
  const old = thread('same-target', 'earliest cache');
  const newer = thread('later-target', 'later cache');
  await cache.writeSnapshot(second, snapshot('Summary with no body'));
  await cache.writeDraft(second, old.target, 'Draft with no body');
  await cache.writeThread(first, old);
  await cache.writeThread(first, newer);
  const disk = [...mockFiles.keys()];

  expect(cache.hasThread(first, old.target)).toBe(true);
  expect(cache.hasThread(first, { ...old.target, kind: 'worker' })).toBe(false);
  expect(cache.hasThread(second, old.target)).toBe(false);
  expect(cache.hasThread(replacement, old.target)).toBe(false);
  await expect(cache.readThread(first, old.target, { touch: false })).resolves.toEqual(old);
  expect([...mockFiles.keys()]).toEqual(disk);

  const restarted = new ConversationCache(limits);
  await restarted.initialize([first, second, replacement]);
  await restarted.writeThread(first, thread('newest-target', 'new cache'));
  expect(restarted.hasThread(first, old.target)).toBe(false);
  expect(restarted.hasThread(first, newer.target)).toBe(true);
});

test('invalidating a passive write during disk relocation preserves the original durable record', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const original = thread('during-move', 'saved before passive refresh');
  const update = thread('during-move', 'obsolete passive refresh');
  await cache.writeThread(first, original);
  const [savedPath] = mockFiles.keys();
  const originalBytes = mockFiles.get(savedPath!)!.slice();
  let current = true;
  let enterMove!: () => void;
  let finishMove!: () => void;
  const moved = new Promise<void>(resolve => { enterMove = resolve; });
  const paused = new Promise<void>(resolve => { finishMove = resolve; });
  mockBlockMove = () => {
    mockBlockMove = undefined;
    enterMove();
    return paused;
  };
  const writing = cache.writeThread(first, update, () => current);
  await moved;
  current = false;
  const publishedDuringMove = [...mockFiles.keys()].filter(uri => uri.endsWith('.sealed'));
  finishMove();

  await expect(writing).resolves.toBe('retry');
  expect(publishedDuringMove).toEqual([savedPath]);
  expect([...mockFiles.keys()]).toEqual([savedPath]);
  expect(mockFiles.get(savedPath!)).toEqual(originalBytes);
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readThread(first, original.target, { touch: false })).resolves.toEqual(original);
});

test('passive writes check their guard at queue admission and after encryption', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const old = thread('encrypted', 'earlier body');
  const update = thread('encrypted', 'passive replacement');
  await cache.writeThread(first, old);
  const paths = [...mockFiles.keys()];
  const blocked = jest.fn<Promise<void>, []>();
  mockBlockEncryption = blocked;
  await expect(cache.writeThread(first, update, () => false)).resolves.toBe('retry');
  expect(blocked).not.toHaveBeenCalled();

  let current = true;
  let enteredEncryption!: () => void;
  let completeEncryption!: () => void;
  const encrypting = new Promise<void>(resolve => { enteredEncryption = resolve; });
  const paused = new Promise<void>(resolve => { completeEncryption = resolve; });
  mockBlockEncryption = () => { enteredEncryption(); return paused; };
  const writing = cache.writeThread(first, update, () => current);
  await encrypting;
  current = false;
  completeEncryption();
  await expect(writing).resolves.toBe('retry');
  expect([...mockFiles.keys()]).toEqual(paths);
  await expect(cache.readThread(first, old.target, { touch: false })).resolves.toEqual(old);
});

test('a passive write can refresh a present thread but cannot restore a removed one or create an unseen one', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  const old = thread('shared-target', 'prior body');
  const update = thread('shared-target', 'newer body');
  const unseen = thread('unseen-target', 'only known from a summary');
  await cache.writeThread(first, old);
  await cache.writeThread(second, old);
  await expect(cache.writeThread(first, update, () => true)).resolves.toBe('committed');
  await expect(cache.readThread(first, old.target, { touch: false })).resolves.toEqual(update);
  const removal = cache.forgetThread(first, old.target);
  expect(cache.hasThread(first, old.target)).toBe(false);
  const pending = cache.writeThread(first, update, () => true);
  await removal;
  await expect(pending).resolves.toBe('retry');
  await expect(cache.writeThread(first, unseen, () => true)).resolves.toBe('retry');
  expect(cache.hasThread(first, old.target)).toBe(false);
  expect(cache.hasThread(first, unseen.target)).toBe(false);
  await expect(cache.readThread(second, old.target, { touch: false })).resolves.toEqual(old);
  await expect(cache.writeThread(first, update)).resolves.toBe('committed');
  expect(cache.hasThread(first, old.target)).toBe(true);
});

test('passive replacement preserves the cache on both an intentional size skip and a disk error', async () => {
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: 900, totalEntries: 5, threadEntries: 2, messages: 10 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  const original = thread('passive-write-retry', 'existing body');
  await cache.writeThread(first, original);
  const paths = [...mockFiles.keys()];

  await expect(cache.writeThread(first, thread(original.target.id, '大'.repeat(1_024)), () => true)).resolves.toBe('skipped');
  mockFailMove = true;
  await expect(cache.writeThread(first, thread(original.target.id, 'newer reply'), () => true)).resolves.toBe('retry');
  expect([...mockFiles.keys()]).toEqual(paths);
  await expect(cache.readThread(first, original.target, { touch: false })).resolves.toEqual(original);
});

test('a queued passive update does not override a newer record from an earlier foreground write', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const old = thread('queued-passive', 'previous body');
  const fresh = thread('queued-passive', 'foreground body');
  await cache.writeThread(first, old);
  let markStarted!: () => void;
  let resumeForeground!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const paused = new Promise<void>(resolve => { resumeForeground = resolve; });
  mockBlockEncryption = () => { markStarted(); return paused; };
  const foreground = cache.writeThread(first, fresh);
  await started;
  const passive = cache.writeThread(first, thread(old.target.id, 'older passive copy'), () => true);
  resumeForeground();

  await expect(foreground).resolves.toBe('committed');
  await expect(passive).resolves.toBe('retry');
  await expect(cache.readThread(first, old.target, { touch: false })).resolves.toEqual(fresh);
});

test('guarded first transcript commits encrypted data for only its exact scope and restores after restart', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second, replacement]);
  const body = thread('new-worker', 'first reply while the screen was off');
  expect(cache.hasThread(first, body.target)).toBe(false);
  await expect(cache.writeThread(first, body, () => true)).resolves.toBe('retry');
  await expect(cache.createThreadIfAbsent(first, body, () => true)).resolves.toBe('committed');
  expect([...mockFiles.keys()]).toHaveLength(1);
  expect([...mockFiles.keys()][0]).toMatch(/\.sealed$/);
  expect(Buffer.from([...mockFiles.values()][0]!).includes(Buffer.from(body.messages[0]!.text))).toBe(false);

  const restarted = new ConversationCache();
  await restarted.initialize([first, second, replacement]);
  await expect(restarted.readThread(first, body.target, { touch: false })).resolves.toEqual(body);
  await expect(restarted.readThread(second, body.target)).resolves.toBeUndefined();
  await expect(restarted.readThread(replacement, body.target)).resolves.toBeUndefined();
  await expect(restarted.readThread(first, { ...body.target, kind: 'worker' })).resolves.toBeUndefined();
});

test('stopping a guarded first transcript during relocation never exposes a cold-restorable record', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const body = thread('new-while-locked', 'not safe to publish after stop');
  let current = true;
  let markMoved!: () => void;
  let resumeMove!: () => void;
  const moved = new Promise<void>(resolve => { markMoved = resolve; });
  const paused = new Promise<void>(resolve => { resumeMove = resolve; });
  mockBlockMove = () => {
    mockBlockMove = undefined;
    markMoved();
    return paused;
  };
  const pending = cache.createThreadIfAbsent(first, body, () => current);
  await moved;
  current = false;
  const publishedDuringMove = [...mockFiles.keys()].filter(path => path.endsWith('.sealed'));
  resumeMove();
  await expect(pending).resolves.toBe('retry');
  expect(publishedDuringMove).toEqual([]);
  expect(mockFiles.size).toBe(0);
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readThread(first, body.target)).resolves.toBeUndefined();
});

test('revoking a scope while its first transcript waits for a key cannot write under a new generation', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  const body = thread('new-while-revoked', 'obsolete body');
  let markKeyRead!: () => void;
  let resumeKeyRead!: () => void;
  const read = new Promise<void>(resolve => { markKeyRead = resolve; });
  const paused = new Promise<void>(resolve => { resumeKeyRead = resolve; });
  mockBlockKeyRead = () => { markKeyRead(); return paused; };
  const pending = cache.createThreadIfAbsent(first, body, () => true);
  await read;
  const revocation = cache.forget(first);
  cache.allow(first);
  resumeKeyRead();
  await expect(pending).resolves.toBe('retry');
  await revocation;
  expect(mockKeys.size).toBe(0);
  expect(mockFiles.size).toBe(0);
  const restarted = new ConversationCache();
  await restarted.initialize([first, second]);
  await expect(restarted.readThread(first, body.target)).resolves.toBeUndefined();
});

test('guarded first transcript loses to a queued foreground save and cannot overwrite it', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const body = thread('new-after-opened', 'more recent from foreground');
  const passive = thread(body.target.id, 'older reply fetched when locked');
  const foreground = cache.writeThread(first, body);
  const firstCreate = cache.createThreadIfAbsent(first, passive, () => true);
  await expect(foreground).resolves.toBe('committed');
  await expect(firstCreate).resolves.toBe('retry');
  await expect(cache.createThreadIfAbsent(first, passive, () => true)).resolves.toBe('retry');
  await expect(cache.readThread(first, body.target, { touch: false })).resolves.toEqual(body);
});

test('guarded first transcript cannot resurrect an absent target queued for removal', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const body = thread('new-then-removed', 'not accessible anymore');
  await cache.writeDraft(first, body.target, 'draft known without a saved transcript');
  const forgetting = cache.forgetThread(first, body.target);
  const pending = cache.createThreadIfAbsent(first, body, () => true);
  await forgetting;
  await expect(pending).resolves.toBe('retry');
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(restarted.readThread(first, body.target)).resolves.toBeUndefined();
});

test('a body too large for an empty cache record cannot erase durable history', async () => {
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: 900, totalEntries: 5, threadEntries: 2, messages: 10 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  const original = thread('long', 'previous readable body', 4);
  await cache.writeThread(first, original);
  const large = { id: 'large', role: 'assistant' as const, text: '大'.repeat(1_024), createdAt: 5 };
  await expect(cache.writeThread(first, { ...original, messages: [...original.messages, large] })).resolves.toBe('skipped');

  const reopened = new ConversationCache(limits);
  await reopened.initialize([first]);
  expect(await reopened.readThread(first, original.target)).toEqual(original);
  const cleared = { ...original, messages: [], olderThan: undefined };
  await reopened.writeThread(first, cleared);
  expect(await reopened.readThread(first, original.target)).toEqual(cleared);
});

test('a nonterminal empty page cannot overwrite a durable transcript, but a complete empty thread can', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const original = { ...thread('visible', 'readable history', 8), olderThan: 24 };
  await cache.writeThread(first, original);
  await expect(cache.writeThread(first, { ...original, messages: [], olderThan: 120 })).resolves.toBe('skipped');

  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  expect(await restarted.readThread(first, original.target)).toEqual(original);
  const cleared = { ...original, messages: [], olderThan: undefined };
  await restarted.writeThread(first, cleared);
  expect(await restarted.readThread(first, original.target)).toEqual(cleared);
});

test.each([false, true])('retries a failed thread commit during unchanged polls and reads it offline after restart (revisions: %s)', async revisions => {
  const old = thread('write-retry', 'previously saved reply');
  const current = thread('write-retry', 'reply displayed during the failed write');
  const device: MobileInvite = {
    host: { id: first.hostId, name: 'Fixture computer', platform: 'darwin' }, credentialId: first.credentialId,
    secret: '3'.repeat(64), endpoints: ['https://signals.example.test/mobile/v1/connect'],
  };
  const ref = { hostId: first.hostId, ...old.target };
  const summary: MobileSnapshot = { type: 'snapshot', agents: [conversation(old.target.id)], conversations: [] };
  await saveHost(device);
  const disk = new ConversationCache();
  await disk.initialize([first]);
  await disk.writeSnapshot(first, summary);
  await disk.writeThread(first, old);

  const revision = '4'.repeat(64);
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type !== 'thread') return summary;
    if (action.revision === revision) return { type: 'threadUnchanged', revision };
    return revisions ? { ...current, revision } : current;
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), supportsThreadRevisions: revisions, request },
    host: device.host, endpoint: device.endpoints[0] });
  const running = new MobileController();
  jest.useFakeTimers();
  try {
    await running.start();
    running.setForeground(true);
    mockFailMove = true;
    await running.getSnapshot().openThread(ref);
    await jest.advanceTimersByTimeAsync(0);
    expect(running.getSnapshot().thread?.data?.messages).toEqual(current.messages);

    mockFailMove = false;
    await jest.advanceTimersByTimeAsync(6_500);
    const reads = request.mock.calls.flatMap(([action]) => action.type === 'thread' ? [action.revision] : []);
    expect(reads.length).toBeGreaterThan(1);
    expect(reads[0]).toBeUndefined();
    expect(reads.slice(1).every(value => value === (revisions ? revision : undefined))).toBe(true);
    running.setForeground(false);
    running.updateNetworkRoute(null);

    const restarted = new MobileController();
    restarted.updateNetworkRoute(null);
    mockConnect.mockClear();
    await restarted.start();
    await restarted.getSnapshot().openThread(ref);
    expect(restarted.getSnapshot().thread?.data?.messages).toEqual(current.messages);
    expect(mockConnect).not.toHaveBeenCalled();
  } finally {
    running.setForeground(false);
    mockFailMove = false;
    mockConnect.mockReset();
    jest.useRealTimers();
  }
});

test('a byte-clipped thread retains the nearest valid checkpoint without using the discarded prefix cursor', async () => {
  const original = thread('long', '长正文'.repeat(16), 6);
  const checkpoint = [original.messages[4]!.id, 43] as const;
  const base = { ...original, olderThan: 43, messages: original.messages.slice(-3), historyCheckpoints: [checkpoint] };
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: Buffer.byteLength(JSON.stringify(base)) + 50,
    totalEntries: 5, threadEntries: 2, messages: 120 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  await cache.writeThread(first, { ...original, historyCheckpoints: [[original.messages[0]!.id, 5], checkpoint] });
  const reopened = new ConversationCache(limits);
  await reopened.initialize([first]);
  expect(await reopened.readThread(first, original.target)).toEqual(base);
});

test('a forgotten thread cannot finish an in-flight read or reappear after process death before cleanup', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  const removed = thread('removed', 'conversation deleted on the desktop');
  const sameTargetOtherDevice = thread('removed', 'same target on another computer');
  const retained = thread('retained', 'same computer');
  await cache.writeThread(first, removed);
  mockCannotDelete = [...mockFiles.keys()][0];
  await cache.writeThread(first, retained);
  await cache.writeThread(second, sameTargetOtherDevice);

  let markReading!: () => void;
  let resumeReading!: () => void;
  const reading = new Promise<void>(resolve => { markReading = resolve; });
  const blocked = new Promise<void>(resolve => { resumeReading = resolve; });
  mockBlockDecryption = () => { markReading(); return blocked; };
  const oldRead = cache.readThread(first, removed.target);
  await reading;
  const forgetting = cache.forgetThread(first, removed.target);
  // The original JavaScript runtime has not reached its queued removal yet.
  const relaunched = new ConversationCache();
  await relaunched.initialize([first, second]);
  expect([...mockFiles.keys()].filter(path => path.endsWith('.removed'))).toHaveLength(1);
  expect(await relaunched.readThread(first, removed.target)).toBeUndefined();
  resumeReading();
  await forgetting;
  expect(await oldRead).toBeUndefined();
  expect(await relaunched.readThread(first, retained.target)).toEqual(retained);
  expect(await relaunched.readThread(second, removed.target)).toEqual(sameTargetOtherDevice);

  mockCannotDelete = undefined;
  const authenticated = thread('removed', 'authenticated thread recreated on desktop');
  await relaunched.writeThread(first, authenticated);
  const reopenedAgain = new ConversationCache();
  await reopenedAgain.initialize([first, second]);
  expect(await reopenedAgain.readThread(first, removed.target)).toEqual(authenticated);
  expect([...mockFiles.keys()].some(path => path.endsWith('.removed'))).toBe(false);
});

test('only a fresh write can restore a thread invalidated while encryption was in flight', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const old = thread('one', 'prior version');
  const stale = thread('one', 'response started before desktop deletion');
  await cache.writeThread(first, old);
  let markWriting!: () => void;
  let resumeWriting!: () => void;
  const writing = new Promise<void>(resolve => { markWriting = resolve; });
  const blocked = new Promise<void>(resolve => { resumeWriting = resolve; });
  mockBlockEncryption = () => { markWriting(); return blocked; };
  const inFlight = cache.writeThread(first, stale);
  await writing;
  const forgetting = cache.forgetThread(first, old.target);
  const removed = cache.readThread(first, old.target);
  const authenticated = thread('one', 'fresh authenticated version');
  const writingFresh = cache.writeThread(first, authenticated);
  resumeWriting();
  await Promise.all([inFlight, forgetting, writingFresh]);
  expect(await removed).toBeUndefined();
  expect(await cache.readThread(first, old.target)).toEqual(authenticated);
  expect(mockFiles.size).toBe(1);
});

test('rejects tampering and moving a sealed conversation to a different target', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const original = thread('actual', 'sensitive plaintext');
  await cache.writeThread(first, original);
  const [[path, encrypted]] = [...mockFiles];
  const forgedTarget = { kind: 'agent', id: 'forged' } as const;
  const forgedKey = Buffer.from(sha256(Buffer.from(JSON.stringify([forgedTarget.kind, forgedTarget.id])))).toString('hex');
  mockFiles.set(path.replace(/\.[a-f\d]{64}\./, `.${forgedKey}.`), encrypted.slice());
  encrypted[encrypted.length - 1] ^= 1;

  const relaunched = new ConversationCache();
  await relaunched.initialize([first]);
  expect(await relaunched.readThread(first, original.target)).toBeUndefined();
  expect(await relaunched.readThread(first, forgedTarget)).toBeUndefined();
  expect(mockFiles.size).toBe(0);
});

test('invalidates an in-flight store on removal, erases the key and preserves a separately paired computer', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  await cache.writeSnapshot(first, snapshot('before removal'));
  await cache.writeSnapshot(second, snapshot('other device'));
  await cache.writeRecentDismissals(first, [[JSON.stringify(['agent', 'target']), 1]]);
  let began!: () => void;
  let resume!: () => void;
  const entered = new Promise<void>(resolve => { began = resolve; });
  const suspended = new Promise<void>(resolve => { resume = resolve; });
  mockBlockEncryption = () => { began(); return suspended; };
  const saving = cache.writeSnapshot(first, snapshot('queued before removal'));
  await entered;
  mockFailKeyDelete = true;
  const removing = cache.forget(first);
  resume();
  await Promise.all([saving, removing]);
  expect(await cache.readSnapshot(first)).toBeUndefined();
  expect(await cache.readRecentDismissals(first)).toBeUndefined();
  expect(await cache.readSnapshot(second)).toEqual(snapshot('other device'));
  expect([...mockFiles.keys()].some(path => path.includes(idFor(first)))).toBe(false);
  expect([...mockKeys.entries()].find(([key]) => key.endsWith(idFor(first)))?.[1]).toBe('revoked');
  await expect(cache.writeRecentDismissals(first, [])).rejects.toThrow('无法保存最近对话设置');
});

test('keeps prior ciphertext through a failed commit and discards orphaned credentials at startup', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  await cache.writeSnapshot(first, snapshot('persisted'));
  await cache.writeSnapshot(second, snapshot('preserved'));
  mockFailMove = true;
  await cache.writeSnapshot(first, snapshot('failed rename'));
  expect([...mockFiles.keys()].some(path => path.endsWith('.part'))).toBe(false);
  mockFailMove = false;
  expect(await cache.readSnapshot(first)).toEqual(snapshot('persisted'));
  const relaunched = new ConversationCache();
  await relaunched.initialize([replacement, second]);
  expect(await relaunched.readSnapshot(replacement)).toBeUndefined();
  expect(await relaunched.readSnapshot(second)).toEqual(snapshot('preserved'));
  expect([...mockFiles.keys()].some(path => path.includes(idFor(first)))).toBe(false);
  expect([...mockKeys.keys()].some(key => key.endsWith(idFor(first)))).toBe(false);
});

test('keeps snapshot and recents observations on bounded records across a failed snapshot commit', async () => {
  const newest = { ...conversation('latest', '旧摘要'), updatedAt: 2 };
  const older = { ...conversation('earlier', '更旧的摘要'), updatedAt: 1 };
  const bounded = { ...snapshot('unused'), agents: [newest], observation: 7 };
  const limits = { totalBytes: 4_000, snapshotBytes: Buffer.byteLength(JSON.stringify(bounded)) + 1,
    threadBytes: 800, totalEntries: 4, threadEntries: 1, messages: 5 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  await cache.writeSnapshot(first, { ...bounded, agents: [older, newest] });
  mockFailMove = true;
  await cache.writeSnapshot(first, { ...bounded, agents: [{ ...newest, title: '新摘要' }], observation: 8 });
  mockFailMove = false;
  const key = JSON.stringify(['agent', newest.target.id]);
  const recents = { entries: [[key, newest.updatedAt]] as const, pinned: [key], observation: 8,
    emptyTargets: [JSON.stringify(['worker', 'previously-empty'])],
    activity: [[key, newest.updatedAt, '后来已读并关闭的回复', false]] as const };
  await cache.writeRecentState(first, recents);

  const restarted = new ConversationCache(limits);
  await restarted.initialize([first]);
  expect(await restarted.readSnapshot(first)).toEqual(bounded);
  expect(await restarted.readRecentState(first)).toMatchObject(recents);
});

test('stores bounded recents preferences separately from cache eviction and rejects failed updates', async () => {
  const limits = { totalBytes: 4_000, snapshotBytes: 1_000, threadBytes: 800, totalEntries: 1, threadEntries: 1, messages: 5 };
  const cache = new ConversationCache(limits);
  await cache.initialize([first]);
  const entries = Array.from({ length: 265 }, (_, i) => [JSON.stringify(['agent', `target-${i}`]), i] as const);
  await cache.writeRecentDismissals(first, entries);
  await cache.writeSnapshot(first, snapshot('test cache budget'));
  await cache.writeThread(first, thread('one', 'latest one'));
  await cache.writeThread(first, thread('two', 'latest two'));
  mockFailMove = true;
  await expect(cache.writeRecentDismissals(first, [])).rejects.toThrow('无法保存最近对话设置');
  mockFailMove = false;

  const relaunched = new ConversationCache(limits);
  await relaunched.initialize([first]);
  expect(await relaunched.readSnapshot(first)).toBeUndefined();
  expect(await relaunched.readRecentDismissals(first)).toEqual(entries.slice(-256));
  expect(mockFiles.size).toBe(2);
});

test('drops the oldest optional empty targets before recents exceed their existing byte budget', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const visible = Array.from({ length: 256 }, (_, i) => JSON.stringify(['agent', `${'a'.repeat(100)}-${i}`]));
  const emptyTargets = Array.from({ length: 256 }, (_, i) => JSON.stringify(['agent', `${'b'.repeat(100)}-${i}`]));
  const state = { entries: [[visible[0]!, 1]] as const, pinned: [visible[1]!], observation: 10,
    activity: visible.map(key => [key, 1, '你'.repeat(280), false] as const) };
  await cache.writeRecentState(first, state);
  await expect(cache.writeRecentState(first, { ...state, emptyTargets })).resolves.toBeUndefined();
  const restored = await cache.readRecentState(first);
  expect(restored).toMatchObject(state);
  expect(restored?.emptyTargets?.length).toBeLessThan(emptyTargets.length);
  expect(restored?.emptyTargets).toEqual(emptyTargets.slice(-(restored?.emptyTargets?.length ?? 0)));
});

test('retains marked unread activity and legacy rows in the encrypted recents record', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const known = JSON.stringify(['worker', 'known-unread']);
  const legacyUnread = JSON.stringify(['worker', 'legacy-unread']);
  const legacyRead = JSON.stringify(['agent', 'legacy-read']);
  const state = { entries: [[legacyRead, 1]] as const, pinned: [known], activity: [
    [known, 3, '新回复', true, true], [legacyUnread, 2, '旧未读', true], [legacyRead, 1, '已读', false],
  ] as const };
  await cache.writeRecentState(first, state);
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  expect(await restarted.readRecentState(first)).toMatchObject(state);

  for (const invalid of [
    [known, 3, '新回复', false, true],
    [known, 3, '新回复', true, false],
    [known, 3, '新回复', true, true, true],
  ]) {
    await expect(restarted.writeRecentState(first, { ...state, activity: [invalid as unknown as RecentActivity] }))
      .rejects.toThrow('无法保存最近对话设置');
  }
  expect(await restarted.readRecentState(first)).toMatchObject(state);
});

test('near-cap recents drop only the oldest optional unread markers and preserve the original activity', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  const visible = Array.from({ length: 256 }, (_, i) => JSON.stringify(['agent', `${'a'.repeat(145)}-${i}`]));
  const activity = visible.map((key, i) => [key, 256 - i, '你'.repeat(280), true] as const);
  const base = { entries: [[visible[0]!, 1]] as const, pinned: [visible[1]!], activity, observation: 10 };
  const marked = activity.map(row => [...row, true] as const);
  const overflow = Buffer.byteLength(JSON.stringify({ type: 'recents', ...base, activity: marked })) - 256 * 1024;
  const drop = Math.ceil(overflow / ',true'.length);
  expect(drop).toBeGreaterThan(0);
  expect(drop).toBeLessThan(activity.length);
  await cache.writeRecentState(first, base);
  await cache.writeRecentState(first, { ...base, activity: marked, emptyTargets: [JSON.stringify(['worker', 'known-empty'])] });

  const reopened = new ConversationCache();
  await reopened.initialize([first]);
  expect(await reopened.readRecentState(first)).toEqual({
    type: 'recents',
    ...base,
    activity: [...marked.slice(0, -drop), ...activity.slice(-drop)],
  });
});

test('restores received images and avatars offline after the system clears temporary previews', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  const images = new ReceivedImages(cache);
  const request = jest.fn(async (action: ReceivedMediaAction) => imageChunk(action));
  const onlineImage = await images.load(first, remoteImage, request);
  const onlineAvatar = await images.load(first, remoteAvatar, request);
  const previews = new Directory(Paths.cache, 'muster-received-images');
  const records = new Directory(Paths.document, 'muster-offline-v1');
  expect(onlineImage.startsWith(`${previews.uri}/`)).toBe(true);
  expect(onlineAvatar.startsWith(`${previews.uri}/`)).toBe(true);
  const durable = [...mockFiles.entries()].filter(([uri]) => uri.endsWith('.sealed'));
  expect(durable).toHaveLength(2);
  for (const [uri, encrypted] of durable) {
    expect(uri.startsWith(`${records.uri}/`)).toBe(true);
    expect(uri).not.toMatch(/image-thread|image-message|remote-png|workspace-icon/);
    expect(Buffer.from(encrypted).includes(Buffer.from(png))).toBe(false);
  }

  previews.delete();
  expect([...mockFiles.keys()]).toEqual(durable.map(([uri]) => uri));
  const rebuilt = await images.load(first, remoteImage);
  expect(rebuilt).not.toBe(onlineImage);
  expect(previews.exists).toBe(true);
  expect(mockFiles.get(rebuilt)).toEqual(png);
  previews.delete();

  const reopenedCache = new ConversationCache();
  await reopenedCache.initialize([first, second, replacement]);
  const offline = new ReceivedImages(reopenedCache);
  expect(previews.exists).toBe(false);
  await expect(offline.load(second, remoteImage)).rejects.toThrow('电脑离线');
  await expect(offline.load(replacement, remoteAvatar)).rejects.toThrow('电脑离线');
  const restored = await offline.load(first, remoteImage);
  const restoredAvatar = await offline.load(first, remoteAvatar);
  expect(restored.startsWith(`${previews.uri}/`)).toBe(true);
  expect(restoredAvatar.startsWith(`${previews.uri}/`)).toBe(true);
  expect(mockFiles.get(restored)).toEqual(png);
  expect(mockFiles.get(restoredAvatar)).toEqual(png);
  expect(request).toHaveBeenCalledTimes(2);
});

test('passively prefetched image bytes remain encrypted until its exact pairing reopens the viewer', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second, replacement]);
  await cache.writeThread(first, thread(remoteImage.target.id, 'previously read body'));
  const images = new ReceivedImages(cache);
  const request = jest.fn(async (action: ReceivedMediaAction) => ({ ...imageChunk(action), revision: 'a'.repeat(32) }) as MobilePayload);
  const budget = { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES };
  await expect(images.prefetch(first, remoteImage, request, new AbortController().signal, () => true, budget)).resolves.toBe(true);
  expect(budget.remainingBytes).toBe(MOBILE_IMAGE_CHUNK_BYTES - png.length);
  const previews = new Directory(Paths.cache, 'muster-received-images');
  expect(previews.exists).toBe(false);
  const entry = [...mockFiles.entries()].find(([path]) => path.includes('.image-'))!;
  expect(entry[0]).toMatch(/\.sealed$/);
  expect(Buffer.from(entry[1]).includes(Buffer.from(png))).toBe(false);
  await expect(images.prefetch(first, remoteImage, request, new AbortController().signal, () => true, budget)).resolves.toBe(true);
  expect(request).toHaveBeenCalledTimes(1);

  const reopened = new ConversationCache();
  await reopened.initialize([first, second, replacement]);
  const offline = new ReceivedImages(reopened);
  await expect(offline.load(second, remoteImage)).rejects.toThrow('电脑离线');
  await expect(offline.load(replacement, remoteImage)).rejects.toThrow('电脑离线');
  expect(previews.exists).toBe(false);
  const restored = await offline.load(first, remoteImage);
  expect(mockFiles.get(restored)).toEqual(png);
});

test('aborting passive image storage during disk relocation leaves nothing restorable offline', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  await cache.writeThread(first, thread(remoteImage.target.id, 'read body'));
  const original = [...mockFiles.keys()];
  const images = new ReceivedImages(cache);
  const lease = new AbortController();
  let markMoved!: () => void;
  let resumeMove!: () => void;
  const moved = new Promise<void>(resolve => { markMoved = resolve; });
  const paused = new Promise<void>(resolve => { resumeMove = resolve; });
  mockBlockMove = () => {
    mockBlockMove = undefined;
    markMoved();
    return paused;
  };
  const request = async (action: ReceivedMediaAction) => ({ ...imageChunk(action), revision: 'a'.repeat(32) }) as MobilePayload;
  const pending = images.prefetch(first, remoteImage, request, lease.signal, () => true, { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES });
  await moved;
  lease.abort();
  const visibleDuringMove = [...mockFiles.keys()].filter(path => path.endsWith('.sealed'));
  resumeMove();
  await expect(pending).resolves.toBe(false);
  expect(visibleDuringMove).toEqual(original);
  expect([...mockFiles.keys()]).toEqual(original);

  const reopened = new ConversationCache();
  await reopened.initialize([first]);
  await expect(new ReceivedImages(reopened).load(first, remoteImage)).rejects.toThrow('电脑离线');
});

test('an uncommitted image remains a temporary online preview and cannot appear after restart', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first]);
  mockFailMove = true;
  const uri = await new ReceivedImages(cache).load(first, remoteImage, async action => imageChunk(action));
  expect(mockFiles.get(uri)).toEqual(png);
  expect([...mockFiles.keys()]).toEqual([uri]);
  mockFailMove = false;
  const restarted = new ConversationCache();
  await restarted.initialize([first]);
  await expect(new ReceivedImages(restarted).load(first, remoteImage)).rejects.toThrow('电脑离线');
  expect(mockFiles.size).toBe(0);
});

test('bounds media independently of text and evicts the least recently accessed media on restart', async () => {
  const limits = { bytes: (png.length + 29) * 2, entries: 2 };
  const firstCache = new ConversationCache(undefined, limits);
  await firstCache.initialize([first]);
  const host = snapshot('desktop');
  const secondImage = { ...remoteImage, messageId: 'second-message' };
  await firstCache.writeSnapshot(first, host);
  await firstCache.writeMedia(first, remoteImage, media);
  await firstCache.writeMedia(first, secondImage, media);
  expect(await firstCache.readMedia(first, remoteImage)).toEqual(media);
  const restarted = new ConversationCache(undefined, limits);
  await restarted.initialize([first]);
  await restarted.writeMedia(first, remoteAvatar, media);
  expect(await restarted.readMedia(first, secondImage)).toBeUndefined();
  expect(await restarted.readMedia(first, remoteImage)).toEqual(media);
  expect(await restarted.readMedia(first, remoteAvatar)).toEqual(media);
  expect(await restarted.readSnapshot(first)).toEqual(host);
  expect(mockFiles.size).toBe(3);
});

test('detects durable message media only under its current saved thread and pairing', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  await cache.writeMedia(first, remoteImage, media);
  expect(cache.hasMedia(first, remoteImage)).toBe(false);
  await cache.writeThread(first, thread(remoteImage.target.id, '已缓存正文'));
  expect(cache.hasMedia(first, remoteImage)).toBe(true);
  expect(cache.hasMedia(second, remoteImage)).toBe(false);
  expect(cache.hasMedia(first, { ...remoteImage, imageId: 'other-image' })).toBe(false);

  const reopened = new ConversationCache();
  await reopened.initialize([first, second]);
  expect(reopened.hasMedia(first, remoteImage)).toBe(true);
  const forgetting = reopened.forgetThread(first, remoteImage.target);
  expect(reopened.hasMedia(first, remoteImage)).toBe(false);
  await forgetting;
});

test('a durable thread tombstone hides unfinished or undeletable media but preserves workspace and device boundaries', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, second]);
  await cache.writeMedia(first, remoteImage, media);
  mockCannotDelete = [...mockFiles.keys()][0];
  const otherThread = { ...remoteImage, target: { kind: 'worker', id: remoteImage.target.id } } as const;
  await cache.writeMedia(first, remoteAvatar, media);
  await cache.writeMedia(first, otherThread, media);
  await cache.writeMedia(second, remoteImage, media);

  let markWriting!: () => void;
  let resumeWriting!: () => void;
  const writing = new Promise<void>(resolve => { markWriting = resolve; });
  const blocked = new Promise<void>(resolve => { resumeWriting = resolve; });
  mockBlockEncryption = () => { markWriting(); return blocked; };
  const incomplete = { ...remoteImage, imageId: 'in-flight' };
  const oldWrite = cache.writeMedia(first, incomplete, media);
  await writing;
  const forgetting = cache.forgetThread(first, remoteImage.target);
  const reopened = new ConversationCache();
  await reopened.initialize([first, second]);
  expect(await reopened.readMedia(first, remoteImage)).toBeUndefined();
  resumeWriting();
  await Promise.all([forgetting, oldWrite]);
  expect(await reopened.readMedia(first, incomplete)).toBeUndefined();
  expect(await reopened.readMedia(first, remoteAvatar)).toEqual(media);
  expect(await reopened.readMedia(first, otherThread)).toEqual(media);
  expect(await reopened.readMedia(second, remoteImage)).toEqual(media);

  mockCannotDelete = undefined;
  await reopened.forget(first);
  const afterRevoke = new ConversationCache();
  await afterRevoke.initialize([replacement, second]);
  expect(await afterRevoke.readMedia(first, remoteAvatar)).toBeUndefined();
  expect(await afterRevoke.readMedia(second, remoteImage)).toEqual(media);
  expect([...mockFiles.keys()].some(path => path.includes(idFor(first)))).toBe(false);
});

test('draft indicators use only the scoped index, even after a restart and when empty records remain', async () => {
  const cache = new ConversationCache();
  await cache.initialize([first, replacement]);
  await cache.writeDraft(first, attachmentTarget, '我还没写完');
  const [file] = await cache.writeAttachmentDraft(first, attachmentTarget, [diskAttachment('a', 'notes.txt', 'private')]);
  mockFiles.delete(file!.uri);
  const restart = new ConversationCache();
  await restart.initialize([first, replacement]);
  expect(restart.draftStatus(first, attachmentTarget)).toEqual({ text: true, attachments: true });
  expect(restart.draftStatus(replacement, attachmentTarget)).toEqual({ text: false, attachments: false });
  expect(mockFiles.has(file!.uri)).toBe(false);
  await restart.writeAttachmentDraft(first, attachmentTarget, []);
  await restart.writeDraft(first, attachmentTarget, '');
  expect(restart.draftStatus(first, attachmentTarget)).toEqual({ text: false, attachments: false });
});
