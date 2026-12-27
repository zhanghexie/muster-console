import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  MOBILE_CN_ORIGIN, MOBILE_CN_STUN, MOBILE_DEFAULT_PUBLIC_STUN, MOBILE_SNAPSHOT_MAX_BYTES, MOBILE_SNAPSHOT_MAX_PAGES, MOBILE_SNAPSHOT_PAGE_BYTES,
  type MobileAction, type MobileConversation, type MobileMessage, type MobileQuestionReply, type MobileSnapshot, type MobileTarget, type MobileThread
} from '@muster/mobile-protocol';
import {
  MOBILE_CREDENTIAL_ID, MOBILE_SNAPSHOT_REVISION, MOBILE_THREAD_REVISION, formatMobileInvite, parseMobileInvite, parseMobilePairingCode,
  type MobileInvite, type MobileSignalRoutes
} from '@muster/mobile-protocol/wire';
import { getMobileLocale, t } from './i18n';
import { attachmentDraftPreviewsAvailable, uploadAttachment } from './attachments';
import { connectMobileHost, MobileActionError, MobileConnection, MobileConnectionError, randomHex } from './connection';
import {
  CACHED_THREAD_MESSAGE_LIMIT, ConversationCache, TEXT_SEND_ATTEMPT_LIMIT, type CachedMobileSnapshot, type CachedMobileThread, type MobileCacheScope,
  type RecentActivity, type RecentConversationState, type TextSendAttempt
} from './conversationCache';
import { appendShare } from './shareDraft';
import { conversationTranscript } from './conversationTranscript';
import { forgetHost, markHostRevoked, readHosts, saveHost, updateHostSignalRoutes } from './credentials';
import { BACKGROUND_IMAGE_MAX_BYTES, ReceivedImages } from './receivedImages';
import { MOBILE_DRAFT_TEXT_LIMIT, UnconfirmedActionError, type MobileDevice, type MobileDraftAttachment, type MobileModel, type MobileOpenThread, type MobileThreadRef } from './model';

const SNAPSHOT_INTERVAL = 6_000;
const THREAD_INTERVAL = 1_300;
const BACKGROUND_INTERVAL = 30_000;
const SAVED_HANDSHAKE_LIMIT = 3;
const BACKGROUND_HANDSHAKE_LIMIT = 2;
const BACKGROUND_SNAPSHOT_LIMIT = 2;
const BACKGROUND_THREAD_LIMIT = 2;
const BACKGROUND_THREAD_PAGES = 2;
const BACKGROUND_IMAGE_LOOKBACK = 4;
const BACKGROUND_IMAGE_QUEUE_LIMIT = 16;
const BACKGROUND_IMAGE_RETRY_DELAY = 120_000;
const MAX_HISTORY_CATCHUP_PAGES = 3;
const THREAD_CACHE_RETRY_DELAY = 5_000;
const DRAFT_WRITE_DELAY = 220;
const DRAFT_MEMORY_ENTRIES = 64;
const RECENT_STATE_LIMIT = 256;
const MUTATION_CONNECTION_WAIT_MS = 40_000;
const DRAFT_CONNECTION_ERROR = '电脑未连接，当前操作已保留。';

interface TextDraft {
  ref: MobileThreadRef;
  text?: string;
  revision: number;
  savedRevision: number;
  timer?: ReturnType<typeof setTimeout>;
  writing?: Promise<void>;
  error?: string;
}
const NO_ATTACHMENTS: readonly MobileDraftAttachment[] = [];

interface AttachmentDraft {
  files?: readonly MobileDraftAttachment[];
  pending?: Promise<unknown>;
}

interface RecentState {
  dismissed: Map<string, number>;
  pinned: Set<string>;
  activity: Map<string, RecentActivity>;
  unreadAfter: Map<string, number>;
  emptyTargets: Set<string>;
  observation?: number;
}

type ConversationActivity = Pick<MobileConversation, 'updatedAt' | 'preview'>;

interface DeviceSlot {
  invite: MobileInvite;
  preferredEndpoint?: string;
  pendingSignalRoutes?: MobileInvite;
  writingSignalRoutes?: MobileInvite;
  scope: MobileCacheScope;
  view: MobileDevice;
  recent: RecentState;
  legacyBoardPreviews: Map<string, { activity?: ConversationActivity }>;
  deniedThreads: Set<string>;
  recentWrites: Promise<void>;
  observation: number;
  snapshotVersion?: string;
  snapshotRevision?: string;
  snapshotConnection?: MobileConnection;
  backgroundActivity: Map<string, { updatedAt: number; preview: string; retryAt?: number }>;
  backgroundImages: Map<string, BackgroundImage>;
  attempt?: AbortController;
  handshake?: QueuedHandshake;
  connection?: MobileConnection;
  scan?: PendingRead;
  nextAttempt: number;
  recovery?: ReturnType<typeof setTimeout>;
  failures: number;
  uncertain: Map<string, string>;
  mutations: Map<string, Promise<void>>;
  sendWrites: Map<string, Promise<unknown>>;
  attachmentDrafts: Map<string, AttachmentDraft>;
  textDrafts: Map<string, TextDraft>;
}

interface QueuedHandshake {
  slot: DeviceSlot;
  attempt: AbortController;
  priority: boolean;
  lease?: AbortSignal;
  work: Promise<void>;
  finish: () => void;
}

interface ReadOwner {
  lease?: AbortSignal;
}

interface PendingRead {
  owner: ReadOwner;
  work: Promise<void>;
}

interface QueuedScan extends PendingRead {
  connection: MobileConnection;
  finish: () => void;
}

interface PendingThreadCache {
  slot: DeviceSlot;
  thread: CachedMobileThread;
  version: string;
  writing: boolean;
  retryAt: number;
}

interface LoadedHistory {
  data?: MobileThread;
  paged: boolean;
  historyCheckpoints: ReadonlyMap<string, number>;
  cachedFirstMessageId?: string;
}

interface BackgroundThread {
  slot: DeviceSlot;
  connection: MobileConnection;
  ref: MobileThreadRef;
  summary: MobileConversation;
  firstCache: boolean;
  attempt: AbortController;
}

interface BackgroundThreadRound {
  lease: AbortSignal;
  epoch: number;
  jobs: BackgroundThread[];
  active: number;
  scanned: Set<DeviceSlot>;
  openImageChecked?: boolean;
  openImageDetail?: Detail;
  imageUsed?: boolean;
}

type ImageAction = Extract<MobileAction, { type: 'image' }>;

interface BackgroundImage {
  action: ImageAction;
  summary: MobileConversation;
  retryAt: number;
}

type ThreadActivity = Pick<MobileThread, 'turnState' | 'queuedCount'>;

interface Detail {
  view: MobileOpenThread;
  openedFromBoard?: boolean;
  read?: PendingRead;
  lastLiveRead?: ReadOwner;
  paging?: Promise<void>;
  cacheRead?: Promise<void>;
  cachedFirstMessageId?: string;
  historyCheckpoints: Map<string, number>;
  paged: boolean;
  latestPageVersion?: string;
  latestPageRevision?: ThreadActivity & { connection: MobileConnection; value: string };
  feedback?: ThreadActivity & { connection: MobileConnection; delivery?: MobileOpenThread['delivery'] };
  hiddenHistory?: { connection: MobileConnection; epoch: number; head: string; before: number };
  savedVersion?: string;
  pendingCache?: PendingThreadCache;
}

function rememberHistoryCheckpoint(checkpoints: Map<string, number>, page: MobileThread): void {
  const first = page.messages[0]?.id;
  if (first && page.olderThan !== undefined && Number.isSafeInteger(page.olderThan) && page.olderThan > 0) {
    checkpoints.set(first, page.olderThan);
  }
}

function loadedThreadCache(record: CachedMobileThread) {
  const { historyCheckpoints, turnState, queuedCount, ...visible } = record;
  const data = historyCheckpoints || turnState !== undefined || queuedCount !== undefined ? visible : record;
  return { data, historyCheckpoints: new Map(historyCheckpoints), paged: data.olderThan !== undefined,
    cachedFirstMessageId: data.olderThan === undefined ? data.messages[0]?.id : undefined };
}

function threadForCache(data: MobileThread, checkpoints: Map<string, number>): CachedMobileThread {
  if (checkpoints.size) {
    const cacheableIds = new Set(data.messages.slice(-CACHED_THREAD_MESSAGE_LIMIT).map(message => message.id));
    for (const id of checkpoints.keys()) if (!cacheableIds.has(id)) checkpoints.delete(id);
  }
  const { turnState: _turnState, queuedCount: _queuedCount, ...cached } = data;
  return { ...cached, historyCheckpoints: checkpoints.size ? [...checkpoints] : undefined };
}

function sameTarget(a: MobileThreadRef, b: MobileThreadRef): boolean {
  return a.hostId === b.hostId && a.kind === b.kind && a.id === b.id;
}

function targetKey(ref: Pick<MobileThreadRef, 'kind' | 'id'>): string {
  return JSON.stringify([ref.kind, ref.id]);
}

function recentConversation(item: MobileConversation): boolean {
  return item.excludeFromRecents !== true && !item.archived && (item.hasMessages ?? Boolean(item.preview?.trim()));
}

function recentPreview(item: Pick<MobileConversation, 'preview'>): string {
  return item.preview?.trim().slice(0, 280) ?? '';
}

function sameActivity(first: ConversationActivity, second: ConversationActivity): boolean {
  return first.updatedAt === second.updatedAt && recentPreview(first) === recentPreview(second);
}

function backgroundImageKey({ target, messageId, imageId }: ImageAction): string {
  return JSON.stringify([target.kind, target.id, messageId, imageId]);
}

function recentHostImages(data: MobileThread): ImageAction[] {
  const images: ImageAction[] = [];
  for (const message of data.messages.slice(-BACKGROUND_IMAGE_LOOKBACK).reverse()) {
    for (const image of message.images ?? []) {
      if (!MOBILE_CREDENTIAL_ID.test(image.id) || (image.source !== undefined && image.source !== `muster-mobile-image:${image.id}`)) continue;
      images.push({ type: 'image', target: data.target, messageId: message.id, imageId: image.id });
      if (images.length >= BACKGROUND_IMAGE_LOOKBACK) return images;
    }
  }
  return images;
}

function coversRecentActivity(data: MobileThread | undefined, updatedAt: number, preview: string): boolean {
  return !!data?.messages.length && (data.updatedAt > updatedAt ||
    (data.updatedAt === updatedAt && recentPreview(data) === preview));
}

function restoreRecentState(state?: RecentConversationState): RecentState {
  return {
    dismissed: new Map(state?.entries),
    pinned: new Set(state?.pinned),
    unreadAfter: new Map(state?.unreadAfter),
    activity: new Map(state?.activity?.map(row => [row[0], row])),
    emptyTargets: new Set(state?.emptyTargets),
    observation: state?.observation,
  };
}

function dismissRecentAt(state: RecentState, key: string, updatedAt: number): RecentState {
  if (state.dismissed.get(key) === updatedAt) return state;
  const dismissed = new Map(state.dismissed);
  dismissed.delete(key);
  dismissed.set(key, updatedAt);
  return { ...state, dismissed: new Map([...dismissed].slice(-RECENT_STATE_LIMIT)) };
}

function preferEndpoint(endpoints: string[], connected: string): string[] {
  return endpoints[0] === connected ? endpoints : [connected, ...endpoints.filter(endpoint => endpoint !== connected)];
}

function matchingRouteList(current: readonly string[], updated: readonly string[]): boolean {
  return current.length === updated.length && current.every((value, index) => value === updated[index]);
}

function withSignalRoutes(invite: MobileInvite, routes?: MobileSignalRoutes): MobileInvite {
  if (!routes || (matchingRouteList(invite.endpoints, routes.endpoints) &&
      matchingRouteList(invite.stunUrls ?? [], routes.stunUrls))) return invite;
  const next = { ...invite, endpoints: routes.endpoints, stunUrls: routes.stunUrls };
  // The updated addresses must fit the same version-1 credential on disk.
  return parseMobileInvite(formatMobileInvite(next)) ? next : invite;
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function draftHash(text: string): string {
  return Buffer.from(sha256(Buffer.from(text, 'utf8'))).toString('hex');
}

function mergeMessages(older: MobileMessage[], newer: MobileMessage[]): MobileMessage[] {
  const byId = new Map(older.map(item => [item.id, item]));
  for (const item of newer) byId.set(item.id, item);
  return [...byId.values()];
}

async function readDeviceSnapshot(connection: MobileConnection, knownRevision?: string, signal?: Pick<AbortSignal, 'aborted'>): Promise<{
  data?: MobileSnapshot; revision?: string;
}> {
  const unexpected = () => new MobileConnectionError(t('电脑返回了不受支持的设备资料。'), 'protocol');
  if (!connection.supportsSnapshotPages) {
    const data = await connection.request({ type: 'snapshot' });
    if (data.type !== 'snapshot') throw unexpected();
    return { data };
  }
  const data: MobileSnapshot = { type: 'snapshot', agents: [], conversations: [] };
  let bytes = 0;
  let cursor: string | undefined;
  let revision: string | undefined;
  const visited = new Set<string>();
  for (let index = 0; index < MOBILE_SNAPSHOT_MAX_PAGES; index++) {
    if (signal?.aborted) throw new MobileConnectionError(t('同步已取消。'));
    const page = await connection.request(cursor ? { type: 'snapshotPage', cursor } : { type: 'snapshotPage', revision: knownRevision });
    if (page.type !== 'snapshotPage' || typeof page.revision !== 'string' || !MOBILE_SNAPSHOT_REVISION.test(page.revision) ||
        (revision !== undefined && page.revision !== revision)) throw unexpected();
    revision = page.revision;
    if (page.unchanged) {
      if (index !== 0 || revision !== knownRevision || page.cursor !== undefined) throw unexpected();
      return { revision };
    }
    const size = Buffer.byteLength(JSON.stringify(page));
    bytes += size;
    if (size > MOBILE_SNAPSHOT_PAGE_BYTES || bytes > MOBILE_SNAPSHOT_MAX_BYTES + 512 * MOBILE_SNAPSHOT_MAX_PAGES ||
        !Array.isArray(page.agents) || !Array.isArray(page.conversations)) throw unexpected();
    data.agents.push(...page.agents);
    data.conversations.push(...page.conversations);
    cursor = page.cursor;
    if (cursor === undefined) return { data, revision };
    if (typeof cursor !== 'string' || !MOBILE_CREDENTIAL_ID.test(cursor) || visited.has(cursor)) throw unexpected();
    visited.add(cursor);
  }
  throw unexpected();
}

let mediaVersion = 0;
function newSlot(invite: MobileInvite): DeviceSlot {
  return {
    invite,
    scope: { hostId: invite.host.id, credentialId: invite.credentialId },
    view: { ...invite.host,
      notificationKey: draftHash(JSON.stringify([invite.host.id, invite.credentialId])),
      mediaVersion: ++mediaVersion, state: 'offline', agents: [], conversations: [] },
    recent: restoreRecentState(),
    legacyBoardPreviews: new Map(),
    deniedThreads: new Set(),
    backgroundActivity: new Map(),
    backgroundImages: new Map(),
    recentWrites: Promise.resolve(),
    observation: 0,
    nextAttempt: 0,
    failures: 0,
    uncertain: new Map(),
    mutations: new Map(),
    sendWrites: new Map(),
    textDrafts: new Map(),
    attachmentDrafts: new Map()
  };
}

export class MobileController {
  private readonly slots = new Map<string, DeviceSlot>();
  private readonly handshakeQueue = new Map<DeviceSlot, QueuedHandshake>();
  private activeHandshakes = 0;
  private activeBackgroundHandshakes = 0;
  private readonly scanQueue = new Map<DeviceSlot, QueuedScan>();
  private activeBackgroundScans = 0;
  private backgroundThreadRound?: BackgroundThreadRound;
  private backgroundThreadHost = 0;
  private backgroundImageRound?: BackgroundThreadRound;
  private backgroundImageHost = 0;
  private backgroundImage?: { slot: DeviceSlot; candidate: BackgroundImage; attempt: AbortController };
  private readonly cache = new ConversationCache();
  private readonly images = new ReceivedImages(this.cache);
  private readonly listeners = new Set<() => void>();
  private detail?: Detail;
  private active = false;
  private backgroundLease?: AbortController;
  private networkRoute?: string | null;
  private networkEpoch = 0;
  private begun?: Promise<void>;
  private snapshotTimer?: ReturnType<typeof setInterval>;
  private threadTimer?: ReturnType<typeof setInterval>;
  private ready = false;
  private refreshing = false;
  private error?: string;
  private pairing = new Map<string, AbortController>();
  private view: MobileModel = this.materialize();

  constructor(private readonly readNetworkRoute: () => string | null | undefined = () => undefined) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly getSnapshot = (): MobileModel => this.view;

  private readonly loadImage = (ref: MobileThreadRef, messageId: string, imageId: string) =>
    this.receiveImage(ref.hostId, { type: 'image', target: { kind: ref.kind, id: ref.id }, messageId, imageId });

  private readonly loadWorkspaceAvatar = (hostId: string, workspaceId: string, imageId: string) =>
    this.receiveImage(hostId, { type: 'workspaceAvatar', target: { kind: 'agent', id: workspaceId }, imageId });

  private receiveImage(hostId: string, action: Extract<MobileAction, { type: 'image' | 'workspaceAvatar' }>): Promise<string> {
    const slot = this.slots.get(hostId);
    const unavailable = () => new Error(t('已无法访问这张图片。'));
    if (!slot) return Promise.reject(unavailable());
    const authorized = () => this.slots.get(hostId) === slot && slot.view.state !== 'revoked' && !slot.deniedThreads.has(targetKey(action.target));
    if (!authorized()) return Promise.reject(unavailable());
    const request = slot.connection?.online ? (part: typeof action) => {
      if (!authorized()) throw unavailable();
      const connection = slot.connection;
      if (!connection?.online) throw new Error(t('电脑离线，请连接后重试。'));
      return connection.request(part);
    } : undefined;
    return this.images.load(slot.scope, action, request).then(uri => {
      if (!authorized()) throw unavailable();
      return uri;
    });
  }

  start(): Promise<void> {
    return this.begun ??= this.initialize();
  }

  setForeground(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      for (const job of this.backgroundThreadRound?.jobs ?? []) job.attempt.abort();
      this.backgroundImageRound = undefined;
      this.backgroundImage?.attempt.abort();
      // Revalidate in the foreground even when the same channel survived.
      if (this.detail) {
        this.detail.feedback = undefined;
        this.detail.read = undefined;
      }
    }
    this.schedulePolling();
    if (this.detail) this.publish();
    if (!active) {
      for (const slot of this.slots.values()) {
        clearTimeout(slot.recovery);
        slot.recovery = undefined;
        for (const draft of slot.textDrafts.values()) this.flushDraft(slot, draft);
      }
      return;
    }
    for (const slot of this.slots.values()) {
      if (slot.view.state !== 'revoked') {
        slot.nextAttempt = 0;
        this.persistSignalRoutes(slot);
      }
    }
    if (this.detail) this.markRecentRead(this.detail);
    void this.pollDevices(false);
    void this.readActiveThread();
  }

  setKeepConnected(enabled: boolean, refreshOnStart = false): void {
    const previous = this.backgroundLease;
    if (Boolean(previous) === enabled) return;
    this.backgroundLease = enabled ? new AbortController() : undefined;
    if (previous) {
      previous.abort();
      for (const [slot, queued] of this.scanQueue) {
        if (queued.owner.lease === previous.signal) this.cancelQueuedScan(slot);
      }
      let changed = false;
      for (const slot of this.slots.values()) {
        if (slot.handshake?.lease !== previous.signal) continue;
        this.cancelHandshake(slot.handshake);
        if (slot.view.state === 'connecting') {
          slot.view = { ...slot.view, state: 'offline' };
          changed = true;
        }
      }
      if (changed) this.publish();
    }
    this.schedulePolling(false);
    if (refreshOnStart && !this.active && this.backgroundLease) void this.pollDevices(false, this.backgroundLease.signal);
  }

  updateNetworkRoute(route: string | null | undefined): void {
    if (route === undefined || route === this.networkRoute) return;
    const initial = this.networkRoute === undefined;
    this.networkRoute = route;
    if (initial && route !== null) return;
    this.networkEpoch++;
    for (const job of this.backgroundThreadRound?.jobs ?? []) job.attempt.abort();
    this.backgroundImage?.attempt.abort();
    const lease = this.active ? undefined : this.backgroundLease?.signal;
    const reconnecting = route !== null && this.ready && (this.active || !!lease);
    const visibleHost = this.detail?.view.ref.hostId;
    for (const slot of this.slots.values()) {
      if (slot.view.state === 'revoked') continue;
      this.detach(slot);
      slot.attempt = undefined;
      slot.handshake = undefined;
      slot.scan = undefined;
      slot.nextAttempt = 0;
      slot.failures = 0;
      slot.view = {
        ...slot.view,
        state: reconnecting && slot.invite.host.id === visibleHost ? 'connecting' : 'offline',
        error: route === null ? t('手机当前未连接网络。') : undefined,
      };
    }
    if (this.detail) {
      this.detail.read = undefined;
      this.detail.paging = undefined;
      this.detail.hiddenHistory = undefined;
    }
    this.publish();
    if (reconnecting) {
      void this.pollDevices(false, lease);
      if (!lease) void this.readActiveThread();
    }
  }

  private schedulePolling(cancelIdleQueue = true): void {
    clearInterval(this.snapshotTimer);
    clearInterval(this.threadTimer);
    if (this.active || this.backgroundLease) {
      this.snapshotTimer = setInterval(() => {
        const epoch = this.networkEpoch;
        this.updateNetworkRoute(this.readNetworkRoute());
        // A route change cancels the old reads and starts a new round if connected.
        if (this.networkEpoch !== epoch) return;
        const lease = this.active ? undefined : this.backgroundLease?.signal;
        if (!this.active && !lease) return;
        void this.pollDevices(false, lease);
      }, this.active ? SNAPSHOT_INTERVAL : BACKGROUND_INTERVAL);
    } else if (cancelIdleQueue) {
      for (const slot of this.scanQueue.keys()) this.cancelQueuedScan(slot);
      let changed = false;
      for (const { slot, priority } of this.handshakeQueue.values()) {
        if (priority) continue;
        this.cancelQueuedHandshake(slot);
        if (slot.view.state === 'connecting') {
          slot.view = { ...slot.view, state: 'offline' };
          changed = true;
        }
      }
      if (changed) this.publish();
    }
    if (this.active) {
      this.threadTimer = setInterval(() => void this.readActiveThread(), THREAD_INTERVAL);
    }
  }

  private async initialize(): Promise<void> {
    try {
      for (const invite of await readHosts()) this.slots.set(invite.host.id, newSlot(invite));
      const slots = [...this.slots.values()];
      await this.cache.initialize(slots.map(slot => slot.scope));
      await Promise.all(slots.map(async slot => {
        const [snapshot, recent] = await Promise.all([
          this.cache.readSnapshot(slot.scope), this.cache.readRecentState(slot.scope)
        ]);
        slot.recent = restoreRecentState(recent);
        slot.observation = Math.max(snapshot?.observation ?? 0, recent?.observation ?? 0);
        if (snapshot) this.setSnapshot(slot, snapshot, false);
      }));
    } catch {
      this.error = t('无法读取已配对的电脑。请解锁手机后重新打开 Muster。');
    } finally {
      this.ready = true;
      this.publish();
      if (this.active) void this.pollDevices(false);
    }
  }

  private materialize(): MobileModel {
    const detail = this.detail;
    const threadSlot = detail && this.slots.get(detail.view.ref.hostId);
    const feedback = this.active && detail?.feedback?.connection === threadSlot?.connection &&
      threadSlot?.view.state === 'online' && !detail?.view.error ? detail?.feedback : undefined;
    const recent = [...this.slots.values()].flatMap(({ view, recent: state, legacyBoardPreviews }) => [...view.agents, ...view.conversations]
      .filter(item => {
        if (!recentConversation(item)) return false;
        const key = targetKey(item.target);
        const boardPreview = legacyBoardPreviews.get(key);
        return (state.dismissed.get(key) ?? -1) < item.updatedAt &&
          (!boardPreview || (boardPreview.activity !== undefined && !sameActivity(boardPreview.activity, item)));
      })
      .map(item => {
        const key = targetKey(item.target);
        return { ref: { hostId: view.id, ...item.target }, title: item.title, updatedAt: item.updatedAt,
          pinned: state.pinned.has(key), unread: state.activity.get(key)?.[3] ?? false };
      }));
    recent.sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, getMobileLocale()));
    return {
      ready: this.ready, refreshing: this.refreshing, error: this.error,
      devices: [...this.slots.values()].map(slot => slot.view), recent: recent.map(item => item.ref),
      pinnedRecent: recent.filter(item => item.pinned).map(item => item.ref),
      unreadRecent: recent.filter(item => item.unread).map(item => item.ref),
      thread: detail && { ...detail.view, turnState: feedback?.turnState, queuedCount: feedback?.queuedCount, delivery: feedback?.delivery },
      refresh: ref => ref ? this.refreshThread(ref) : this.refresh(),
      pair: invite => this.pair(invite),
      removeHost: id => this.removeHost(id),
      retryHost: id => this.retryHost(id),
      openThread: (ref, options) => this.openThread(ref, options?.fromBoard),
      acceptShare: (ref, share) => this.acceptShare(ref, share),
      removeRecent: ref => this.removeRecent(ref),
      setRecentPinned: (ref, pinned) => this.setRecentPinned(ref, pinned),
      setRecentUnread: (ref, unread) => this.setRecentUnread(ref, unread),
      draftStatus: ref => {
        const slot = this.slots.get(ref.hostId);
        const key = targetKey(ref);
        if (!slot || slot.view.state === 'revoked' || slot.deniedThreads.has(key)) return { text: false, attachments: false };
        const text = slot.textDrafts.get(key)?.text;
        const files = slot.attachmentDrafts.get(key)?.files;
        const stored = text === undefined || files === undefined ? this.cache.draftStatus?.(slot.scope, ref) : undefined;
        return { text: text === undefined ? !!stored?.text : !!text.trim(),
          attachments: files === undefined ? !!stored?.attachments : !!files.length };
      },
      closeThread: () => this.closeThread(),
      loadOlder: ref => this.loadOlder(ref),
      loadImage: this.loadImage,
      loadWorkspaceAvatar: this.loadWorkspaceAvatar,
      send: (ref, text, attachments) => this.send(ref, text, attachments),
      draftText: ref => this.slots.get(ref.hostId)?.textDrafts.get(targetKey(ref))?.text,
      rememberDraftText: (ref, text) => {
        if (threadSlot?.invite.host.id === ref.hostId) this.rememberDraftText(threadSlot, ref, text);
      },
      setModel: (ref, modelId) => this.mutate(ref, { type: 'setModel', target: { id: ref.id, kind: ref.kind }, modelId }),
      draftAttachments: ref => this.slots.get(ref.hostId)?.attachmentDrafts.get(targetKey(ref))?.files ?? NO_ATTACHMENTS,
      rememberDraftAttachments: (ref, attachments) => this.rememberDraftAttachments(ref, attachments),
      approve: (ref, approvalId, approved) => this.mutate(ref, {
        type: 'approve', target: { id: ref.id, kind: ref.kind }, approvalId, approved
      }),
      answer: (ref, questionId, answer) => this.answer(ref, questionId, answer)
    };
  }

  private publish(): void {
    this.view = this.materialize();
    for (const listener of this.listeners) listener();
  }

  private async pair(raw: string): Promise<void> {
    await this.start();
    const code = parseMobilePairingCode(raw);
    if (!code) throw new Error(t('这个配对码不是此版本支持的 Muster 配对短码。请从更新后的电脑重新生成。'));
    const decode = (value: string) => Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const ids = decode(code.pairingId).toString('hex');
    const endpoints = [code.endpoint, ...(code.alternates ?? [])];
    const regional = endpoints.some(endpoint => new URL(endpoint).origin === MOBILE_CN_ORIGIN);
    const invite = {
      host: { id: ids.slice(0, 32) },
      credentialId: ids.slice(32),
      secret: decode(code.exchangeToken).toString('hex'),
      endpoints,
      stunUrls: regional ? [MOBILE_CN_STUN, MOBILE_DEFAULT_PUBLIC_STUN]
        : endpoints.some(url => url.startsWith('https://')) ? [MOBILE_DEFAULT_PUBLIC_STUN] : []
    };
    const id = invite.host.id;
    if (this.pairing.has(id)) throw new Error(t('正在配对这台电脑，请稍等。'));
    const attempt = new AbortController();
    const epoch = this.networkEpoch;
    this.pairing.set(id, attempt);
    let connection: MobileConnection | undefined;
    let preservePendingRoutes: ((routes: MobileSignalRoutes | undefined) => void) | undefined;
    const closePending = () => {
      const pending = connection;
      connection = undefined;
      if (!pending) return;
      preservePendingRoutes?.(pending.signalRoutes);
      pending.close();
    };
    try {
      const result = await connectMobileHost(invite, attempt.signal, true);
      connection = result.connection;
      if (!result.pairedSecret || result.pairedSecret === invite.secret) {
        throw new MobileConnectionError(t('电脑未提供新的授权凭据，请更新电脑端并重新生成配对码。'), 'protocol');
      }
      const saved = withSignalRoutes({
        ...invite, host: result.host, secret: result.pairedSecret,
        endpoints: preferEndpoint(invite.endpoints, result.endpoint)
      }, connection.signalRoutes);
      await saveHost(saved);
      const previous = this.slots.get(id);
      if (previous) {
        this.detach(previous);
        this.discardDrafts(previous);
        this.images.forgetScope(previous.scope);
        void this.cache.forget(previous.scope).catch(() => {});
        if (this.detail?.view.ref.hostId === id) this.detail = undefined;
      }
      const slot = newSlot(saved);
      slot.preferredEndpoint = result.endpoint;
      this.cache.allow(slot.scope);
      this.slots.set(id, slot);
      this.applySignalRoutes(slot, connection.signalRoutes);
      preservePendingRoutes = routes => {
        if (!slot.connection) this.applySignalRoutes(slot, routes);
      };
      if (previous) this.publish();
      const resumePairing = async () => {
        closePending();
        if (this.slots.get(id) !== slot) return;
        this.publish();
        await this.scan(slot, true, true);
      };
      if (this.networkEpoch !== epoch || this.networkRoute === null) {
        await resumePairing();
        return;
      }
      slot.attempt = attempt;
      attempt.signal.addEventListener('abort', closePending, { once: true });
      try {
        const { data, revision } = await readDeviceSnapshot(connection, undefined, attempt.signal);
        if (this.slots.get(id) !== slot) return;
        if (this.networkEpoch !== epoch) {
          await resumePairing();
          return;
        }
        if (!data) throw new MobileConnectionError(t('电脑未返回初始列表。'), 'protocol');
        this.attach(slot, connection, data, revision);
        connection = undefined;
      } catch (error) {
        if (this.networkEpoch !== epoch) await resumePairing();
        else this.markUnavailable(slot, error);
      } finally {
        if (slot.attempt === attempt) slot.attempt = undefined;
      }
    } finally {
      attempt.signal.removeEventListener('abort', closePending);
      closePending();
      this.pairing.delete(id);
    }
  }

  private async removeHost(id: string): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) return;
    if (this.pairing.has(id)) throw new Error(t('电脑正在重新配对，请稍后移除。'));
    await forgetHost(id);
    if (this.slots.get(id) !== slot) return;
    this.slots.delete(id);
    this.detach(slot);
    this.discardDrafts(slot);
    this.images.forgetScope(slot.scope);
    void this.cache.forget(slot.scope).catch(() => {});
    if (this.detail?.view.ref.hostId === id) this.detail = undefined;
    this.publish();
  }

  private detach(slot: DeviceSlot): void {
    clearTimeout(slot.recovery);
    slot.recovery = undefined;
    if (this.backgroundImage?.slot === slot) this.backgroundImage.attempt.abort();
    this.cancelQueuedHandshake(slot);
    this.cancelQueuedScan(slot);
    slot.attempt?.abort();
    if (slot.connection) {
      slot.connection.onClose = undefined;
      slot.connection.onSignalRoutes = undefined;
      slot.connection.close();
      slot.connection = undefined;
    }
  }

  private attach(slot: DeviceSlot, connection: MobileConnection, snapshot?: MobileSnapshot, revision?: string): void {
    clearTimeout(slot.recovery);
    slot.recovery = undefined;
    slot.connection = connection;
    slot.failures = 0;
    slot.nextAttempt = 0;
    const lost = (error: Error) => {
      if (slot.connection !== connection) return;
      connection.onSignalRoutes = undefined;
      slot.connection = undefined;
      this.markUnavailable(slot, error);
    };
    connection.onClose = lost;
    this.applySignalRoutes(slot, connection.signalRoutes);
    if (!connection.online) {
      lost(new MobileConnectionError(t('电脑已断开，请重新连接。')));
      return;
    }
    slot.view = { ...slot.view, ...slot.invite.host, state: 'online', error: undefined, diagnostics: connection.diagnostics };
    connection.onSignalRoutes = routes => {
      if (this.slots.get(slot.invite.host.id) === slot && slot.connection === connection && connection.online) {
        this.applySignalRoutes(slot, routes);
      }
    };
    slot.snapshotRevision = revision;
    slot.snapshotConnection = snapshot ? connection : undefined;
    if (snapshot) this.setSnapshot(slot, snapshot);
    this.publish();
  }

  private applySignalRoutes(slot: DeviceSlot, routes?: MobileSignalRoutes): void {
    if (this.slots.get(slot.invite.host.id) !== slot || slot.view.state === 'revoked') return;
    const invite = withSignalRoutes(slot.invite, routes);
    if (invite !== slot.invite) {
      slot.invite = invite;
      slot.pendingSignalRoutes = invite;
    }
    this.persistSignalRoutes(slot);
  }

  private persistSignalRoutes(slot: DeviceSlot): void {
    const invite = slot.pendingSignalRoutes;
    if (!invite || slot.writingSignalRoutes === invite) return;
    slot.writingSignalRoutes = invite;
    void updateHostSignalRoutes(invite).then(() => {
      if (slot.pendingSignalRoutes === invite) slot.pendingSignalRoutes = undefined;
    }).catch(() => {
      // Secure Store may be locked during background work. Keep using the
      // newest authenticated addresses and retry on attach or foreground.
    }).finally(() => {
      if (slot.writingSignalRoutes === invite) slot.writingSignalRoutes = undefined;
    });
  }

  private setSnapshot(slot: DeviceSlot, cached: CachedMobileSnapshot, persist = true): void {
    const { observation: storedObservation, syncedAt: cachedAt, ...snapshot } = cached;
    const syncedAt = persist ? Date.now() : cachedAt;
    slot.view = { ...slot.view, syncedAt, agents: snapshot.agents, conversations: snapshot.conversations };
    const version = JSON.stringify(snapshot);
    if (slot.snapshotVersion !== version) {
      const observed = slot.snapshotVersion !== undefined;
      if (persist) {
        const observation = ++slot.observation;
        void this.cache.writeSnapshot(slot.scope, { ...snapshot, observation, syncedAt });
        void this.updateRecent(slot, state => ({ ...this.observeRecent(slot, state, snapshot, observed), observation })).catch(() => {});
      } else {
        const recentObservation = slot.recent.observation;
        const ahead = storedObservation !== undefined && recentObservation !== undefined
          ? storedObservation > recentObservation : undefined;
        // The two files commit independently. Only a newer cached snapshot
        // can update already recorded activity when both observations are known.
        if (ahead !== false) {
          slot.recent = this.observeRecent(slot, slot.recent, snapshot, false, ahead ? 'ahead' : 'legacy');
          if (storedObservation !== undefined) slot.recent = { ...slot.recent, observation: storedObservation };
        }
      }
    }
    slot.snapshotVersion = version;
  }

  private markUnavailable(slot: DeviceSlot, error: unknown): void {
    if (this.slots.get(slot.invite.host.id) !== slot) return;
    slot.failures += 1;
    const revoked = error instanceof MobileConnectionError && error.code === 'pairing';
    if (revoked) {
      try { markHostRevoked(slot.invite); }
      catch { void forgetHost(slot.invite.host.id, slot.scope.credentialId).catch(() => {}); }
      this.images.forgetScope(slot.scope);
      if (this.backgroundImage?.slot === slot) this.backgroundImage.attempt.abort();
      slot.backgroundImages.clear();
      this.discardDrafts(slot);
      void this.cache.forget(slot.scope).catch(() => {});
      slot.snapshotVersion = undefined;
      slot.snapshotRevision = undefined;
      slot.recent = restoreRecentState();
      slot.view = { ...slot.view, agents: [], conversations: [] };
      if (this.detail?.view.ref.hostId === slot.invite.host.id) {
        this.detail.pendingCache = undefined;
        this.detail.view = { ...this.detail.view, loading: false, data: undefined, draftDenied: true, draftSaveError: undefined, error: error.message };
      }
    }
    const backoff = this.active ? Math.min(12_000, 1_000 * 2 ** Math.min(slot.failures - 1, 4))
      : Math.min(60_000, 2_000 * 2 ** Math.min(slot.failures, 5));
    const delay = Math.round(backoff * (0.8 + Math.random() * 0.2));
    slot.nextAttempt = revoked ? Infinity : Date.now() + delay;
    clearTimeout(slot.recovery);
    if (!revoked && this.active && this.networkRoute !== null && slot.failures <= 3) {
      const epoch = this.networkEpoch;
      slot.recovery = setTimeout(() => {
        slot.recovery = undefined;
        if (this.active && epoch === this.networkEpoch && this.slots.get(slot.invite.host.id) === slot &&
            !slot.connection && !slot.handshake) void this.scan(slot, false);
      }, delay);
    }
    slot.view = {
      ...slot.view, state: revoked ? 'revoked' : 'offline',
      diagnostics: revoked ? undefined : error instanceof MobileConnectionError ? error.diagnostics : undefined,
      error: messageFor(error, t('电脑暂时无法连接。'))
    };
    this.publish();
  }

  private connect(slot: DeviceSlot, force: boolean, priority = true, lease?: AbortSignal): Promise<void> {
    if (lease?.aborted || this.networkRoute === null || this.slots.get(slot.invite.host.id) !== slot ||
        slot.view.state === 'revoked') return Promise.resolve();
    if (slot.connection?.online) return Promise.resolve();
    const existing = slot.handshake;
    if (existing) {
      // A foreground or explicit operation can share a background dial.
      if (!lease) existing.lease = undefined;
      if (this.handshakeQueue.has(slot) && priority && !existing.priority) {
        existing.priority = true;
        this.drainHandshakes();
        if (this.handshakeQueue.has(slot)) this.showConnecting(slot);
      }
      return existing.work;
    }
    if (slot.attempt && this.pairing.has(slot.invite.host.id)) return Promise.resolve();
    if (!force && Date.now() < slot.nextAttempt) return Promise.resolve();
    clearTimeout(slot.recovery);
    slot.recovery = undefined;
    const attempt = new AbortController();
    let finish!: () => void;
    const work = new Promise<void>(resolve => { finish = resolve; });
    slot.attempt = attempt;
    const handshake = { slot, attempt, priority, lease, work, finish };
    slot.handshake = handshake;
    this.handshakeQueue.set(slot, handshake);
    this.drainHandshakes();
    if (priority && this.handshakeQueue.has(slot)) this.showConnecting(slot);
    return work;
  }

  private showConnecting(slot: DeviceSlot): void {
    if (slot.view.state === 'connecting' && !slot.view.error) return;
    slot.view = { ...slot.view, state: 'connecting', error: undefined };
    this.publish();
  }

  private cancelQueuedHandshake(slot: DeviceSlot): void {
    const queued = this.handshakeQueue.get(slot);
    if (queued) this.cancelHandshake(queued);
  }

  private cancelHandshake({ slot, attempt, finish }: QueuedHandshake): void {
    this.handshakeQueue.delete(slot);
    slot.handshake = undefined;
    slot.attempt = undefined;
    attempt.abort();
    finish();
  }

  private drainHandshakes(): void {
    while (this.activeHandshakes < SAVED_HANDSHAKE_LIMIT) {
      let next: QueuedHandshake | undefined;
      for (const queued of this.handshakeQueue.values()) {
        if (queued.priority) {
          next = queued;
          break;
        }
        if (!next && this.activeBackgroundHandshakes < BACKGROUND_HANDSHAKE_LIMIT) next = queued;
      }
      if (!next) return;
      this.handshakeQueue.delete(next.slot);
      this.activeHandshakes++;
      if (!next.priority) this.activeBackgroundHandshakes++;
      void this.runHandshake(next);
    }
  }

  private async runHandshake({ slot, attempt, priority, finish }: QueuedHandshake): Promise<void> {
    let connection: MobileConnection | undefined;
    try {
      this.showConnecting(slot);
      if (attempt.signal.aborted) return;
      const { invite, preferredEndpoint } = slot;
      const dialing = preferredEndpoint && invite.endpoints.includes(preferredEndpoint)
        ? { ...invite, endpoints: preferEndpoint(invite.endpoints, preferredEndpoint) }
        : invite;
      const result = await connectMobileHost(dialing, attempt.signal);
      connection = result.connection;
      if (attempt.signal.aborted || this.slots.get(slot.invite.host.id) !== slot) return;
      slot.invite = { ...slot.invite, host: result.host };
      slot.preferredEndpoint = result.endpoint;
      // A verified grant makes known conversations usable independently of
      // the size or availability of the desktop's workspace list.
      this.attach(slot, connection);
      connection = undefined;
    } catch (error) {
      if (!attempt.signal.aborted) this.markUnavailable(slot, error);
    } finally {
      connection?.close();
      if (slot.attempt === attempt) {
        slot.attempt = undefined;
        slot.handshake = undefined;
      }
      this.activeHandshakes--;
      if (!priority) this.activeBackgroundHandshakes--;
      finish();
      this.drainHandshakes();
    }
  }

  private async scan(slot: DeviceSlot, force: boolean, priority = this.detail?.view.ref.hostId === slot.invite.host.id,
    lease?: AbortSignal): Promise<void> {
    const epoch = this.networkEpoch;
    if (!slot.connection?.online) await this.connect(slot, force, priority, lease);
    const connection = slot.connection;
    if (lease?.aborted || this.networkEpoch !== epoch || this.slots.get(slot.invite.host.id) !== slot || !connection?.online) return;
    const current = slot.scan;
    if (current && !current.owner.lease?.aborted) {
      if (!lease) current.owner.lease = undefined;
      return current.work;
    }
    const queued = this.scanQueue.get(slot);
    if (queued && !lease) queued.owner.lease = undefined;
    if (priority) {
      this.scanQueue.delete(slot);
      const work = this.syncDeviceSnapshot(slot, connection, queued?.owner ?? { lease });
      if (queued) void work.finally(queued.finish);
      return work;
    }
    if (queued) return queued.work;
    let finish!: () => void;
    const work = new Promise<void>(resolve => { finish = resolve; });
    this.scanQueue.set(slot, { connection, owner: { lease }, work, finish });
    this.drainScans();
    return work;
  }

  private cancelQueuedScan(slot: DeviceSlot): void {
    const queued = this.scanQueue.get(slot);
    if (!queued) return;
    this.scanQueue.delete(slot);
    queued.finish();
  }

  private drainScans(): void {
    for (const [slot, { connection, owner, finish }] of this.scanQueue) {
      if (this.activeBackgroundScans >= BACKGROUND_SNAPSHOT_LIMIT) return;
      this.scanQueue.delete(slot);
      if (owner.lease?.aborted || slot.connection !== connection || !connection.online) {
        finish();
        continue;
      }
      this.activeBackgroundScans++;
      void this.syncDeviceSnapshot(slot, connection, owner).finally(() => {
        this.activeBackgroundScans--;
        finish();
        this.drainScans();
      });
    }
  }

  private syncDeviceSnapshot(slot: DeviceSlot, connection: MobileConnection, owner: ReadOwner): Promise<void> {
    const lifetime = { get aborted() { return owner.lease?.aborted === true; } };
    const work = (async () => {
      try {
        const { data, revision } = await readDeviceSnapshot(connection, slot.snapshotRevision, lifetime);
        if (!lifetime.aborted && slot.connection === connection) {
          const hadError = !!slot.view.error;
          slot.view = { ...slot.view, syncedAt: Date.now(), error: undefined };
          slot.snapshotRevision = revision;
          slot.snapshotConnection = connection;
          if (data) this.setSnapshot(slot, data);
          if (data || hadError) this.publish();
        }
      } catch (error) {
        if (!lifetime.aborted && connection.online && slot.connection === connection) {
          slot.snapshotConnection = undefined;
          slot.view = { ...slot.view, error: messageFor(error, t('未能刷新电脑会话。')) };
          this.publish();
        }
      }
    })();
    slot.scan = { owner, work };
    void work.finally(() => { if (slot.scan?.work === work) slot.scan = undefined; });
    return work;
  }

  private async pollDevices(force: boolean, lease?: AbortSignal): Promise<void> {
    if (!this.ready || lease?.aborted) return;
    const epoch = this.networkEpoch;
    const slots = [...this.slots.values()];
    const detail = lease && !this.active ? this.detail : undefined;
    const openRead = detail ? this.readActiveThread(false, lease) : undefined;
    const previous = this.backgroundThreadRound;
    const round: BackgroundThreadRound | undefined = lease && this.backgroundThreadLeaseCurrent(lease, epoch) &&
      (!previous?.active || previous.lease !== lease || previous.epoch !== epoch)
      ? { lease, epoch, jobs: [], active: 0, scanned: new Set() } : undefined;
    if (round) {
      this.backgroundThreadRound = round;
      this.backgroundImageRound = round;
    }
    // Healthy peers should not wait behind a saved desktop whose handshake is
    // still trying other routes. When cold, start as soon as a first scan finishes.
    const connected = new Set(round ? slots.filter(slot => slot.connection?.online) : []);
    try {
      await Promise.all(slots.map(async slot => {
        await this.scan(slot, force, undefined, lease);
        if (round && this.backgroundThreadRound === round && this.backgroundThreadLeaseCurrent(round.lease, round.epoch)) {
          const pendingRecents = (slot.recent.observation ?? 0) < slot.observation ? slot.recentWrites : undefined;
          let existingReads: Promise<void> | undefined;
          round.scanned.add(slot);
          connected.delete(slot);
          if (!connected.size) {
            const openSlot = detail && this.slots.get(detail.view.ref.hostId);
            if (detail && openRead && openSlot && !round.openImageChecked && round.scanned.has(openSlot)) {
              round.openImageChecked = true;
              void openRead.then(() => this.offerOpenBackgroundImages(round, detail));
            }
            this.readBackgroundImage(round);
            existingReads = this.readBackgroundThreads(round);
          }
          // Cached bodies can start immediately. The first body of an unopened
          // conversation needs the current unread observation to finish saving.
          await Promise.all([existingReads, pendingRecents?.then(() => {
            if (!connected.size && this.backgroundThreadRound === round && this.backgroundThreadLeaseCurrent(round.lease, round.epoch)) {
              return this.readBackgroundThreads(round);
            }
          })]);
        }
      }));
    } finally {
      if (round && this.backgroundThreadRound === round) this.backgroundThreadRound = undefined;
    }
  }

  private backgroundThreadLeaseCurrent(lease: AbortSignal, epoch: number): boolean {
    return !this.active && !lease.aborted && this.backgroundLease?.signal === lease && this.networkEpoch === epoch;
  }

  private backgroundSummary(slot: DeviceSlot, { kind, id }: MobileTarget): MobileConversation | undefined {
    const row = (kind === 'agent' ? slot.view.agents : slot.view.conversations).find(row => row.target.id === id);
    return row && recentConversation(row) ? row : undefined;
  }

  private hasObservedUnreadBody(slot: DeviceSlot, summary: MobileConversation): boolean {
    const key = targetKey(summary.target);
    const activity = slot.recent.activity.get(key);
    return activity?.[3] === true && activity[4] === true && activity[1] === summary.updatedAt && activity[2] === recentPreview(summary) &&
      (slot.recent.dismissed.get(key) ?? -1) < summary.updatedAt;
  }

  private offerOpenBackgroundImages(round: BackgroundThreadRound, detail: Detail): void {
    const { ref, data, error, loading } = detail.view;
    const slot = this.slots.get(ref.hostId);
    const summary = slot && this.backgroundSummary(slot, ref);
    if (this.detail !== detail || !slot || !data || error || loading || !summary ||
        !coversRecentActivity(data, summary.updatedAt, recentPreview(summary))) return;
    round.openImageDetail = detail;
    this.offerBackgroundImages(round, slot, summary, data);
  }

  private offerBackgroundImages(round: BackgroundThreadRound, slot: DeviceSlot, summary: MobileConversation, data: MobileThread): void {
    const key = targetKey(summary.target);
    if (!recentConversation(summary) || this.backgroundImageRound !== round || !this.backgroundThreadLeaseCurrent(round.lease, round.epoch) ||
        !round.scanned.has(slot) || !slot.connection?.online || slot.snapshotConnection !== slot.connection ||
        this.slots.get(slot.scope.hostId) !== slot || slot.deniedThreads.has(key) || targetKey(data.target) !== key ||
        !this.cache.hasThread(slot.scope, summary.target)) return;
    const actions = recentHostImages(data).filter(action => !this.cache.hasMedia(slot.scope, action));
    const available = new Set(actions.map(backgroundImageKey));
    for (const [id, candidate] of slot.backgroundImages) {
      if (targetKey(candidate.action.target) === key && !available.has(id)) this.discardBackgroundImage(slot, id, candidate);
    }
    for (const action of actions) {
      const id = backgroundImageKey(action);
      const previous = slot.backgroundImages.get(id);
      if (previous && sameActivity(previous.summary, summary)) continue;
      if (previous) this.discardBackgroundImage(slot, id, previous);
      slot.backgroundImages.set(id, { action, summary, retryAt: previous?.retryAt ?? 0 });
    }
    while (slot.backgroundImages.size > BACKGROUND_IMAGE_QUEUE_LIMIT) {
      const [id, candidate] = slot.backgroundImages.entries().next().value!;
      this.discardBackgroundImage(slot, id, candidate);
    }
    this.readBackgroundImage(round);
  }

  private discardBackgroundImage(slot: DeviceSlot, id: string, candidate: BackgroundImage): void {
    if (this.backgroundImage?.slot === slot && this.backgroundImage.candidate === candidate) this.backgroundImage.attempt.abort();
    slot.backgroundImages.delete(id);
  }

  private readBackgroundImage(round: BackgroundThreadRound): void {
    if (this.backgroundImageRound !== round || round.imageUsed || !this.backgroundThreadLeaseCurrent(round.lease, round.epoch) ||
        (this.backgroundImage && !this.backgroundImage.attempt.signal.aborted)) return;
    const slots = [...this.slots.values()];
    for (let checked = 0; checked < slots.length; checked++) {
      const index = this.backgroundImageHost % slots.length;
      this.backgroundImageHost = (index + 1) % slots.length;
      const slot = slots[index]!;
      const connection = slot.connection;
      if (!round.scanned.has(slot) || !connection?.online || slot.snapshotConnection !== connection) continue;
      for (const [id, candidate] of slot.backgroundImages) {
        if (candidate.retryAt > Date.now()) continue;
        if (this.cache.hasMedia(slot.scope, candidate.action)) {
          this.discardBackgroundImage(slot, id, candidate);
          continue;
        }
        if (this.startBackgroundImage(round, slot, connection, id, candidate)) return;
      }
    }
  }

  private startBackgroundImage(round: BackgroundThreadRound, slot: DeviceSlot, connection: MobileConnection,
    id: string, candidate: BackgroundImage): boolean {
    const { action, summary } = candidate;
    const ref = { hostId: slot.scope.hostId, ...action.target };
    const detail = this.detail && sameTarget(this.detail.view.ref, ref) ? this.detail : undefined;
    if (detail && round.openImageDetail !== detail) return false;
    const attempt = new AbortController();
    const current = () => {
      if (attempt.signal.aborted || !this.backgroundThreadLeaseCurrent(round.lease, round.epoch) ||
          this.slots.get(ref.hostId) !== slot || slot.view.state !== 'online' || slot.connection !== connection ||
          slot.snapshotConnection !== connection || !connection.online || slot.deniedThreads.has(targetKey(ref)) ||
          slot.backgroundImages.get(id) !== candidate || !this.cache.hasThread(slot.scope, ref)) return false;
      const row = this.backgroundSummary(slot, ref);
      if (!row || !sameActivity(row, summary)) return false;
      const selected = this.detail && sameTarget(this.detail.view.ref, ref) ? this.detail : undefined;
      return selected === detail && (!detail || (!!detail.view.data &&
        recentHostImages(detail.view.data).some(action => backgroundImageKey(action) === id)));
    };
    if (!current()) return false;
    round.imageUsed = true;
    const work = { slot, candidate, attempt };
    this.backgroundImage = work;
    const cancel = () => attempt.abort();
    round.lease.addEventListener('abort', cancel, { once: true });
    void this.images.prefetch(slot.scope, action, part => {
      if (part.type !== 'image' || backgroundImageKey(part) !== id || !current()) {
        return Promise.reject(new MobileConnectionError(t('图片同步已取消。')));
      }
      return connection.request(part, undefined, { passive: true, signal: attempt.signal });
    }, attempt.signal, current, { remainingBytes: BACKGROUND_IMAGE_MAX_BYTES }).catch(() => false).then(complete => {
      if (current()) candidate.retryAt = complete ? Infinity : Date.now() + BACKGROUND_IMAGE_RETRY_DELAY;
    }).finally(() => {
      round.lease.removeEventListener('abort', cancel);
      if (this.backgroundImage === work) this.backgroundImage = undefined;
    });
    return true;
  }

  private chooseBackgroundThread(slot: DeviceSlot, jobs: readonly BackgroundThread[]): BackgroundThread | undefined {
    const connection = slot.connection;
    if (!connection?.online || slot.snapshotConnection !== connection) return undefined;
    const summaries = [...slot.view.agents, ...slot.view.conversations].filter(recentConversation)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECENT_STATE_LIMIT);
    for (const summary of summaries) {
      const ref = { hostId: slot.view.id, ...summary.target };
      const key = targetKey(ref);
      if (slot.deniedThreads.has(key) || (this.detail && sameTarget(this.detail.view.ref, ref)) ||
          jobs.some(job => sameTarget(job.ref, ref))) continue;
      const attempted = slot.backgroundActivity.get(key);
      if (attempted && attempted.updatedAt === summary.updatedAt && attempted.preview === recentPreview(summary) &&
          (attempted.retryAt === undefined || attempted.retryAt > Date.now())) continue;
      const firstCache = !this.cache.hasThread(slot.scope, ref);
      if (!firstCache || this.hasObservedUnreadBody(slot, summary)) {
        return { slot, connection, ref, summary, firstCache, attempt: new AbortController() };
      }
    }
    return undefined;
  }

  private async readBackgroundThreads(round: BackgroundThreadRound): Promise<void> {
    if (round.jobs.length >= BACKGROUND_THREAD_LIMIT) return;
    const slots = [...this.slots.values()];
    if (!slots.length) return;
    const batch: BackgroundThread[] = [];
    let missed = 0;
    while (round.jobs.length < BACKGROUND_THREAD_LIMIT && missed < slots.length) {
      const index = this.backgroundThreadHost % slots.length;
      this.backgroundThreadHost = (index + 1) % slots.length;
      const slot = slots[index]!;
      const job = round.scanned.has(slot) ? this.chooseBackgroundThread(slot, round.jobs) : undefined;
      if (job) {
        round.jobs.push(job);
        batch.push(job);
        missed = 0;
      } else missed++;
    }
    round.active += batch.length;
    await Promise.all(batch.map(job => this.readBackgroundThread(round, job).finally(() => { round.active--; })));
  }

  private async readBackgroundThread(round: BackgroundThreadRound, job: BackgroundThread): Promise<void> {
    const { slot, connection, ref, summary, firstCache, attempt } = job;
    const { kind, id, hostId } = ref;
    const target = { kind, id };
    const key = targetKey(target);
    const current = () => {
      if (attempt.signal.aborted || !this.backgroundThreadLeaseCurrent(round.lease, round.epoch) ||
          this.slots.get(hostId) !== slot || slot.view.state !== 'online' || slot.connection !== connection ||
          slot.snapshotConnection !== connection || !connection.online || slot.deniedThreads.has(key) ||
          (this.detail && sameTarget(this.detail.view.ref, ref))) return false;
      const row = this.backgroundSummary(slot, target);
      return !!row && sameActivity(row, summary) && (!firstCache || this.hasObservedUnreadBody(slot, summary));
    };
    const remember = (retry = false) => {
      if (!current()) return;
      const attempts = slot.backgroundActivity;
      attempts.delete(key);
      attempts.set(key, { updatedAt: summary.updatedAt, preview: recentPreview(summary),
        retryAt: retry ? Date.now() + BACKGROUND_INTERVAL * 2 : undefined });
      if (attempts.size > RECENT_STATE_LIMIT) attempts.delete(attempts.keys().next().value!);
    };
    const options = { passive: true, signal: attempt.signal } as const;
    const latestRequest = (revision?: string) => connection.request({ type: 'thread', target,
      ...(revision ? { revision } : {}) }, undefined, options);
    const cancel = () => attempt.abort();
    round.lease.addEventListener('abort', cancel, { once: true });
    try {
      if (!current()) return;
      if (firstCache && this.cache.hasThread(slot.scope, target)) return;
      const record = firstCache ? undefined : await this.cache.readThread(slot.scope, target, { touch: false });
      if (!current()) return;
      if (!firstCache && !record) { remember(true); return; }
      if (record && coversRecentActivity(record, summary.updatedAt, recentPreview(summary))) {
        if (record.updatedAt === summary.updatedAt) this.offerBackgroundImages(round, slot, summary, record);
        remember();
        return;
      }

      const head = await latestRequest();
      if (!current()) return;
      if (head.type !== 'thread' || targetKey(head.target) !== key) { remember(true); return; }
      const { revision, ...latest } = head;
      if (connection.supportsThreadRevisions && (typeof revision !== 'string' || !MOBILE_THREAD_REVISION.test(revision))) {
        remember(true);
        return;
      }
      if (!record?.messages.length) {
        const cursor = latest.olderThan;
        if (!this.hasObservedUnreadBody(slot, summary) || !coversRecentActivity(latest, summary.updatedAt, recentPreview(summary)) ||
            !conversationTranscript(latest.messages).length || (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor <= 0))) {
          remember(true);
          return;
        }
        const checkpoints = new Map<string, number>();
        rememberHistoryCheckpoint(checkpoints, latest);
        const body = threadForCache(latest, checkpoints);
        const saved = firstCache ? await this.cache.createThreadIfAbsent(slot.scope, body, current)
          : await this.cache.writeThread(slot.scope, body, current);
        if (saved === 'committed' && current()) this.offerBackgroundImages(round, slot, summary, latest);
        remember(saved === 'retry');
        return;
      }
      const earlierPage = (before: number) => connection.request({ type: 'thread', target, before }, undefined, options);
      const history = loadedThreadCache(record);
      const joined = await this.joinLoadedHistory(() => history, latest, earlierPage, current, undefined, BACKGROUND_THREAD_PAGES);
      if (!current() || !joined) return;
      if (!joined.verified) { remember(); return; }
      if (joined.fetched) {
        const recheck = await latestRequest(connection.supportsThreadRevisions ? revision : undefined);
        if (!current()) return;
        const unchanged = connection.supportsThreadRevisions
          ? recheck.type === 'threadUnchanged' && recheck.revision === revision
          : recheck.type === 'thread' && JSON.stringify(recheck) === JSON.stringify(head);
        if (!unchanged) { remember(true); return; }
      }
      if (joined.data.messages.length && joined.data.updatedAt < summary.updatedAt) { remember(true); return; }
      const saved = await this.cache.writeThread(slot.scope, threadForCache(joined.data, joined.checkpoints), current);
      if (saved === 'committed' && current()) this.offerBackgroundImages(round, slot, summary, joined.data);
      remember(saved === 'retry');
    } catch (error) {
      if (current() && this.denyThread(slot, ref, error)) return;
      remember(true);
    } finally {
      round.lease.removeEventListener('abort', cancel);
    }
  }

  private async refreshThread(ref: MobileThreadRef): Promise<void> {
    const detail = this.detail;
    const slot = this.slots.get(ref.hostId);
    if (!slot || !detail || !sameTarget(detail.view.ref, ref)) throw new Error(t(DRAFT_CONNECTION_ERROR));
    // A poll started before the failed send cannot verify its outcome. Invalidate
    // that poll and require an authenticated reply (including threadUnchanged).
    detail.read = undefined;
    const before = detail.lastLiveRead;
    await this.readActiveThread(true);
    if (this.detail !== detail || this.slots.get(ref.hostId) !== slot || !slot.connection?.online ||
        detail.view.error || detail.lastLiveRead === before) {
      throw new Error(detail.view.error ?? t('会话未能加载，请检查电脑连接。'));
    }
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.publish();
    try { await this.pollDevices(true); }
    finally {
      this.refreshing = false;
      this.publish();
    }
  }

  private async retryHost(id: string): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) throw new Error(t('这台电脑已移除。'));
    if (this.networkRoute === null && slot.view.state !== 'revoked') throw new Error(t('手机当前未连接网络。'));
    await this.scan(slot, true, true);
    if (!slot.connection?.online) throw new Error(slot.view.error ?? t('电脑暂时无法连接。'));
  }

  private async acceptShare(ref: MobileThreadRef, share: import('./systemHandoff').IncomingShare) {
    const slot = this.slots.get(ref.hostId);
    if (!slot || ref.kind !== 'agent' || !slot.view.agents.some(item => item.target.id === ref.id && !item.archived)) {
      throw new Error(t('无法加入草稿，请选择可发送消息的工作区。'));
    }
    await this.openThread(ref);
    const current = () => this.slots.get(ref.hostId) === slot && slot.view.state !== 'revoked' &&
      this.detail && sameTarget(this.detail.view.ref, ref) && !slot.deniedThreads.has(targetKey(ref));
    if (!current()) throw new Error(t(DRAFT_CONNECTION_ERROR));
    await appendShare(this.getSnapshot(), ref, share);
    if (!current()) throw new Error(t(DRAFT_CONNECTION_ERROR));
    this.flushActiveDraft();
    this.publish();
  }

  private async openThread(ref: MobileThreadRef, fromBoard = false): Promise<void> {
    const slot = this.slots.get(ref.hostId);
    if (!slot) throw new Error(t('这台电脑已移除。'));
    if (slot.view.state === 'revoked') throw new Error(slot.view.error ?? t('电脑已撤销授权，请重新配对。'));
    this.cancelBackgroundImageFor(ref);
    for (const job of this.backgroundThreadRound?.jobs ?? []) {
      if (sameTarget(job.ref, ref)) job.attempt.abort();
    }
    const key = targetKey(ref);
    const previous = this.detail;
    const openedFromBoard = fromBoard || Boolean(previous?.openedFromBoard && sameTarget(previous.view.ref, ref));
    const summary = openedFromBoard && ref.kind === 'worker' ? slot.view.conversations.find(item => item.target.id === ref.id) : undefined;
    const legacyPreview = summary && summary.hasMessages === undefined && summary.excludeFromRecents !== true && !summary.archived &&
      (!recentConversation(summary) || (slot.recent.dismissed.get(key) ?? -1) >= summary.updatedAt);
    const activity = slot.recent.activity.get(key);
    const unreadAfter = activity?.[3] ? slot.recent.unreadAfter.get(key) : undefined;
    const unreadThrough = unreadAfter !== undefined ? activity?.[1] : undefined;
    const detail: Detail = { view: { ref, unreadAfter, unreadThrough, hostName: slot.view.name, loading: true, draftSaveError: slot.textDrafts.get(key)?.error,
      draftDenied: slot.deniedThreads.has(key) || undefined, attachmentDraftReady: false }, openedFromBoard, paged: false, historyCheckpoints: new Map() };
    this.flushActiveDraft();
    this.detail = detail;
    if (legacyPreview) {
      slot.legacyBoardPreviews.delete(key);
      slot.legacyBoardPreviews.set(key, {});
      if (slot.legacyBoardPreviews.size > RECENT_STATE_LIMIT) slot.legacyBoardPreviews.delete(slot.legacyBoardPreviews.keys().next().value!);
    }
    const draft = this.restoreComposerDrafts(slot, detail);
    this.publish();
    const cached = this.cache.readThread(slot.scope, ref).then(record => {
      if (!record || this.detail !== detail || this.slots.get(ref.hostId) !== slot || slot.view.state === 'revoked' ||
          slot.deniedThreads.has(targetKey(ref)) || detail.view.data) return;
      const { data, historyCheckpoints, paged, cachedFirstMessageId } = loadedThreadCache(record);
      detail.historyCheckpoints = historyCheckpoints;
      detail.view = { ...detail.view, data, loading: false };
      detail.paged = paged;
      // A clipped disk record omits its cursor, just like a complete history.
      detail.cachedFirstMessageId = cachedFirstMessageId;
      detail.savedVersion = JSON.stringify(record);
      this.markRecentRead(detail);
      this.publish();
    });
    detail.cacheRead = cached;
    if (!openedFromBoard) {
      void this.updateRecent(slot, state => {
        if (!state.dismissed.has(key)) return state;
        const dismissed = new Map(state.dismissed);
        dismissed.delete(key);
        return { ...state, dismissed };
      }).catch(() => {});
    }
    const live = this.readActiveThread(true);
    const boardPreview = legacyPreview ? this.recordLegacyBoardPreview(slot, detail, live) : undefined;
    await Promise.all([cached, draft]);
    detail.cacheRead = undefined;
    if (!detail.view.data) await live;
    await boardPreview;
  }

  private async recordLegacyBoardPreview(slot: DeviceSlot, detail: Detail, read: Promise<void>): Promise<void> {
    const { ref } = detail.view;
    const key = targetKey(ref);
    const preview = slot.legacyBoardPreviews.get(key);
    if (!preview) return;
    const current = () => this.slots.get(ref.hostId) === slot && slot.view.state !== 'revoked' && slot.legacyBoardPreviews.get(key) === preview;
    try {
      await read;
      if (!current()) return;
      const data = detail.view.data;
      const verified = detail.latestPageVersion !== undefined || detail.latestPageRevision !== undefined;
      if (verified && data?.hasMessages === true && targetKey(data.target) === key) {
        // The first live page can backfill a legacy desktop summary. Dismiss only that activity.
        preview.activity = { updatedAt: data.updatedAt, preview: data.preview };
        await this.updateRecent(slot, state => {
          const summary = slot.view.conversations.find(item => item.target.id === ref.id);
          if (!current() || !summary || summary.archived || summary.excludeFromRecents === true ||
              (summary.hasMessages !== undefined && !sameActivity(summary, data))) return state;
          const activity = new Map(state.activity);
          activity.set(key, [key, data.updatedAt, recentPreview(data), false]);
          const emptyTargets = new Set(state.emptyTargets);
          emptyTargets.delete(key);
          return dismissRecentAt({ ...state, emptyTargets,
            activity: new Map([...activity].sort((a, b) => b[1][1] - a[1][1]).slice(0, RECENT_STATE_LIMIT)),
          }, key, Math.max(state.dismissed.get(key) ?? -1, data.updatedAt));
        });
      }
      if (current()) slot.legacyBoardPreviews.delete(key);
    } catch {
      // Keep the preview boundary in memory if the recent state could not be saved.
      if (current() && !preview.activity) slot.legacyBoardPreviews.delete(key);
    } finally {
      this.publish();
    }
  }

  private async removeRecent(ref: MobileThreadRef) {
    const slot = this.slots.get(ref.hostId);
    const items = ref.kind === 'agent' ? slot?.view.agents : slot?.view.conversations;
    const item = items?.find(conversation => conversation.target.id === ref.id);
    if (!slot || !item) return;
    const key = targetKey(ref);
    await this.updateRecent(slot, state => dismissRecentAt(state, key, item.updatedAt));
    if (slot.recent.dismissed.get(key) !== item.updatedAt) return;
    // updateRecent also checks the pairing before writing. Never restore an old
    // snapshot of the whole list over newer messages, pins or read receipts.
    return () => this.updateRecent(slot, state => {
      if (state.dismissed.get(key) !== item.updatedAt) return state;
      const dismissed = new Map(state.dismissed);
      dismissed.delete(key);
      return { ...state, dismissed };
    });
  }

  private async setRecentPinned(ref: MobileThreadRef, pinned: boolean): Promise<void> {
    const slot = this.slots.get(ref.hostId);
    const items = ref.kind === 'agent' ? slot?.view.agents : slot?.view.conversations;
    if (!slot || !items?.some(item => item.target.id === ref.id)) return;
    const key = targetKey(ref);
    await this.updateRecent(slot, state => {
      if (state.pinned.has(key) === pinned) return state;
      const next = new Set(state.pinned);
      if (pinned) next.add(key);
      else next.delete(key);
      return { ...state, pinned: new Set([...next].slice(-RECENT_STATE_LIMIT)) };
    });
  }

  private async setRecentUnread(ref: MobileThreadRef, unread: boolean): Promise<void> {
    const slot = this.slots.get(ref.hostId);
    if (!slot) return;
    const key = targetKey(ref);
    const row = (ref.kind === 'agent' ? slot.view.agents : slot.view.conversations).find(item => item.target.id === ref.id);
    if (!row || !recentConversation(row)) return;
    await this.updateRecent(slot, state => {
      const current = state.activity.get(key);
      if (current?.[3] === unread || (current && (current[1] !== row.updatedAt || current[2] !== recentPreview(row)))) return state;
      const activity = new Map(state.activity);
      // A manual reminder must never authorize a background download.
      activity.set(key, [key, row.updatedAt, recentPreview(row), unread]);
      const unreadAfter = new Map(state.unreadAfter);
      unreadAfter.delete(key);
      return { ...state, activity, unreadAfter };
    });
  }

  private markRecentRead(detail: Detail, activityBeforeRequest?: RecentActivity): void {
    const { ref, data } = detail.view;
    if (!this.active || !data?.messages.length) return;
    const slot = this.slots.get(ref.hostId);
    if (!slot) return;
    const key = targetKey(ref);
    void this.updateRecent(slot, state => {
      const current = state.activity.get(key);
      if (!current?.[3]) return state;
      // Hosts can summarize the list and transcript from different history
      // windows. A fresh read can cover the activity already known at dispatch.
      const verified = current === activityBeforeRequest && data.updatedAt === current[1];
      if (!verified && !coversRecentActivity(data, current[1], current[2])) return state;
      const activity = new Map(state.activity);
      activity.set(key, [key, current[1], current[2], false]);
      const unreadAfter = new Map(state.unreadAfter);
      unreadAfter.delete(key);
      return { ...state, activity, unreadAfter };
    }).catch(() => {});
  }

  private observeRecent(slot: DeviceSlot, state: RecentState, snapshot: MobileSnapshot,
    observed: boolean, recovery?: 'ahead' | 'legacy'): RecentState {
    const items = [...snapshot.agents, ...snapshot.conversations];
    const rows = items.filter(recentConversation)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECENT_STATE_LIMIT);
    const activity = new Map(state.activity);
    const dismissed = new Map(state.dismissed);
    const emptyTargets = new Set(state.emptyTargets);
    const unreadAfter = new Map(state.unreadAfter);
    let changed = false;
    for (const item of items) {
      if (item.excludeFromRecents === true) {
        const key = targetKey(item.target);
        const hadActivity = activity.delete(key);
        const wasEmpty = emptyTargets.delete(key);
        changed ||= hadActivity || wasEmpty;
        continue;
      }
      if (item.archived || item.hasMessages !== false) continue;
      const key = targetKey(item.target);
      if (emptyTargets.has(key)) continue;
      emptyTargets.add(key);
      changed = true;
    }
    const newest = Math.max(-1, ...Array.from(activity.values(), row => row[1]));
    for (const item of rows) {
      const key = targetKey(item.target);
      const previous = activity.get(key);
      const preview = recentPreview(item);
      const wasEmpty = emptyTargets.delete(key);
      const firstVisible = wasEmpty && (observed || recovery === 'ahead');
      const sameActivity = previous && item.updatedAt === previous[1] && preview === previous[2];
      const advanced = previous && (item.updatedAt > previous[1] ||
        (recovery !== 'legacy' && item.updatedAt === previous[1] && !!preview && preview !== previous[2]));
      if (wasEmpty) changed = true;
      if (!firstVisible && previous && (sameActivity || (!observed && recovery !== 'ahead' && !advanced))) continue;
      const arrived = firstVisible || (previous ? advanced : observed && item.updatedAt > newest);
      const reading = this.active && this.detail && sameTarget(this.detail.view.ref, { hostId: slot.view.id, ...item.target }) &&
        coversRecentActivity(this.detail.view.data, item.updatedAt, preview);
      const unread = !reading && (arrived || (previous?.[3] ?? false));
      const bodyObserved = unread && (firstVisible || (!!previous && advanced && (observed || recovery === 'ahead')));
      if (!unread) unreadAfter.delete(key);
      else if (firstVisible) unreadAfter.set(key, 0);
      else if (arrived && previous && (!previous[3] || !unreadAfter.has(key))) {
        unreadAfter.set(key, Math.max(0, Math.min(previous[1], item.updatedAt - 1)));
      }
      activity.set(key, bodyObserved ? [key, item.updatedAt, preview, true, true] : [key, item.updatedAt, preview, unread]);
      if (arrived) dismissed.delete(key);
      changed = true;
    }
    if (!changed) return state;
    const kept = new Map([...activity].sort((a, b) => b[1][1] - a[1][1]).slice(0, RECENT_STATE_LIMIT));
    for (const key of unreadAfter.keys()) if (!kept.get(key)?.[3]) unreadAfter.delete(key);
    return { ...state, dismissed, emptyTargets: new Set([...emptyTargets].slice(-RECENT_STATE_LIMIT)),
      activity: kept, unreadAfter };
  }

  private updateRecent(slot: DeviceSlot, update: (state: RecentState) => RecentState): Promise<void> {
    const current = () => this.slots.get(slot.invite.host.id) === slot && slot.view.state !== 'revoked';
    const work = slot.recentWrites.then(async () => {
      if (!current()) return;
      const next = update(slot.recent);
      if (next === slot.recent) return;
      await this.cache.writeRecentState(slot.scope, {
        entries: [...next.dismissed], pinned: [...next.pinned], activity: [...next.activity.values()],
        unreadAfter: next.unreadAfter.size ? [...next.unreadAfter] : undefined,
        emptyTargets: next.emptyTargets.size ? [...next.emptyTargets] : undefined,
        observation: next.observation,
      });
      if (!current()) return;
      slot.recent = next;
      this.publish();
    });
    slot.recentWrites = work.catch(() => {});
    return work;
  }

  private persistThread(slot: DeviceSlot, detail: Detail, data: MobileThread): void {
    const cached = threadForCache(data, detail.historyCheckpoints);
    const version = JSON.stringify(cached);
    const pending = detail.pendingCache;
    if (version === (pending?.version ?? detail.savedVersion)) return;
    detail.pendingCache = { slot, thread: cached, version, writing: false, retryAt: 0 };
    this.flushThreadCache(slot, detail);
  }

  private flushThreadCache(slot: DeviceSlot, detail: Detail): void {
    const pending = detail.pendingCache;
    if (!pending || pending.slot !== slot || pending.writing || Date.now() < pending.retryAt ||
        this.detail !== detail || this.slots.get(slot.invite.host.id) !== slot || slot.view.state === 'revoked' ||
        slot.deniedThreads.has(targetKey(detail.view.ref))) return;
    pending.writing = true;
    void this.cache.writeThread(slot.scope, pending.thread).catch(() => 'retry' as const).then(result => {
      if (detail.pendingCache !== pending) return;
      if (result === 'retry') {
        pending.writing = false;
        pending.retryAt = Date.now() + THREAD_CACHE_RETRY_DELAY;
      } else {
        detail.savedVersion = pending.version;
        detail.pendingCache = undefined;
      }
    });
  }

  private denyThread(slot: DeviceSlot, ref: MobileThreadRef, error: unknown): boolean {
    if (!(error instanceof MobileActionError) || error.code !== 'not_found' || this.slots.get(slot.invite.host.id) !== slot) return false;
    const key = targetKey(ref);
    if (!slot.deniedThreads.has(key)) {
      slot.deniedThreads.add(key);
      this.discardDrafts(slot, key);
      this.setSnapshot(slot, {
        type: 'snapshot',
        agents: slot.view.agents.filter(item => targetKey(item.target) !== key),
        conversations: slot.view.conversations.filter(item => targetKey(item.target) !== key),
      });
    }
    for (const [id, candidate] of slot.backgroundImages) {
      if (targetKey(candidate.action.target) === key) this.discardBackgroundImage(slot, id, candidate);
    }
    this.images.forgetThread(slot.scope, ref);
    void this.cache.forgetThread(slot.scope, ref).catch(() => {});
    if (this.detail && sameTarget(this.detail.view.ref, ref)) {
      this.detail.savedVersion = undefined;
      this.detail.pendingCache = undefined;
      this.detail.latestPageVersion = undefined;
      this.detail.latestPageRevision = undefined;
      this.detail.hiddenHistory = undefined;
      this.detail.cachedFirstMessageId = undefined;
      this.detail.historyCheckpoints.clear();
      this.detail.paged = false;
      this.detail.view = { ...this.detail.view, data: undefined, draftDenied: true, draftSaveError: undefined,
        attachmentDraftReady: false, attachmentDraftError: undefined, error: error.message, loading: false };
    }
    this.publish();
    return true;
  }

  private closeThread(): void {
    this.flushActiveDraft();
    if (this.detail) this.cancelBackgroundImageFor(this.detail.view.ref);
    this.detail = undefined;
    this.publish();
  }

  private cancelBackgroundImageFor(ref: MobileThreadRef): void {
    const current = this.backgroundImage;
    if (current?.slot.scope.hostId === ref.hostId && targetKey(current.candidate.action.target) === targetKey(ref)) current.attempt.abort();
  }

  private updateThreadActivity(detail: Detail, connection: MobileConnection, { turnState, queuedCount }: ThreadActivity): boolean {
    const previous = detail.feedback?.connection === connection ? detail.feedback : undefined;
    let delivery = previous?.delivery;
    if ((delivery === 'sent' && turnState !== undefined) || (delivery === 'queued' && queuedCount !== undefined)) delivery = undefined;
    if (previous?.turnState === turnState && previous?.queuedCount === queuedCount && previous?.delivery === delivery) return false;
    detail.feedback = { connection, turnState, queuedCount, delivery };
    return true;
  }

  private readActiveThread(force = false, lease?: AbortSignal): Promise<void> {
    const detail = this.detail;
    if (!detail || lease?.aborted) return Promise.resolve();
    const ref = detail.view.ref;
    const slot = this.slots.get(ref.hostId);
    if (!slot) return Promise.resolve();
    // A healthy unchanged poll can recover a failed disk commit without
    // downloading the already authenticated transcript again.
    this.flushThreadCache(slot, detail);
    const pending = detail.read;
    if (pending && !pending.owner.lease?.aborted) {
      if (!lease && pending.owner.lease) {
        pending.owner.lease = undefined;
        if (slot.handshake) void this.connect(slot, force);
      }
      return pending.work;
    }
    const owner: ReadOwner = { lease };
    const epoch = this.networkEpoch;
    let connection: MobileConnection | undefined;
    const currentRead = () => detail.read?.owner === owner && !owner.lease?.aborted && this.networkEpoch === epoch && this.detail === detail &&
      this.slots.get(ref.hostId) === slot && (!connection || slot.connection === connection);
    const work = (async () => {
      try {
        await this.connect(slot, force, true, owner.lease);
        if (!currentRead()) return;
        connection = slot.connection;
        if (!connection?.online) throw new Error(slot.view.error ?? t('请等待电脑重新上线。'));
        const supportsRevisions = connection.supportsThreadRevisions;
        const knownPage = supportsRevisions && detail.latestPageRevision?.connection === connection ? detail.latestPageRevision : undefined;
        const knownRevision = knownPage?.value;
        const key = targetKey(ref);
        const activityBeforeRequest = slot.recent.activity.get(key);
        const data = await connection.request({
          type: 'thread', target: { id: ref.id, kind: ref.kind }, ...(knownRevision ? { revision: knownRevision } : {}),
        });
        if (!currentRead()) return;
        const invalidRevision = () => new MobileConnectionError(t('电脑返回了不支持的会话版本。'), 'protocol');
        if (data.type === 'threadUnchanged') {
          if (!knownPage || knownPage.value !== data.revision || !detail.view.data) throw invalidRevision();
          const activityChanged = this.updateThreadActivity(detail, connection, knownPage);
          if (activityChanged || detail.view.error || detail.view.loading) {
            detail.view = { ...detail.view, loading: false, error: undefined };
            this.publish();
          }
          detail.lastLiveRead = owner;
          this.markRecentRead(detail, activityBeforeRequest);
          return;
        }
        if (data.type !== 'thread' || targetKey(data.target) !== key) throw new Error(t('电脑没有返回对应的会话。'));
        const { revision, turnState, queuedCount, ...latest } = data;
        if (supportsRevisions && (typeof revision !== 'string' || !MOBILE_THREAD_REVISION.test(revision))) throw invalidRevision();
        if (this.updateThreadActivity(detail, connection, { turnState, queuedCount })) this.publish();
        // Start disk and network work together, but reconcile only once both
        // can contribute. A fast host must not overwrite the cached prefix.
        if (detail.cacheRead) await detail.cacheRead;
        if (!currentRead()) return;
        const head = supportsRevisions && revision !== undefined ? revision : JSON.stringify(latest);
        if (!supportsRevisions && detail.latestPageVersion === head && detail.view.data && !detail.view.error) {
          detail.lastLiveRead = owner;
          this.markRecentRead(detail, activityBeforeRequest);
          return;
        }
        const hidden = detail.hiddenHistory;
        const resumeBefore = hidden?.connection === connection && hidden.epoch === epoch && hidden.head === head
          ? hidden.before : undefined;
        const history = () => ({ data: detail.view.data, paged: detail.paged, historyCheckpoints: detail.historyCheckpoints,
          cachedFirstMessageId: detail.cachedFirstMessageId });
        const earlierPage = (before: number) => connection!.request({ type: 'thread', target: { id: ref.id, kind: ref.kind }, before });
        const joined = await this.joinLoadedHistory(history, latest, earlierPage, currentRead, resumeBefore);
        if (!joined || !currentRead()) return;
        const recoveredDrafts = slot.deniedThreads.delete(key) || detail.view.draftDenied;
        const { data: next, checkpoints } = joined;
        if (!next.messages.length && next.olderThan !== undefined) {
          // These pages contained desktop-only activity. Keep the last readable
          // transcript and search farther on the next poll of the same head.
          detail.hiddenHistory = { connection, epoch, head, before: next.olderThan };
          detail.latestPageVersion = undefined;
          detail.latestPageRevision = undefined;
          const retained = detail.view.data?.messages.length ? detail.view.data : next;
          if (retained !== detail.view.data || detail.view.loading || detail.view.error || recoveredDrafts) {
            detail.view = { ...detail.view, data: retained, draftDenied: undefined, loading: false, error: undefined };
            if (recoveredDrafts) void this.restoreComposerDrafts(slot, detail);
            this.publish();
          }
          return;
        }
        detail.hiddenHistory = undefined;
        detail.historyCheckpoints = checkpoints;
        detail.paged ||= next.olderThan !== latest.olderThan;
        detail.cachedFirstMessageId = undefined;
        detail.latestPageVersion = supportsRevisions ? undefined : head;
        detail.latestPageRevision = supportsRevisions && revision !== undefined ? { connection, value: revision, turnState, queuedCount } : undefined;
        detail.view = { ...detail.view, data: next, draftDenied: undefined, loading: false, error: undefined };
        this.persistThread(slot, detail, next);
        detail.lastLiveRead = owner;
        this.markRecentRead(detail, activityBeforeRequest);
        if (recoveredDrafts) void this.restoreComposerDrafts(slot, detail);
        this.publish();
      } catch (error) {
        if (!currentRead()) return;
        if (this.denyThread(slot, ref, error)) return;
        const text = messageFor(error, t('会话未能加载，请检查电脑连接。'));
        if (detail.view.error !== text || detail.view.loading) {
          detail.view = { ...detail.view, error: text, loading: false };
          this.publish();
        }
      }
    })();
    detail.read = { owner, work };
    void work.finally(() => { if (detail.read?.work === work) detail.read = undefined; });
    return work;
  }

  private async joinLoadedHistory(readHistory: () => LoadedHistory, live: MobileThread, earlierPage: (before: number) => ReturnType<MobileConnection['request']>,
    currentRead: () => boolean, resumeBefore?: number, maxPages = MAX_HISTORY_CATCHUP_PAGES) {
    const checkpoints = new Map<string, number>();
    rememberHistoryCheckpoint(checkpoints, live);
    let fetched = 0;
    const result = (data: MobileThread, verified = false, keepCached = false) => ({
      data, fetched, verified, checkpoints: keepCached ? new Map([...readHistory().historyCheckpoints, ...checkpoints]) : checkpoints,
    });
    let next = resumeBefore === undefined ? live : { ...live, olderThan: resumeBefore };
    for (;; fetched++) {
      const before = next.olderThan;
      if (before === undefined) return result(next, true);
      const history = readHistory();
      const previous = history.paged ? history.data : undefined;
      if (previous && next.messages.length) {
        const cachedCursor = previous.olderThan ?? 0;
        const sameBoundary = history.historyCheckpoints.get(next.messages[0]?.id ?? '') === before;
        if (before < cachedCursor || (before === cachedCursor && !sameBoundary)) return result(next);
        const incomingIds = new Set(next.messages.map(message => message.id));
        const boundary = previous.messages.findIndex(message => incomingIds.has(message.id));
        if (boundary >= 0) {
          return result({ ...next, olderThan: previous.olderThan, messages: mergeMessages(previous.messages.slice(0, boundary), next.messages) }, true, true);
        }
      } else if (history.cachedFirstMessageId !== undefined) {
        // Only a server page can tell us which cursor precedes the cached
        // prefix of an old cursorless record.
        if (next.messages.some(message => message.id === history.cachedFirstMessageId)) return result(next, true);
      } else if (next.messages.length) {
        return result(next);
      }
      if (fetched >= maxPages) {
        const cached = history.cachedFirstMessageId ? history.data : undefined;
        const overlap = cached?.messages.findIndex(message => message.id === next.messages[0]?.id) ?? -1;
        // A bounded catch-up needn't reach the very first cached ID to prove
        // that its oldest page belongs to the cached history.
        if (cached && overlap > 0 && overlap <= before) {
          return result({ ...next, messages: mergeMessages(cached.messages.slice(0, overlap), next.messages) }, true, true);
        }
        return result(next);
      }
      const earlier = await earlierPage(before);
      if (!currentRead()) return;
      if (earlier.type !== 'thread' || targetKey(earlier.target) !== targetKey(live.target) ||
          (earlier.olderThan !== undefined && earlier.olderThan >= before)) {
        throw new MobileConnectionError(t('电脑返回了不支持的会话分页。'), 'protocol');
      }
      rememberHistoryCheckpoint(checkpoints, earlier);
      next = { ...next, olderThan: earlier.olderThan, messages: mergeMessages(earlier.messages, next.messages) };
    }
  }

  private async loadOlder(ref: MobileThreadRef): Promise<void> {
    const detail = this.detail;
    if (!detail || !sameTarget(ref, detail.view.ref)) return;
    if (detail.paging) return detail.paging;
    const before = detail.view.data?.olderThan;
    const slot = this.slots.get(ref.hostId);
    const connection = slot?.connection;
    if (before === undefined || !slot || !connection?.online) return;
    const epoch = this.networkEpoch;
    const currentRead = () => this.networkEpoch === epoch && this.detail === detail &&
      this.slots.get(ref.hostId) === slot && slot.connection === connection && detail.view.data?.olderThan === before;
    const work = (async () => {
      const data = await connection.request({ type: 'thread', target: { id: ref.id, kind: ref.kind }, before });
      const current = detail.view.data;
      if (!currentRead() || !current || data.type !== 'thread' || (data.olderThan !== undefined && data.olderThan >= before)) return;
      detail.paged = true;
      rememberHistoryCheckpoint(detail.historyCheckpoints, data);
      const overlap = current.messages.findIndex(message => message.id === data.messages[0]?.id);
      const prefix = overlap > 0 && data.olderThan !== undefined ? current.messages.slice(0, overlap) : [];
      const retained = overlap > 0 && data.olderThan === undefined ? current.messages.slice(overlap) : current.messages;
      const next = { ...current, olderThan: data.olderThan, messages: mergeMessages([...prefix, ...data.messages], retained) };
      detail.view = {
        ...detail.view, data: next
      };
      this.persistThread(slot, detail, next);
      this.publish();
    })();
    detail.paging = work;
    try { await work; }
    catch (error) { if (currentRead() && !this.denyThread(slot, ref, error)) throw error; }
    finally { if (detail.paging === work) detail.paging = undefined; }
  }

  private answer(ref: MobileThreadRef, questionId: string, answer: MobileQuestionReply): Promise<void> {
    const target = { id: ref.id, kind: ref.kind };
    if (typeof answer !== 'string' && !Array.isArray(answer)) {
      return this.mutate(ref, { type: 'answer', target, questionId, abort: true });
    }
    return this.mutate(ref, typeof answer === 'string'
      ? { type: 'answer', target, questionId, answer }
      : { type: 'answer', target, questionId, answers: answer });
  }

  private restoreDraft(slot: DeviceSlot, ref: MobileThreadRef): Promise<void> {
    const key = targetKey(ref);
    const existing = slot.textDrafts.get(key);
    if (existing) {
      slot.textDrafts.delete(key);
      slot.textDrafts.set(key, existing);
      return Promise.resolve();
    }
    const draft = this.createDraft(slot, ref);
    return this.cache.readDraft(slot.scope, ref).then(text => {
      if (!this.isCurrentDraft(slot, draft) || draft.revision !== 0) return;
      draft.text = text ?? '';
      if (this.detail && sameTarget(this.detail.view.ref, ref)) this.publish();
    });
  }

  private async restoreComposerDrafts(slot: DeviceSlot, detail: Detail): Promise<void> {
    const ref = detail.view.ref;
    const current = () => this.detail === detail && this.slots.get(ref.hostId) === slot &&
      slot.view.state !== 'revoked' && !slot.deniedThreads.has(targetKey(ref));
    try {
      await Promise.all([this.restoreDraft(slot, ref), this.attachmentWork(slot, ref, () => Promise.resolve())]);
      const received = await this.editTextSendAttempts(slot, ref, attempts => ({ result: attempts.filter(attempt => attempt.cleanup) }));
      for (const attempt of received) {
        if (!attempt.cleanup || !await this.clearReceivedDraft(slot, ref, attempt.cleanup)) {
          throw new Error(t('电脑已确认收到消息。请重新打开会话，重试清除已发草稿。'));
        }
        await this.clearTextSend(slot, ref, attempt.fingerprint, attempt.id);
      }
      if (!current()) return;
      detail.view = { ...detail.view, attachmentDraftReady: true, attachmentDraftError: undefined };
    } catch (error) {
      if (!current()) return;
      detail.view = { ...detail.view, attachmentDraftError: messageFor(error, t('附件草稿未能读取，请重新打开会话。')) };
    }
    this.publish();
  }

  private createDraft(slot: DeviceSlot, ref: MobileThreadRef): TextDraft {
    for (const [key, entry] of slot.textDrafts) {
      if (slot.textDrafts.size < DRAFT_MEMORY_ENTRIES) break;
      if (entry.text !== undefined && !entry.writing && entry.savedRevision === entry.revision) slot.textDrafts.delete(key);
    }
    const draft = { ref, revision: 0, savedRevision: 0 };
    slot.textDrafts.set(targetKey(ref), draft);
    return draft;
  }

  private isCurrentDraft(slot: DeviceSlot, draft: TextDraft): boolean {
    return this.slots.get(draft.ref.hostId) === slot && slot.view.state !== 'revoked' &&
      slot.textDrafts.get(targetKey(draft.ref)) === draft;
  }

  private rememberDraftText(slot: DeviceSlot, ref: MobileThreadRef, text: string): void {
    const key = targetKey(ref);
    if (text.length > MOBILE_DRAFT_TEXT_LIMIT || this.slots.get(ref.hostId) !== slot ||
        slot.view.state === 'revoked' || slot.deniedThreads.has(key)) return;
    const draft = slot.textDrafts.get(key) ?? this.createDraft(slot, ref);
    if (draft.text === text) return;
    draft.text = text;
    draft.revision++;
    if (!text) this.flushDraft(slot, draft);
    else draft.timer ??= setTimeout(() => this.flushDraft(slot, draft), DRAFT_WRITE_DELAY);
  }

  private flushDraft(slot: DeviceSlot, draft: TextDraft): void {
    clearTimeout(draft.timer);
    draft.timer = undefined;
    if (!this.isCurrentDraft(slot, draft) || draft.text === undefined || draft.writing || draft.savedRevision === draft.revision) return;
    const revision = draft.revision;
    const finish = (error?: string) => {
      draft.writing = undefined;
      if (!this.isCurrentDraft(slot, draft)) return;
      if (!error) draft.savedRevision = revision;
      if (draft.error !== error) {
        draft.error = error;
        if (this.detail && sameTarget(this.detail.view.ref, draft.ref)) {
          this.detail.view = { ...this.detail.view, draftSaveError: error };
          this.publish();
        }
      }
      if (draft.revision !== revision) this.flushDraft(slot, draft);
    };
    draft.writing = this.cache.writeDraft(slot.scope, draft.ref, draft.text).then(
      () => finish(), () => finish(t('草稿未能保存到手机。')),
    );
  }

  private flushActiveDraft(): void {
    const ref = this.detail?.view.ref;
    const slot = ref && this.slots.get(ref.hostId);
    const draft = slot && ref && slot.textDrafts.get(targetKey(ref));
    if (slot && draft) this.flushDraft(slot, draft);
  }

  private discardDrafts(slot: DeviceSlot, key?: string): void {
    if (key !== undefined) {
      clearTimeout(slot.textDrafts.get(key)?.timer);
      slot.textDrafts.delete(key);
      slot.attachmentDrafts.delete(key);
      return;
    }
    for (const draft of slot.textDrafts.values()) clearTimeout(draft.timer);
    slot.textDrafts.clear();
    slot.attachmentDrafts.clear();
  }

  private currentAttachmentDraft(slot: DeviceSlot, ref: MobileThreadRef, draft: AttachmentDraft): boolean {
    const key = targetKey(ref);
    return this.slots.get(ref.hostId) === slot && slot.view.state !== 'revoked' &&
      !slot.deniedThreads.has(key) && slot.attachmentDrafts.get(key) === draft;
  }

  private publishAttachmentDraft(slot: DeviceSlot, ref: MobileThreadRef, draft: AttachmentDraft): void {
    if (!this.currentAttachmentDraft(slot, ref, draft) || !this.detail || !sameTarget(this.detail.view.ref, ref)) return;
    this.publish();
  }

  private attachmentWork<T>(slot: DeviceSlot, ref: MobileThreadRef,
    task: (draft: AttachmentDraft, files: readonly MobileDraftAttachment[]) => Promise<T>): Promise<T> {
    const key = targetKey(ref);
    let draft = slot.attachmentDrafts.get(key);
    if (!draft) {
      for (const [oldKey, entry] of slot.attachmentDrafts) {
        if (slot.attachmentDrafts.size < DRAFT_MEMORY_ENTRIES) break;
        if (!entry.pending) slot.attachmentDrafts.delete(oldKey);
      }
      draft = {};
      slot.attachmentDrafts.set(key, draft);
    }
    const entry = draft;
    const work = (entry.pending ?? Promise.resolve()).then(async () => {
      if (!this.currentAttachmentDraft(slot, ref, entry)) throw new Error(t(DRAFT_CONNECTION_ERROR));
      if (!entry.files || !attachmentDraftPreviewsAvailable(entry.files)) {
        const previous = entry.files;
        const restored = await this.cache.readAttachmentDraft(slot.scope, ref);
        if (!this.currentAttachmentDraft(slot, ref, entry)) throw new Error(t(DRAFT_CONNECTION_ERROR));
        if (previous?.length && !restored?.length) throw new Error(t('无法恢复附件草稿。请重新打开会话重试，并保留原文件。'));
        entry.files = restored ?? NO_ATTACHMENTS;
        if (previous?.length) this.publishAttachmentDraft(slot, ref, entry);
      }
      return task(entry, entry.files);
    });
    const pending = work.catch(() => {});
    entry.pending = pending;
    void pending.then(() => { if (entry.pending === pending) entry.pending = undefined; });
    return work;
  }

  private async writeAttachmentDraft(slot: DeviceSlot, ref: MobileThreadRef, draft: AttachmentDraft,
    attachments: readonly MobileDraftAttachment[]): Promise<void> {
    const saved = await this.cache.writeAttachmentDraft(slot.scope, ref, attachments);
    if (!this.currentAttachmentDraft(slot, ref, draft)) throw new Error(t(DRAFT_CONNECTION_ERROR));
    draft.files = saved;
    this.publishAttachmentDraft(slot, ref, draft);
  }

  private async rememberDraftAttachments(ref: MobileThreadRef, attachments: readonly MobileDraftAttachment[]): Promise<void> {
    const slot = this.slots.get(ref.hostId);
    if (!slot) throw new Error(t(DRAFT_CONNECTION_ERROR));
    await this.attachmentWork(slot, ref, draft => this.writeAttachmentDraft(slot, ref, draft, attachments));
  }

  private async finishDraftText(slot: DeviceSlot, draft: TextDraft): Promise<boolean> {
    const revision = draft.revision;
    this.flushDraft(slot, draft);
    for (let pass = 0; pass < 2 && draft.savedRevision < revision && draft.writing; pass++) await draft.writing;
    return draft.savedRevision >= revision || !this.isCurrentDraft(slot, draft);
  }

  private async clearReceivedDraft(slot: DeviceSlot, ref: MobileThreadRef, cleanup: NonNullable<TextSendAttempt['cleanup']>,
    sentRevision?: number): Promise<boolean> {
    await this.attachmentWork(slot, ref, async (entry, files) => {
      const unsent = files.filter(file => !cleanup.attachmentIds.includes(file.id));
      if (unsent.length !== files.length) await this.writeAttachmentDraft(slot, ref, entry, unsent);
    });
    const draft = slot.textDrafts.get(targetKey(ref));
    if (!draft || !this.isCurrentDraft(slot, draft)) return true;
    if (cleanup.textHash && draft.text !== undefined && (sentRevision === undefined || draft.revision === sentRevision) &&
        draftHash(draft.text) === cleanup.textHash) this.rememberDraftText(slot, ref, '');
    return this.finishDraftText(slot, draft);
  }

  private async send(ref: MobileThreadRef, text: string, attachments = NO_ATTACHMENTS): Promise<void> {
    const target = { id: ref.id, kind: ref.kind };
    const slot = this.slots.get(ref.hostId);
    const draft = slot?.textDrafts.get(targetKey(target));
    const sentRevision = draft?.text?.trim() === text.trim() ? draft?.revision : undefined;
    const attachmentIds = attachments.map(file => file.id);
    if (!slot) throw new Error(t(DRAFT_CONNECTION_ERROR));
    const acknowledgeDraft = async (attempt?: Pick<TextSendAttempt, 'fingerprint' | 'id'>): Promise<boolean> => {
      if (attachmentIds.length && attempt) {
        const textHash = draft && this.isCurrentDraft(slot, draft) && draft.revision === sentRevision && draft.text
          ? draftHash(draft.text) : undefined;
        const cleanup = { attachmentIds, ...(textHash ? { textHash } : {}) };
        let recorded = false;
        const markIncomplete = () => {
          if (this.slots.get(ref.hostId) !== slot || slot.view.state === 'revoked' || !this.detail ||
              !sameTarget(this.detail.view.ref, ref) || slot.deniedThreads.has(targetKey(ref))) return;
          this.detail.view = {
            ...this.detail.view,
            attachmentDraftReady: recorded ? false : this.detail.view.attachmentDraftReady,
            attachmentDraftError: recorded
              ? t('电脑已确认收到消息。请重新打开会话，重试清除已发草稿。')
              : t('电脑已确认收到消息。草稿暂未清除，请重试同一次发送。'),
          };
          this.publish();
        };
        try {
          await this.editTextSendAttempts(slot, ref, attempts => {
            const index = attempts.findIndex(item => item.id === attempt.id && item.fingerprint === attempt.fingerprint);
            if (index < 0) throw new Error(t('无法保留已确认发送的清理记录。'));
            return { attempts: attempts.map((item, at) => at === index ? { ...item, cleanup } : item), result: undefined };
          });
          recorded = true;
          if (await this.clearReceivedDraft(slot, ref, cleanup, sentRevision)) {
            if (this.slots.get(ref.hostId) === slot && this.detail && sameTarget(this.detail.view.ref, ref) &&
                this.detail.view.attachmentDraftReady) {
              this.detail.view = { ...this.detail.view, attachmentDraftError: undefined };
              this.publish();
            }
            return true;
          }
        } catch {
          // Preserve the retry until both parts of the acknowledged draft are durable.
        }
        markIncomplete();
        return false;
      }
      if (!draft || !this.isCurrentDraft(slot, draft)) return true;
      if (sentRevision !== undefined && draft.revision === sentRevision) this.rememberDraftText(slot, ref, '');
      // The completed send keeps its retry identity until the older draft can
      // no longer reappear after a cold launch.
      return this.finishDraftText(slot, draft);
    };
    let uploadConnection: MobileConnection | undefined;
    try {
      await this.mutate(ref, { type: 'send', target, text, ...(attachments.length ? { attachmentIds } : {}) }, attachments.length ? async connection => {
        if (draft && this.isCurrentDraft(slot, draft) && draft.revision === sentRevision &&
            !await this.finishDraftText(slot, draft)) throw new Error(t('文字草稿未能保存，请重试发送。'));
        uploadConnection = connection;
        await this.attachmentWork(slot, ref, async (_draft, files) => {
          const saved = attachmentIds.map(id => {
            const file = files.find(item => item.id === id);
            if (!file) throw new Error(t('附件草稿已更改，请核对后重新发送。'));
            return file;
          });
          for (const attachment of saved) {
            await uploadAttachment(attachment, target, async action => {
              const result = await connection.request(action);
              if (result.type !== 'receipt') throw new Error(t('电脑未确认收到附件，草稿已保留。'));
            });
          }
        });
      } : undefined, acknowledgeDraft);
    } catch (error) {
      if (uploadConnection?.online) {
        await uploadConnection.request({ type: 'discardUploads', target, attachmentIds }).catch(() => {});
      }
      throw error;
    }
  }

  private async mutate(ref: MobileThreadRef, action: MobileAction, beforeSend?: (connection: MobileConnection) => Promise<void>,
    acknowledgeDraft?: (attempt?: Pick<TextSendAttempt, 'fingerprint' | 'id'>) => Promise<boolean>): Promise<void> {
    this.updateNetworkRoute(this.readNetworkRoute());
    const slot = this.slots.get(ref.hostId);
    if (!slot) throw new Error(t(DRAFT_CONNECTION_ERROR));
    const key = JSON.stringify(action);
    const pending = slot.mutations.get(key);
    if (pending) return pending;
    const work = (async () => {
      const deadline = Date.now() + MUTATION_CONNECTION_WAIT_MS;
      let connection = await this.mutationConnection(slot, ref, deadline);
      if (beforeSend) {
        await beforeSend(connection);
        this.updateNetworkRoute(this.readNetworkRoute());
        if (slot.connection !== connection || !connection.online) throw new Error(t('网络已切换，当前操作已保留。连接恢复后可重新提交。'));
      }
      const fingerprint = action.type === 'send' ? draftHash(key) : undefined;
      const id = fingerprint ? await this.reserveTextSend(slot, ref, fingerprint) : slot.uncertain.get(key) ?? randomHex(16);
      this.updateNetworkRoute(this.readNetworkRoute());
      if (beforeSend) {
        if (slot.connection !== connection || !connection.online) throw new Error(t('网络已切换，当前操作已保留。连接恢复后可重新提交。'));
      } else {
        while (slot.connection !== connection || !connection.online) {
          connection = await this.mutationConnection(slot, ref, deadline);
          this.updateNetworkRoute(this.readNetworkRoute());
        }
      }
      await this.sendMutation(slot, connection, ref, action, key, id, fingerprint, acknowledgeDraft);
    })();
    slot.mutations.set(key, work);
    try { await work; }
    finally { if (slot.mutations.get(key) === work) slot.mutations.delete(key); }
  }

  private async mutationConnection(slot: DeviceSlot, ref: MobileThreadRef, deadline: number): Promise<MobileConnection> {
    const current = () => this.slots.get(ref.hostId) === slot && slot.view.state !== 'revoked' && !slot.deniedThreads.has(targetKey(ref));
    const disconnected = () => new Error(t(DRAFT_CONNECTION_ERROR));
    while (current() && Date.now() < deadline) {
      this.updateNetworkRoute(this.readNetworkRoute());
      if (!current()) break;
      if (slot.connection?.online) return slot.connection;
      const epoch = this.networkEpoch;
      let unsubscribe: (() => void) | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const ready = this.networkRoute === null
        ? new Promise<void>(resolve => { unsubscribe = this.subscribe(() => {
          if (!current() || this.networkEpoch !== epoch) resolve();
        }); })
        : this.connect(slot, true);
      try {
        await Promise.race([ready, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(disconnected()), Math.max(0, deadline - Date.now()));
        })]);
      } finally {
        unsubscribe?.();
        clearTimeout(timeout);
      }
      this.updateNetworkRoute(this.readNetworkRoute());
      if (current() && slot.connection?.online) return slot.connection;
      if (this.networkEpoch === epoch) break;
    }
    throw disconnected();
  }

  private reserveTextSend(slot: DeviceSlot, ref: MobileThreadRef, fingerprint: string): Promise<string> {
    return this.editTextSendAttempts(slot, ref, attempts => {
      if (attempts.some(attempt => attempt.cleanup)) throw new Error(t('请重新打开会话，清除已发草稿后重试。'));
      const earlier = attempts.find(attempt => attempt.fingerprint === fingerprint);
      if (earlier) return { result: earlier.id };
      if (attempts.length >= TEXT_SEND_ATTEMPT_LIMIT) throw new Error(t('这个会话有过多未确认发送，请先核对电脑上的记录。'));
      const id = randomHex(16);
      return { attempts: [...attempts, { fingerprint, id }], result: id };
    });
  }

  private clearTextSend(slot: DeviceSlot, ref: MobileThreadRef, fingerprint: string, id: string): Promise<void> {
    return this.editTextSendAttempts(slot, ref, attempts => ({
      attempts: attempts.filter(attempt => attempt.fingerprint !== fingerprint || attempt.id !== id),
      result: undefined,
    }));
  }

  private editTextSendAttempts<T>(slot: DeviceSlot, ref: MobileThreadRef,
    change: (attempts: readonly TextSendAttempt[]) => { attempts?: readonly TextSendAttempt[]; result: T }): Promise<T> {
    const key = targetKey(ref);
    const task = (slot.sendWrites.get(key) ?? Promise.resolve()).then(async () => {
      if (this.slots.get(ref.hostId) !== slot || slot.view.state === 'revoked' || slot.deniedThreads.has(key)) throw new Error(t(DRAFT_CONNECTION_ERROR));
      const old = await this.cache.readTextSendAttempts(slot.scope, ref);
      if (this.slots.get(ref.hostId) !== slot || (slot.view.state as MobileDevice['state']) === 'revoked' ||
          slot.deniedThreads.has(key)) throw new Error(t(DRAFT_CONNECTION_ERROR));
      const next = change(old);
      if (next.attempts) await this.cache.writeTextSendAttempts(slot.scope, ref, next.attempts);
      return next.result;
    });
    const settled = task.catch(() => {});
    slot.sendWrites.set(key, settled);
    void settled.then(() => {
      if (slot.sendWrites.get(key) === settled) slot.sendWrites.delete(key);
    });
    return task;
  }

  private async sendMutation(slot: DeviceSlot, connection: MobileConnection, ref: MobileThreadRef, action: MobileAction,
    key: string, id: string, fingerprint?: string, acknowledgeDraft?: (attempt?: Pick<TextSendAttempt, 'fingerprint' | 'id'>) => Promise<boolean>): Promise<void> {
    const submittedDetail = this.detail;
    if (!fingerprint) slot.uncertain.set(key, id);
    const complete = async () => {
      if (fingerprint) await this.clearTextSend(slot, ref, fingerprint, id).catch(() => {});
      else slot.uncertain.delete(key);
    };
    let queued = false;
    try {
      const result = await connection.request(action, id);
      if (result.type !== 'receipt') throw new Error(t('等待电脑确认失败，请核对会话记录。'));
      queued = result.queued === true;
    } catch (error) {
      if (error instanceof MobileActionError && error.code !== 'failed') {
        await complete();
        throw error;
      }
      throw new UnconfirmedActionError(t('未收到电脑确认。请先核对会话，再重新提交同一操作。'));
    }
    const showReceipt = action.type === 'send' && submittedDetail && this.detail === submittedDetail &&
      sameTarget(submittedDetail.view.ref, ref) && slot.connection === connection && connection.online;
    if (showReceipt) {
      const previous = queued && submittedDetail.feedback?.connection === connection ? submittedDetail.feedback : undefined;
      submittedDetail.feedback = { ...previous, connection, delivery: queued ? 'queued' : 'sent' };
      // A read dispatched before admission cannot vouch for the newly sent message.
      submittedDetail.read = undefined;
      this.publish();
      void this.readActiveThread();
    }
    const draftSafe = await acknowledgeDraft?.(fingerprint ? { fingerprint, id } : undefined);
    if (draftSafe !== false) await complete();
    const detail = this.detail;
    if (detail && sameTarget(detail.view.ref, ref)) {
      const data = detail.view.data;
      if (action.type === 'setModel' && data?.composer) {
        detail.view = { ...detail.view, data: { ...data, composer: { ...data.composer, modelId: action.modelId } } };
        this.publish();
      }
      if (!showReceipt) void this.readActiveThread();
    }
    void this.scan(slot, false);
  }
}
