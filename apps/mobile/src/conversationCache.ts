import { sha256 } from '@noble/hashes/sha2.js';
import { Buffer } from 'buffer';
import { aesDecryptAsync, aesEncryptAsync, AESEncryptionKey, AESKeySize, AESSealedData } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { MOBILE_ATTACHMENT_MAX_FILES, MOBILE_IMAGE_MAX_BYTES, type MobileAction, type MobileConversation, type MobileMessage, type MobileSnapshot, type MobileTarget, type MobileThread } from '@muster/mobile-protocol';
import { MOBILE_CREDENTIAL_ID } from '@muster/mobile-protocol/wire';
import { t } from './i18n';
import { ATTACHMENT_DRAFT_MAX_BYTES, EMPTY_ATTACHMENT_DRAFT_BYTES, openAttachmentDraft, prepareAttachmentDraft,
  readAttachmentSource, writeAttachmentRecord } from './attachmentDraftStorage';
import { MOBILE_DRAFT_TEXT_LIMIT, type MobileDraftAttachment } from './model';

export interface MobileCacheScope {
  hostId: string;
  credentialId: string;
}

const DIRECTORY = 'muster-offline-v1';
const ATTACHMENT_PREVIEW_DIRECTORY = 'muster-attachment-drafts-v1';
const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'com.muster.mobile.offline-cache',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
};
const scopeId = ({ hostId, credentialId }: MobileCacheScope): string | undefined =>
  /^[a-f\d]{32}$/.test(hostId) && /^[a-f\d]{32}$/.test(credentialId) ? hostId + credentialId : undefined;
const secureKey = (scope: string) => 'muster.mobile.offline.v1.' + scope;
const digest = (bytes: Uint8Array) => Buffer.from(sha256(bytes)).toString('hex');
const threadKey = (target: MobileTarget) => digest(Buffer.from(JSON.stringify([target.kind, target.id])));
const aad = (scope: string, key: string) => Uint8Array.from(Buffer.from(`${DIRECTORY}:${scope}:${key}`));
const RECORD = /^([a-f\d]{64})\.(snapshot|recents|(?:(?:draft|send|attachments)-)?[a-f\d]{64}|(?:image|avatar)-[a-f\d]{64}-[a-f\d]{64})\.(\d{1,16})\.(\d{1,8})\.sealed$/;
const THREAD_MARKER = /^([a-f\d]{64}\.[a-f\d]{64})\.removed$/;
const KEY_DATA = /^[a-f\d]{64}$/;
const AES_OVERHEAD = 28;
const RECENT_KEYS = 256;
const RECENTS_PER_SCOPE_BYTES = 256 * 1024;
const RECENTS_TOTAL_BYTES = 4 * 1024 * 1024;
const DRAFT_RECORD_BYTES = 80 * 1024;
const DRAFT_TOTAL_BYTES = 4 * 1024 * 1024;
const DRAFT_ENTRIES = 64;
const EMPTY_DRAFT_BYTES = Buffer.byteLength(JSON.stringify({ type: 'draft', text: '' })) + AES_OVERHEAD;
const EMPTY_SEND_BYTES = Buffer.byteLength(JSON.stringify({ type: 'sends', attempts: [] })) + AES_OVERHEAD;
export const TEXT_SEND_ATTEMPT_LIMIT = 64;
const TEXT_SEND_RECORD_BYTES = 40 * 1024;
const TEXT_SEND_TOTAL_BYTES = 4 * 1024 * 1024;
const TXT_SEND_FAILURE = '无法保存本机发送状态，草稿已保留。';
const ATTACHMENT_SAVE_FAILURE = '无法保存附件草稿，之前保存的附件仍保留。';
const ATTACHMENT_READ_FAILURE = '无法读取已保存的附件草稿，请重试或移除后重新添加。';
const ATTACHMENT_CACHE_FULL = '手机附件草稿空间已满，请先发送或移除其他会话的附件。';
const ATTACHMENT_LIMITS = { bytes: 96 * 1024 * 1024, entries: 64 };
const MEDIA_LIMITS = { bytes: 48 * 1024 * 1024, entries: 96 };
export const CACHED_THREAD_MESSAGE_LIMIT = 120;
const LIMITS = {
  totalBytes: 24 * 1024 * 1024,
  snapshotBytes: 2 * 1024 * 1024,
  threadBytes: 1024 * 1024,
  totalEntries: 128,
  threadEntries: 96,
  messages: CACHED_THREAD_MESSAGE_LIMIT
};

type RecentDismissals = ReadonlyArray<readonly [string, number]>;
/** The optional marker records attributable unread activity eligible for a first body download. */
export type RecentActivity = readonly [key: string, updatedAt: number, preview: string, unread: boolean, bodyObserved?: true];
export interface RecentConversationState {
  entries: RecentDismissals;
  pinned?: readonly string[];
  activity?: readonly RecentActivity[];
  unreadAfter?: readonly (readonly [string, number])[];
  emptyTargets?: readonly string[];
  observation?: number;
}
export type CachedMobileSnapshot = MobileSnapshot & { observation?: number; syncedAt?: number };
export type MobileHistoryCheckpoint = readonly [firstMessageId: string, olderThan: number];
export type CachedMobileThread = MobileThread & { historyCheckpoints?: readonly MobileHistoryCheckpoint[] };
type RecentRecord = RecentConversationState & { type: 'recents' };
type DraftRecord = { type: 'draft'; text: string };
export type TextSendAttempt = {
  fingerprint: string;
  id: string;
  cleanup?: { attachmentIds: readonly string[]; textHash?: string };
};
type SendRecord = { type: 'sends'; attempts: readonly TextSendAttempt[] };
type CachedValue = CachedMobileSnapshot | CachedMobileThread | DraftRecord | SendRecord | RecentRecord;
export type ReceivedMediaAction = Extract<MobileAction, { type: 'image' | 'workspaceAvatar' }>;
// The format index is the first byte of the encrypted media payload.
const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type ReceivedMediaType = typeof MEDIA_TYPES[number];
export type ReceivedMedia = { mimeType: ReceivedMediaType; bytes: Uint8Array };
type Entry = { file: File; scope: string; key: string; size: number; touched: number; checksum?: string };
type RecordOperations = { revision: number; pending: number };
type ThreadWriteResult = 'committed' | 'skipped' | 'retry';
type CacheWriteGuard = { stillCurrent: () => boolean; createIfAbsent?: true };
const idOf = (scope: string, key: string) => `${scope}.${key}`;
const isMediaKey = (key: string) => key.startsWith('image-') || key.startsWith('avatar-');
const isDraftKey = (key: string) => key.startsWith('draft-');
const draftKey = (target: MobileTarget) => 'draft-' + threadKey(target);
const isAttachmentDraftKey = (key: string) => key.startsWith('attachments-');
const attachmentDraftKey = (target: MobileTarget) => 'attachments-' + threadKey(target);
const isSendKey = (key: string) => key.startsWith('send-');
const sendKey = (target: MobileTarget) => 'send-' + threadKey(target);

function validTextSendAttempts(attempts: readonly TextSendAttempt[]): boolean {
  return Array.isArray(attempts) && attempts.length <= TEXT_SEND_ATTEMPT_LIMIT &&
    attempts.every(item => typeof item?.fingerprint === 'string' && KEY_DATA.test(item.fingerprint) &&
      typeof item.id === 'string' && MOBILE_CREDENTIAL_ID.test(item.id) &&
      (item.cleanup === undefined || validSendCleanup(item.cleanup))) &&
    new Set(attempts.map(item => item.fingerprint)).size === attempts.length;
}

function validSendCleanup(cleanup: NonNullable<TextSendAttempt['cleanup']>): boolean {
  if (!cleanup || typeof cleanup !== 'object' || Object.keys(cleanup).some(field => field !== 'attachmentIds' && field !== 'textHash')) return false;
  const { attachmentIds, textHash } = cleanup;
  return Array.isArray(attachmentIds) && attachmentIds.length <= MOBILE_ATTACHMENT_MAX_FILES &&
    attachmentIds.every(id => typeof id === 'string' && MOBILE_CREDENTIAL_ID.test(id)) &&
    new Set(attachmentIds).size === attachmentIds.length &&
    (textHash === undefined || typeof textHash === 'string' && KEY_DATA.test(textHash));
}

function mediaKey(action: ReceivedMediaAction): string {
  const image = action.type === 'image';
  const asset = digest(Buffer.from(JSON.stringify(image ? [action.messageId, action.imageId] : [action.imageId])));
  return `${image ? 'image' : 'avatar'}-${threadKey(action.target)}-${asset}`;
}

function threadGroup(record: string): string | undefined {
  const [scope, key] = record.split('.', 2);
  if (!scope || !key) return undefined;
  if (key.startsWith('image-')) return idOf(scope, key.slice(6, 70));
  if (isDraftKey(key)) return idOf(scope, key.slice(6));
  if (isAttachmentDraftKey(key)) return idOf(scope, key.slice('attachments-'.length));
  if (isSendKey(key)) return idOf(scope, key.slice(5));
  if (KEY_DATA.test(key)) return idOf(scope, key);
  return undefined;
}

function encodeMedia(media: ReceivedMedia): Uint8Array | undefined {
  const format = MEDIA_TYPES.indexOf(media.mimeType);
  if (format < 0 || media.bytes.length < 1 || media.bytes.length > MOBILE_IMAGE_MAX_BYTES) return undefined;
  const bytes = new Uint8Array(media.bytes.length + 1);
  bytes[0] = format;
  bytes.set(media.bytes, 1);
  return bytes;
}

function decodeMedia(bytes: Uint8Array): ReceivedMedia | undefined {
  const mimeType = MEDIA_TYPES[bytes[0]!];
  if (!mimeType || bytes.length < 2 || bytes.length > MOBILE_IMAGE_MAX_BYTES + 1) return undefined;
  return { mimeType, bytes: bytes.subarray(1) };
}

function encode(value: CachedValue): Uint8Array {
  return Uint8Array.from(Buffer.from(JSON.stringify(value)));
}

function boundedSnapshot(snapshot: CachedMobileSnapshot, limit: number): Uint8Array | undefined {
  const bytes = encode(snapshot);
  if (bytes.length <= limit) return bytes;
  const agents: MobileConversation[] = [];
  const conversations: MobileConversation[] = [];
  const ordered = [...snapshot.agents, ...snapshot.conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  const bounded: CachedMobileSnapshot = { type: 'snapshot', agents, conversations, observation: snapshot.observation, syncedAt: snapshot.syncedAt };
  let size = encode(bounded).length;
  for (const row of ordered) {
    const cost = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (size + cost > limit) continue;
    (row.target.kind === 'agent' ? agents : conversations).push(row);
    size += cost;
  }
  return agents.length || conversations.length ? encode(bounded) : undefined;
}

function boundedThread(thread: CachedMobileThread, limit: number, maximumMessages: number): Uint8Array | undefined {
  const { messages, olderThan, historyCheckpoints, ...view } = thread;
  if (!messages.length && olderThan !== undefined) return undefined;
  const checkpoints = new Map(historyCheckpoints);
  const retainedCheckpoints: MobileHistoryCheckpoint[] = [];
  const latest: MobileMessage[] = [];
  let messageBytes = encode({ ...view, messages: [] }).length;
  let checkpointBytes = 0;
  if (messageBytes > limit) return undefined;
  for (const message of messages.slice(-maximumMessages).reverse()) {
    const cost = Buffer.byteLength(JSON.stringify(message)) + 1;
    const boundary = checkpoints.get(message.id);
    const checkpoint: MobileHistoryCheckpoint | undefined = boundary === undefined ? undefined : [message.id, boundary];
    const metadataCost = checkpoint
      ? Buffer.byteLength(JSON.stringify(checkpoint)) + (retainedCheckpoints.length ? 1 : Buffer.byteLength(',"historyCheckpoints":[]'))
      : 0;
    const cursor = latest.length + 1 === messages.length ? olderThan : boundary ?? retainedCheckpoints.at(-1)?.[1];
    const cursorBytes = cursor === undefined ? 0 : Buffer.byteLength(`,"olderThan":${cursor}`);
    if (messageBytes + cost + checkpointBytes + metadataCost + cursorBytes > limit) break;
    messageBytes += cost;
    checkpointBytes += metadataCost;
    latest.push(message);
    if (checkpoint) retainedCheckpoints.push(checkpoint);
  }
  // Keep the previous durable record if even the newest body cannot fit.
  if (messages.length && !latest.length) return undefined;
  // The nearest retained page can overlap the visible suffix without
  // skipping any earlier history.
  const cursor = latest.length === messages.length ? olderThan : retainedCheckpoints.at(-1)?.[1];
  const bytes = encode({ ...view, messages: latest.reverse(), olderThan: cursor,
    ...(retainedCheckpoints.length ? { historyCheckpoints: retainedCheckpoints.reverse() } : {}) });
  return bytes.length <= limit ? bytes : undefined;
}

function deleteFile(file: File): boolean {
  try {
    if (file.exists) file.delete();
    return true;
  } catch { return false; }
}

function validRecentKey(key: unknown): boolean {
  if (typeof key !== 'string' || key.length > 1600) return false;
  try {
    const target = JSON.parse(key);
    return Array.isArray(target) && target.length === 2 && (target[0] === 'agent' || target[0] === 'worker') &&
      typeof target[1] === 'string' && target[1].trim().length > 0 && target[1].length <= 256 &&
      JSON.stringify(target) === key;
  } catch { return false; }
}

function validObservation(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && value > 0 && Number.isSafeInteger(value));
}

function validRecentState(value: RecentConversationState): boolean {
  const timeAndTarget = (row: unknown[]) =>
    validRecentKey(row[0]) && typeof row[1] === 'number' && Number.isSafeInteger(row[1]) && row[1] >= 0;
  const targets = (keys: readonly string[] | undefined) => keys === undefined || (Array.isArray(keys) &&
    keys.length <= RECENT_KEYS && new Set(keys).size === keys.length && keys.every(validRecentKey));
  const { entries, pinned, activity, emptyTargets } = value;
  return validObservation(value.observation) &&
    Array.isArray(entries) && entries.length <= RECENT_KEYS && new Set(entries.map(item => item?.[0])).size === entries.length &&
    entries.every(item => Array.isArray(item) && item.length === 2 && timeAndTarget(item)) &&
    targets(pinned) && targets(emptyTargets) &&
    (value.unreadAfter === undefined || (Array.isArray(value.unreadAfter) && value.unreadAfter.length <= RECENT_KEYS &&
      new Set(value.unreadAfter.map(row => row?.[0])).size === value.unreadAfter.length &&
      value.unreadAfter.every(row => Array.isArray(row) && row.length === 2 && timeAndTarget(row)))) &&
    (activity === undefined || (Array.isArray(activity) && activity.length <= RECENT_KEYS &&
      new Set(activity.map(item => item?.[0])).size === activity.length &&
      activity.every(item => Array.isArray(item) &&
        (item.length === 4 || (item.length === 5 && item[3] === true && item[4] === true)) && timeAndTarget(item) &&
        typeof item[2] === 'string' && item[2].length <= 280 && typeof item[3] === 'boolean')));
}

async function eraseKey(scope: string): Promise<void> {
  try { await SecureStore.deleteItemAsync(secureKey(scope), SECURE_OPTIONS); }
  catch { await SecureStore.setItemAsync(secureKey(scope), 'revoked', SECURE_OPTIONS); }
}

/** Device-only encrypted conversations and drafts. Pairing grants live in SecureStore. */
export class ConversationCache {
  private readonly entries = new Map<string, Entry>();
  private readonly scopes = new Map<string, symbol>();
  private readonly keys = new Map<string, AESEncryptionKey>();
  private readonly stale = new Set<File>();
  private readonly operations = new Map<string, RecordOperations>();
  private readonly blockedThreads = new Set<string>();
  private tail: Promise<unknown> = Promise.resolve();
  private startup?: Promise<void>;
  private stamp = 0;

  constructor(private readonly limits = LIMITS, private readonly mediaLimits = MEDIA_LIMITS,
    private readonly attachmentLimits = ATTACHMENT_LIMITS) {}

  initialize(scopes: readonly MobileCacheScope[]): Promise<void> {
    return this.startup ??= this.start(scopes);
  }

  private start(scopes: readonly MobileCacheScope[]): Promise<void> {
    for (const scope of scopes) this.allow(scope);
    return this.serialize(async () => {
      this.purgeAttachmentPreviews();
      const folder = this.directory();
      if (!folder.exists) return;
      const orphanScopes = new Set<string>();
      const files = folder.list().filter((file): file is File => file instanceof File);
      const markers = new Map<string, File>();
      const incomplete = new Set<string>();
      for (const file of files) {
        const removal = THREAD_MARKER.exec(file.name);
        if (removal) markers.set(removal[1]!, file);
      }
      for (const file of files) {
        if (THREAD_MARKER.test(file.name)) continue;
        const match = RECORD.exec(file.name);
        if (!match) { this.remove(file); continue; }
        const [, scope, key, age, expectedSize] = match;
        const record = idOf(scope!, key!);
        const group = threadGroup(record);
        const allowed = this.scopes.has(scope!);
        if (!allowed) orphanScopes.add(scope!);
        if (group && markers.has(group)) {
          if (!deleteFile(file)) incomplete.add(group);
          continue;
        }
        if (!allowed) { this.remove(file); continue; }
        const size = file.size;
        const touched = Number(age);
        if (!Number.isSafeInteger(touched) || size !== Number(expectedSize) || size < AES_OVERHEAD ||
          size > this.recordLimit(key!) + AES_OVERHEAD) {
          this.remove(file);
          continue;
        }
        this.stamp = Math.max(this.stamp, touched);
        const prior = this.entries.get(record);
        if (prior && prior.touched >= touched) { this.remove(file); continue; }
        this.entries.set(record, { file, scope: scope!, key: key!, size, touched });
        if (prior) this.remove(prior.file);
      }
      await Promise.allSettled([...orphanScopes].map(eraseKey));
      for (const [id, marker] of markers) if (!incomplete.has(id)) deleteFile(marker);
      this.prune();
    }).catch(() => {});
  }

  allow(scope: MobileCacheScope): void {
    const id = scopeId(scope);
    if (id && !this.scopes.has(id)) this.scopes.set(id, Symbol());
  }

  forget(scope: MobileCacheScope): Promise<void> {
    const id = scopeId(scope);
    if (!id) return Promise.resolve();
    // Invalidate access immediately, including reads already decrypting data.
    this.scopes.delete(id);
    this.keys.delete(id);
    this.purgeAttachmentPreviews(`${id}.`);
    return this.serialize(async () => {
      try { await eraseKey(id); }
      finally {
        for (const [record, entry] of this.entries) {
          if (entry.scope !== id) continue;
          this.entries.delete(record);
          this.remove(entry.file);
        }
        for (const record of this.blockedThreads) if (record.startsWith(`${id}.`)) this.blockedThreads.delete(record);
        this.clearStale();
      }
    });
  }

  readSnapshot(scope: MobileCacheScope): Promise<CachedMobileSnapshot | undefined> {
    return this.readJson(scope, 'snapshot', (data): data is CachedMobileSnapshot =>
      data.type === 'snapshot' && validObservation(data.observation) && Array.isArray(data.agents) && Array.isArray(data.conversations));
  }

  hasThread(scope: MobileCacheScope, target: MobileTarget): boolean {
    const scopeToken = scopeId(scope);
    if (!scopeToken || !this.scopes.has(scopeToken)) return false;
    const id = idOf(scopeToken, threadKey(target));
    return this.entries.has(id) && !this.blockedThreads.has(id);
  }

  readThread(scope: MobileCacheScope, target: MobileTarget, options?: { touch?: boolean }): Promise<CachedMobileThread | undefined> {
    return this.readJson(scope, threadKey(target), (data): data is CachedMobileThread => data.type === 'thread' &&
      data.target?.kind === target.kind && data.target?.id === target.id && Array.isArray(data.messages) &&
      (data.historyCheckpoints === undefined || (Array.isArray(data.historyCheckpoints) &&
        data.historyCheckpoints.length <= this.limits.messages && data.historyCheckpoints.every(checkpoint =>
          Array.isArray(checkpoint) && typeof checkpoint[0] === 'string' && checkpoint.length === 2 &&
          Number.isSafeInteger(checkpoint[1]) && checkpoint[1] > 0))), undefined, options?.touch);
  }

  readMedia(scope: MobileCacheScope, action: ReceivedMediaAction, options?: { touch?: boolean }): Promise<ReceivedMedia | undefined> {
    return this.read(scope, mediaKey(action), decodeMedia, undefined, options?.touch);
  }

  hasMedia(scope: MobileCacheScope, action: ReceivedMediaAction): boolean {
    const scopeToken = scopeId(scope);
    if (!scopeToken || !this.scopes.has(scopeToken)) return false;
    const id = idOf(scopeToken, mediaKey(action));
    const entry = this.entries.get(id);
    if (!entry?.file.exists || entry.file.size !== entry.size) return false;
    const group = threadGroup(id);
    return !group || (!!this.entries.get(group)?.file.exists && !this.threadWasRemoved(group));
  }

  writeMedia(scope: MobileCacheScope, action: ReceivedMediaAction, media: ReceivedMedia, stillCurrent?: () => boolean): Promise<void> {
    return this.write(scope, mediaKey(action), () => encodeMedia(media), stillCurrent ? t('无法保存会话图片。') : undefined, false,
      stillCurrent ? { stillCurrent } : undefined);
  }

  forgetThread(scope: MobileCacheScope, target: MobileTarget): Promise<void> {
    const scopeToken = scopeId(scope);
    if (!scopeToken || !this.scopes.has(scopeToken)) return Promise.resolve();
    const id = idOf(scopeToken, threadKey(target));
    for (const [record, operation] of this.operations) if (threadGroup(record) === id) operation.revision += 1;
    this.blockedThreads.add(id);
    this.purgeAttachmentPreviews(`${id}.`);
    const marker = this.threadMarker(id);
    // A zero-length marker makes the removal durable even if the process dies
    // during encryption, an awaited rename, or before the queued purge runs.
    try { if (this.directory().exists && !marker.exists) marker.create(); } catch { /* Try the purge below. */ }
    return this.serialize(async () => {
      if (this.purgeThreadFiles(id)) {
        deleteFile(marker);
        this.blockedThreads.delete(id);
      } else if (marker.exists) this.blockedThreads.delete(id);
      else throw new Error(t('无法清除本地会话记录。'));
    });
  }

  writeSnapshot(scope: MobileCacheScope, snapshot: CachedMobileSnapshot): Promise<void> {
    return this.write(scope, 'snapshot', () =>
      validObservation(snapshot.observation) ? boundedSnapshot(snapshot, this.limits.snapshotBytes) : undefined);
  }

  writeThread(scope: MobileCacheScope, thread: CachedMobileThread, stillCurrent?: () => boolean): Promise<ThreadWriteResult> {
    return this.writeThreadRecord(scope, thread, stillCurrent ? { stillCurrent } : undefined);
  }

  createThreadIfAbsent(scope: MobileCacheScope, thread: CachedMobileThread, stillCurrent: () => boolean): Promise<ThreadWriteResult> {
    if (!thread.messages.length) return Promise.resolve('skipped');
    return this.writeThreadRecord(scope, thread, { stillCurrent, createIfAbsent: true });
  }

  private async writeThreadRecord(scope: MobileCacheScope, thread: CachedMobileThread, guard?: CacheWriteGuard): Promise<ThreadWriteResult> {
    let skipped = false;
    try {
      await this.write(scope, threadKey(thread.target), () => {
        const data = boundedThread(thread, this.limits.threadBytes, this.limits.messages);
        skipped = data === undefined;
        return data;
      }, t('无法保存会话缓存。'), true, guard);
      return skipped ? 'skipped' : 'committed';
    } catch { return 'retry'; }
  }

  // Use the existing in-memory file index. Scrolling must not decrypt drafts,
  // recreate media previews or alter the cache's eviction order.
  draftStatus(scope: MobileCacheScope, target: MobileTarget) {
    const token = scopeId(scope);
    const key = threadKey(target);
    const size = (prefix: string) => token && this.scopes.has(token)
      ? this.entries.get(idOf(token, prefix + key))?.size ?? 0 : 0;
    return { text: size('draft-') > EMPTY_DRAFT_BYTES, attachments: size('attachments-') > EMPTY_ATTACHMENT_DRAFT_BYTES };
  }

  async readDraft(scope: MobileCacheScope, target: MobileTarget): Promise<string | undefined> {
    const draft = await this.readJson(scope, draftKey(target), (data): data is DraftRecord =>
      data.type === 'draft' && typeof data.text === 'string' && data.text.length <= MOBILE_DRAFT_TEXT_LIMIT);
    return draft?.text;
  }

  writeDraft(scope: MobileCacheScope, target: MobileTarget, text: string): Promise<void> {
    return this.write(scope, draftKey(target), () =>
      text.length <= MOBILE_DRAFT_TEXT_LIMIT ? encode({ type: 'draft', text }) : undefined, t('草稿未能保存到手机。'));
  }

  readAttachmentDraft(scope: MobileCacheScope, target: MobileTarget): Promise<readonly MobileDraftAttachment[] | undefined> {
    const token = scopeId(scope);
    const generation = token && this.scopes.get(token);
    if (!token || !generation) return Promise.resolve(undefined);
    const key = attachmentDraftKey(target);
    const id = idOf(token, key);
    const group = idOf(token, threadKey(target));
    return this.serializeRecord(id, async recordUnchanged => {
      const unchanged = () => this.scopes.get(token) === generation && recordUnchanged() && !this.threadWasRemoved(group);
      const entry = this.entries.get(id);
      if (!entry || !unchanged()) return undefined;
      const encryptionKey = await this.key(token, generation, false).catch(() => undefined);
      if (!unchanged()) return undefined;
      if (!encryptionKey) throw new Error(t(ATTACHMENT_READ_FAILURE));
      const created: File[] = [];
      let complete = false;
      try {
        const reader = await openAttachmentDraft(entry.file, this.attachmentCipher(entry, encryptionKey));
        try {
          const result = await this.materializeAttachmentDraft(reader, group, unchanged, created);
          if (result && unchanged()) {
            complete = true;
            return result.length ? result : undefined;
          }
        } finally { reader.close(); }
      } catch { if (unchanged()) throw new Error(t(ATTACHMENT_READ_FAILURE)); }
      finally { if (!complete) created.forEach(file => this.remove(file)); }
      return undefined;
    });
  }

  writeAttachmentDraft(scope: MobileCacheScope, target: MobileTarget,
    attachments: readonly MobileDraftAttachment[]): Promise<readonly MobileDraftAttachment[]> {
    const token = scopeId(scope);
    const generation = token && this.scopes.get(token);
    if (!token || !generation) return Promise.reject(new Error(t(ATTACHMENT_SAVE_FAILURE)));
    const key = attachmentDraftKey(target);
    const id = idOf(token, key);
    const group = idOf(token, threadKey(target));
    const requested = attachments.map(item => ({ ...item }));
    return this.serializeRecord(id, async recordUnchanged => {
      const unchanged = () => this.scopes.get(token) === generation && recordUnchanged() && !this.threadWasRemoved(group);
      if (!unchanged()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
      const draft = prepareAttachmentDraft(requested);
      const current = this.entries.get(id);
      if (!current && !draft.files.length) {
        this.purgeAttachmentPreviews(`${group}.`);
        return [];
      }
      if (draft.files.length && !this.attachmentSpace(id, draft.size)) throw new Error(t(ATTACHMENT_CACHE_FULL));
      // Never grow the store if earlier failed writes still leave extra copies behind.
      if (draft.files.length && !this.clearStale()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));

      const encryptionKey = await this.key(token, generation, true).catch(() => undefined);
      if (!encryptionKey || !unchanged()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
      const touched = this.nextStamp();
      const folder = this.directory();
      folder.create({ idempotent: true, intermediates: true });
      const partName = `${id}.${touched}.part`;
      const part = new File(folder, partName);
      const destination = this.recordFile(id, touched, draft.size);
      const entry: Entry = { file: destination, scope: token, key, size: draft.size, touched };
      const created: File[] = [];
      let committed = false;
      try {
        const reader = current && draft.files.length ? await openAttachmentDraft(current.file, this.attachmentCipher(current, encryptionKey)) : undefined;
        const staged: MobileDraftAttachment[] = [];
        try {
          if (reader && JSON.stringify(reader.files) === JSON.stringify(draft.files)) {
            const result = await this.materializeAttachmentDraft(reader, group, unchanged, created);
            if (!result || !unchanged()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
            committed = true;
            return result;
          }
          const prior = new Map(reader?.files.map(item => [item.id, item]));
          await writeAttachmentRecord(part, draft, this.attachmentCipher(entry, encryptionKey), async (item, index) => {
            if (!unchanged()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
            const previous = prior.get(item.id);
            if (previous && (previous.name !== item.name || previous.size !== item.size || previous.mimeType !== item.mimeType)) {
              throw new Error(t(ATTACHMENT_SAVE_FAILURE));
            }
            const bytes = previous && reader ? await reader.read(previous) : readAttachmentSource(requested[index]!);
            if (!unchanged()) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
            staged.push(this.attachmentPreview(group, item, bytes, created));
            return bytes;
          });
        } finally { reader?.close(); }
        if (!unchanged() || part.size !== draft.size) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
        await part.move(destination);
        if (!unchanged() || destination.size !== draft.size) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
        this.entries.set(id, entry);
        committed = true;
        if (current) this.remove(current.file);
        this.purgeAttachmentPreviews(`${group}.`, new Set(staged.map(item => item.uri)));
        this.prune();
        return staged;
      } catch { throw new Error(t(ATTACHMENT_SAVE_FAILURE)); }
      finally {
        this.remove(new File(folder, partName));
        if (!committed) {
          this.remove(destination);
          created.forEach(file => this.remove(file));
        }
      }
    });
  }

  async readTextSendAttempts(scope: MobileCacheScope, target: MobileTarget): Promise<readonly TextSendAttempt[]> {
    const record = await this.readJson(scope, sendKey(target), (data): data is SendRecord =>
      data.type === 'sends' && validTextSendAttempts(data.attempts), t('无法读取本机发送状态，草稿已保留。'));
    return record?.attempts ?? [];
  }

  writeTextSendAttempts(scope: MobileCacheScope, target: MobileTarget, attempts: readonly TextSendAttempt[]): Promise<void> {
    return this.write(scope, sendKey(target), () => validTextSendAttempts(attempts) ? encode({ type: 'sends', attempts }) : undefined,
      t(TXT_SEND_FAILURE));
  }

  async readRecentDismissals(scope: MobileCacheScope): Promise<RecentDismissals | undefined> {
    return (await this.readRecentState(scope))?.entries;
  }

  writeRecentDismissals(scope: MobileCacheScope, entries: RecentDismissals): Promise<void> {
    return this.writeRecentState(scope, { entries });
  }

  readRecentState(scope: MobileCacheScope): Promise<RecentConversationState | undefined> {
    return this.readJson(scope, 'recents', (data): data is RecentRecord => data.type === 'recents' && validRecentState(data));
  }

  writeRecentState(scope: MobileCacheScope, state: RecentConversationState): Promise<void> {
    const record: RecentRecord = { type: 'recents', entries: state.entries.slice(-RECENT_KEYS),
      unreadAfter: state.unreadAfter?.slice(-RECENT_KEYS),
      pinned: state.pinned?.slice(-RECENT_KEYS), activity: state.activity?.slice(-RECENT_KEYS),
      emptyTargets: state.emptyTargets?.slice(-RECENT_KEYS), observation: state.observation };
    return this.write(scope, 'recents', () => {
      if (!validRecentState(record)) return undefined;
      let bounded = record;
      let encoded = encode(bounded);
      const empty = record.emptyTargets;
      let overflow = encoded.length - RECENTS_PER_SCOPE_BYTES;
      if (record.unreadAfter && overflow > 0) {
        bounded = { ...bounded, unreadAfter: undefined };
        encoded = encode(bounded);
        overflow = encoded.length - RECENTS_PER_SCOPE_BYTES;
      }
      if (empty?.length && overflow > 0) {
        let dropped = 0;
        while (overflow > 0 && dropped < empty.length) {
          overflow -= Buffer.byteLength(JSON.stringify(empty[dropped++])) + 1;
        }
        bounded = { ...bounded, emptyTargets: dropped === empty.length ? undefined : empty.slice(dropped) };
        encoded = encode(bounded);
        overflow = encoded.length - RECENTS_PER_SCOPE_BYTES;
      }
      const activity = bounded.activity;
      if (activity && overflow > 0) {
        const oldest = activity.flatMap((row, index) => row[4] ? [{ index, updatedAt: row[1] }] : [])
          .sort((a, b) => a.updatedAt - b.updatedAt || b.index - a.index);
        const dropped = new Set(oldest.slice(0, Math.ceil(overflow / ',true'.length)).map(({ index }) => index));
        if (dropped.size) return encode({ ...bounded, activity: activity.map((row, index) =>
          dropped.has(index) ? [row[0], row[1], row[2], row[3]] : row) });
      }
      return encoded;
    }, t('无法保存最近对话设置，请重试。'));
  }

  private readJson<T extends CachedValue>(scope: MobileCacheScope, key: string, valid: (data: CachedValue) => data is T,
    failureMessage?: string, touch?: boolean): Promise<T | undefined> {
    return this.read(scope, key, plaintext => {
      const data = JSON.parse(Buffer.from(plaintext).toString('utf8')) as CachedValue;
      return data && valid(data) ? data : undefined;
    }, failureMessage, touch);
  }

  private read<T>(scope: MobileCacheScope, key: string, decode: (plaintext: Uint8Array) => T | undefined,
    failureMessage?: string, touch = true): Promise<T | undefined> {
    const scopeToken = scopeId(scope);
    const generation = scopeToken && this.scopes.get(scopeToken);
    if (!scopeToken || !generation) return Promise.resolve(undefined);
    const id = idOf(scopeToken, key);
    const group = threadGroup(id);
    return this.serializeRecord(id, async recordUnchanged => {
      const unchanged = () => this.scopes.get(scopeToken) === generation && recordUnchanged();
      const entry = this.entries.get(id);
      if (!entry || !unchanged() || (group && this.threadWasRemoved(group))) return undefined;
      const encryptionKey = await this.key(scopeToken, generation, false);
      if (!unchanged()) return undefined;
      if (!encryptionKey) {
        if (failureMessage) throw new Error(failureMessage);
        return undefined;
      }
      let data: T | undefined;
      let plaintext: Uint8Array;
      try {
        if (entry.file.size !== entry.size) throw new Error('Offline cache file changed');
        plaintext = await aesDecryptAsync(AESSealedData.fromCombined(await entry.file.bytes()), encryptionKey, { additionalData: aad(scopeToken, key) });
        data = decode(plaintext);
        if (data === undefined) throw new Error('Invalid offline cache record');
      } catch {
        if (failureMessage) throw new Error(failureMessage);
        if (touch) {
          this.entries.delete(id);
          this.remove(entry.file);
        }
        return undefined;
      }
      if (!unchanged()) return undefined;
      if (!isMediaKey(key)) entry.checksum = digest(plaintext);
      if (!touch) return data;
      // Rename into a fresh slot so LRU order survives a cold launch. It does not
      // rewrite ciphertext, and the authenticated record identity is unchanged.
      const touched = this.nextStamp();
      const next = this.recordFile(id, touched, entry.size);
      try { await entry.file.move(next); entry.file = next; }
      catch { this.remove(next); }
      entry.touched = touched;
      return unchanged() ? data : undefined;
    }).catch(() => {
      if (failureMessage) throw new Error(failureMessage);
      return undefined;
    });
  }

  private write(scope: MobileCacheScope, key: string, prepare: () => Uint8Array | undefined, failureMessage?: string,
    skipWithoutPayload = false, guard?: CacheWriteGuard): Promise<void> {
    const unavailable = () => { if (failureMessage) throw new Error(failureMessage); };
    const scopeToken = scopeId(scope);
    const generation = scopeToken && this.scopes.get(scopeToken);
    if (!scopeToken || !generation) return Promise.resolve().then(unavailable);
    const id = idOf(scopeToken, key);
    const group = threadGroup(id);
    const media = isMediaKey(key);
    // A passive image can be new, but must still belong to a saved transcript.
    const requiredKey = media && group ? group : id;
    const required = guard ? this.entries.get(requiredKey) : undefined;
    const prior = guard ? this.entries.get(id) : undefined;
    // A queued removal can complete before this write runs. Check its
    // tombstone at submission as well as while waiting on the filesystem.
    const mayCreate = guard?.createIfAbsent && prior === undefined && !this.threadWasRemoved(id);
    const task = this.serializeRecord(id, async recordUnchanged => {
      const matchesGuard = () => !guard || (guard.stillCurrent() && this.entries.get(id) === prior &&
        !this.threadWasRemoved(requiredKey) && (guard.createIfAbsent ? mayCreate === true :
          required !== undefined && this.entries.get(requiredKey) === required && required.file.exists));
      const unchanged = () => this.scopes.get(scopeToken) === generation && recordUnchanged() &&
        matchesGuard();
      if (!unchanged() || !this.clearStale()) return unavailable();
      const data = prepare();
      if (!data && skipWithoutPayload) return;
      if (!data || data.length > this.recordLimit(key)) return unavailable();
      const removed = group && this.threadWasRemoved(group) ? group : undefined;
      if (removed && (media || isDraftKey(key) || isSendKey(key) || !this.purgeThreadFiles(removed))) return unavailable();
      const checksum = media ? undefined : digest(data);
      const current = this.entries.get(id);
      if (checksum && current?.checksum === checksum && current.file.exists) return;
      const expectedSize = data.length + AES_OVERHEAD;
      if ((isDraftKey(key) && expectedSize === EMPTY_DRAFT_BYTES || isSendKey(key) && expectedSize === EMPTY_SEND_BYTES) && !current) return;
      const byteLimit = media ? this.mediaLimits.bytes : isDraftKey(key) ? DRAFT_TOTAL_BYTES : this.limits.totalBytes;
      if (key === 'recents' ? !this.recentSpace(id, expectedSize) : expectedSize > byteLimit) return unavailable();
      if (isSendKey(key) && !this.sendSpace(id, expectedSize)) return unavailable();
      const encryptionKey = await this.key(scopeToken, generation, true);
      if (!encryptionKey || !unchanged()) return unavailable();
      const sealed = await aesEncryptAsync(data, encryptionKey, { additionalData: aad(scopeToken, key) });
      const bytes = await sealed.combined();
      if (bytes.length !== expectedSize || !unchanged()) return unavailable();
      const touched = this.nextStamp();
      const folder = this.directory();
      folder.create({ idempotent: true, intermediates: true });
      const temporary = `${id}.${touched}.part`;
      const file = new File(folder, temporary);
      const destination = this.recordFile(id, touched, expectedSize);
      const stagingName = guard ? `${id}.${touched}.pending` : undefined;
      const staged = stagingName ? new File(folder, stagingName) : destination;
      try {
        file.write(bytes);
        if (file.size !== expectedSize) return unavailable();
        await file.move(staged);
        if (staged.size !== expectedSize || !unchanged()) {
          this.remove(staged);
          return unavailable();
        }
        // An interrupted passive relocation must not look like a committed
        // record when the cache index is rebuilt after a cold start.
        if (stagingName) staged.moveSync(destination);
      } catch (error) {
        this.remove(destination);
        throw error;
      } finally {
        this.remove(new File(folder, temporary));
        if (stagingName) this.remove(new File(folder, stagingName));
      }
      if (removed && !deleteFile(this.threadMarker(removed))) { this.remove(destination); return unavailable(); }
      if (removed) this.blockedThreads.delete(removed);
      this.entries.set(id, { file: destination, scope: scopeToken, key, size: bytes.length, touched, checksum });
      if (current) this.remove(current.file);
      this.prune();
    });
    return task.catch(unavailable);
  }

  private async key(scope: string, generation: symbol, create: boolean): Promise<AESEncryptionKey | undefined> {
    const cached = this.keys.get(scope);
    if (cached) return cached;
    const value = await SecureStore.getItemAsync(secureKey(scope), SECURE_OPTIONS);
    if (this.scopes.get(scope) !== generation) return undefined;
    const usable = value && KEY_DATA.test(value);
    if (!usable && !create) return undefined;
    const key = usable ? await AESEncryptionKey.import(value, 'hex') : await AESEncryptionKey.generate(AESKeySize.AES256);
    if (this.scopes.get(scope) !== generation) return undefined;
    if (!usable) await SecureStore.setItemAsync(secureKey(scope), await key.encoded('hex'), SECURE_OPTIONS);
    if (this.scopes.get(scope) !== generation) return undefined;
    this.keys.set(scope, key);
    return key;
  }

  private directory(): Directory { return new Directory(Paths.document, DIRECTORY); }
  private attachmentPreviewDirectory(): Directory { return new Directory(Paths.cache, ATTACHMENT_PREVIEW_DIRECTORY); }
  private recordFile(id: string, stamp: number, size: number): File { return new File(this.directory(), `${id}.${stamp}.${size}.sealed`); }
  private threadMarker(id: string): File { return new File(this.directory(), `${id}.removed`); }
  private threadWasRemoved(id: string): boolean { return this.blockedThreads.has(id) || this.threadMarker(id).exists; }

  private attachmentCipher(entry: Entry, key: AESEncryptionKey) {
    return { key, associatedData: (part: string) => aad(entry.scope, `${entry.key}:${entry.touched}:${part}`) };
  }

  private attachmentPreview(group: string, item: Omit<MobileDraftAttachment, 'uri'>, bytes: Uint8Array,
    created: File[]): MobileDraftAttachment {
    if (bytes.length !== item.size) throw new Error(t(ATTACHMENT_READ_FAILURE));
    const folder = this.attachmentPreviewDirectory();
    folder.create({ idempotent: true, intermediates: true });
    const safeExtension = /\.([a-z0-9]{1,12})$/i.exec(item.name)?.[1]?.toLowerCase() ??
      /^[a-z0-9]{1,12}/i.exec(item.mimeType.split('/')[1] ?? '')?.[0]?.toLowerCase() ?? 'bin';
    const file = new File(folder, `${group}.${item.id}.${safeExtension}`);
    if (!file.exists || file.size !== item.size) {
      created.push(file);
      file.write(bytes);
      if (file.size !== item.size) throw new Error(t(ATTACHMENT_SAVE_FAILURE));
    }
    return { ...item, uri: file.uri };
  }

  private async materializeAttachmentDraft(reader: Awaited<ReturnType<typeof openAttachmentDraft>>, group: string,
    unchanged: () => boolean, created: File[]): Promise<MobileDraftAttachment[] | undefined> {
    const staged: MobileDraftAttachment[] = [];
    for (const item of reader.files) {
      if (!unchanged()) return undefined;
      const bytes = await reader.read(item);
      if (!unchanged()) return undefined;
      staged.push(this.attachmentPreview(group, item, bytes, created));
    }
    return staged;
  }

  private purgeAttachmentPreviews(prefix = '', keep?: ReadonlySet<string>): void {
    try {
      const folder = this.attachmentPreviewDirectory();
      if (!folder.exists) return;
      for (const file of folder.list()) {
        if (file instanceof File && file.name.startsWith(prefix) && !keep?.has(file.uri)) this.remove(file);
      }
    } catch { /* A system cache reset can race with listing. */ }
  }

  private purgeThreadFiles(id: string): boolean {
    for (const record of this.entries.keys()) if (threadGroup(record) === id) this.entries.delete(record);
    try {
      const folder = this.directory();
      const matches = folder.exists ? folder.list().filter((file): file is File =>
        file instanceof File && threadGroup(file.name) === id && !THREAD_MARKER.test(file.name)) : [];
      return matches.map(deleteFile).every(Boolean);
    } catch { return false; }
  }
  private recordLimit(key: string): number {
    if (key === 'recents') return RECENTS_PER_SCOPE_BYTES;
    if (isDraftKey(key)) return DRAFT_RECORD_BYTES;
    if (isAttachmentDraftKey(key)) return ATTACHMENT_DRAFT_MAX_BYTES - AES_OVERHEAD;
    if (isSendKey(key)) return TEXT_SEND_RECORD_BYTES;
    if (isMediaKey(key)) return MOBILE_IMAGE_MAX_BYTES + 1;
    return key === 'snapshot' ? this.limits.snapshotBytes : this.limits.threadBytes;
  }

  private nextStamp(): number { return this.stamp = Math.max(Date.now(), this.stamp + 1); }

  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const task = this.tail.then(job);
    this.tail = task.catch(() => {});
    return task;
  }

  private serializeRecord<T>(id: string, job: (unchanged: () => boolean) => Promise<T>): Promise<T> {
    const record = this.operations.get(id) ?? { revision: 0, pending: 0 };
    this.operations.set(id, record);
    const version = record.revision;
    record.pending += 1;
    return this.serialize(() => job(() => record.revision === version)).finally(() => {
      record.pending -= 1;
      if (!record.pending) this.operations.delete(id);
    });
  }

  private remove(file: File): void {
    if (!deleteFile(file)) this.stale.add(file);
  }

  private clearStale(): boolean {
    for (const file of this.stale) if (deleteFile(file)) this.stale.delete(file);
    return this.stale.size === 0;
  }

  private recentSpace(id: string, proposed: number): boolean {
    let total = proposed;
    for (const [key, entry] of this.entries) if (entry.key === 'recents' && key !== id) total += entry.size;
    return total <= RECENTS_TOTAL_BYTES;
  }

  private sendSpace(id: string, proposed: number): boolean {
    if (proposed === EMPTY_SEND_BYTES) return true;
    let total = proposed;
    for (const [key, entry] of this.entries) if (isSendKey(entry.key) && key !== id) total += entry.size;
    return total <= TEXT_SEND_TOTAL_BYTES;
  }

  private attachmentSpace(id: string, proposed: number): boolean {
    let bytes = proposed;
    let entries = 1;
    for (const [key, entry] of this.entries) {
      if (key === id || !isAttachmentDraftKey(entry.key) || entry.size === EMPTY_ATTACHMENT_DRAFT_BYTES) continue;
      bytes += entry.size;
      entries++;
    }
    return bytes <= this.attachmentLimits.bytes && entries <= this.attachmentLimits.entries;
  }

  private prune(): void {
    if (this.clearStale()) {
      for (const [id, entry] of this.entries) {
        // Keep the encrypted empty record until all older draft copies have
        // been removed. A restart can then never recover a sent draft.
        const empty = isDraftKey(entry.key) && entry.size === EMPTY_DRAFT_BYTES ||
          isSendKey(entry.key) && entry.size === EMPTY_SEND_BYTES ||
          isAttachmentDraftKey(entry.key) && entry.size === EMPTY_ATTACHMENT_DRAFT_BYTES;
        if (empty && deleteFile(entry.file)) this.entries.delete(id);
      }
    }
    const entries = [...this.entries.entries()].sort(([, a], [, b]) => a.touched - b.touched);
    this.pruneRecords(entries.filter(([, entry]) => isMediaKey(entry.key)), this.mediaLimits.bytes, this.mediaLimits.entries);
    this.pruneRecords(entries.filter(([, entry]) => isDraftKey(entry.key) && entry.size !== EMPTY_DRAFT_BYTES), DRAFT_TOTAL_BYTES, DRAFT_ENTRIES);
    const oldest = entries.filter(([, entry]) =>
      entry.key !== 'recents' && !isMediaKey(entry.key) && !isDraftKey(entry.key) && !isSendKey(entry.key) && !isAttachmentDraftKey(entry.key));
    let bytes = oldest.reduce((total, [, entry]) => total + entry.size, 0);
    let threads = oldest.filter(([, entry]) => entry.key !== 'snapshot').length;
    let count = oldest.length;
    for (const [id, entry] of oldest) {
      if (bytes <= this.limits.totalBytes && count <= this.limits.totalEntries &&
        (entry.key === 'snapshot' || threads <= this.limits.threadEntries)) continue;
      this.entries.delete(id);
      count -= 1;
      if (entry.key !== 'snapshot') threads -= 1;
      bytes -= entry.size;
      this.remove(entry.file);
    }
  }

  private pruneRecords(records: [string, Entry][], byteLimit: number, countLimit: number): void {
    let bytes = records.reduce((total, [, entry]) => total + entry.size, 0);
    let count = records.length;
    for (const [id, entry] of records) {
      if (bytes <= byteLimit && count <= countLimit) break;
      this.entries.delete(id);
      bytes -= entry.size;
      count--;
      this.remove(entry.file);
    }
  }
}
