import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { MOBILE_CN_ORIGIN, MOBILE_CN_STUN, MOBILE_GLOBAL_ORIGIN, MOBILE_CONNECT_PATH, MOBILE_DEFAULT_PUBLIC_STUN, type MobileAction, type MobileConversation, type MobileSnapshot, type MobileThread } from '@muster/mobile-protocol';
import { formatMobileInvite, formatMobilePairingCode, type MobileInvite, type MobileSignalRoutes } from '@muster/mobile-protocol/wire';
import { MobileActionError, MobileConnectionError } from '../connection';
import { MobileController } from '../controller';
import type { CachedMobileThread, MobileCacheScope, RecentConversationState, TextSendAttempt } from '../conversationCache';
import type { MobileDraftAttachment, MobileThreadRef } from '../model';

const mockConnect = jest.fn();
const mockReadHosts = jest.fn();
const mockSaveHost = jest.fn();
const mockUpdateHostSignalRoutes = jest.fn();
const mockInitialize = jest.fn();
const mockSnapshot = jest.fn();
const mockWriteSnapshot = jest.fn();
const mockThread = jest.fn();
const mockHasThread = jest.fn();
const mockHasMedia = jest.fn();
const mockWriteThread = jest.fn();
const mockCreateThread = jest.fn();
const mockReadDraft = jest.fn();
const mockWriteDraft = jest.fn();
const mockReadAttachmentDraft = jest.fn();
const mockWriteAttachmentDraft = jest.fn();
const mockUploadAttachment = jest.fn();
const mockAttachmentDraftPreviewsAvailable = jest.fn();
const mockReadTextSendAttempts = jest.fn();
const mockWriteTextSendAttempts = jest.fn();
const mockRandomId = jest.fn();
const mockRecentState = jest.fn();
const mockSaveRecentState = jest.fn();
const mockForget = jest.fn();
const mockForgetThread = jest.fn();
const mockMarkRevoked = jest.fn();
const mockForgetImages = jest.fn();
const mockForgetThreadImages = jest.fn();
const mockLoadImages = jest.fn();
const mockPrefetchImages = jest.fn();

jest.mock('../connection', () => ({
  MobileConnectionError: class extends Error {
    readonly code: string;
    constructor(message: string, reason = 'offline') { super(message); this.code = reason; }
  },
  MobileActionError: class extends Error {
    readonly code: string;
    constructor(message: string, reason: string) { super(message); this.code = reason; }
  },
  connectMobileHost: (...args: unknown[]) => mockConnect(...args),
  randomHex: () => mockRandomId(),
}));
jest.mock('../credentials', () => ({
  readHosts: () => mockReadHosts(),
  saveHost: (...args: unknown[]) => mockSaveHost(...args),
  updateHostSignalRoutes: (...args: unknown[]) => mockUpdateHostSignalRoutes(...args),
  forgetHost: () => Promise.resolve(),
  markHostRevoked: (...args: unknown[]) => mockMarkRevoked(...args),
}));
jest.mock('../attachments', () => ({
  attachmentIssue: jest.requireActual('../attachments').attachmentIssue,
  uploadAttachment: (...args: unknown[]) => mockUploadAttachment(...args),
  attachmentDraftPreviewsAvailable: (...args: unknown[]) => mockAttachmentDraftPreviewsAvailable(...args),
}));
jest.mock('../receivedImages', () => ({ BACKGROUND_IMAGE_MAX_BYTES: 1024 * 1024, ReceivedImages: class {
  forgetScope = mockForgetImages;
  forgetThread = mockForgetThreadImages;
  load = mockLoadImages;
  prefetch = mockPrefetchImages;
} }));
jest.mock('../conversationCache', () => ({
  CACHED_THREAD_MESSAGE_LIMIT: 120,
  TEXT_SEND_ATTEMPT_LIMIT: 64,
  ConversationCache: class {
    initialize = mockInitialize;
    allow = jest.fn();
    readSnapshot = mockSnapshot;
    hasThread = mockHasThread;
    hasMedia = mockHasMedia;
    readThread = mockThread;
    readDraft = mockReadDraft;
    writeDraft = mockWriteDraft;
    readAttachmentDraft = mockReadAttachmentDraft;
    writeAttachmentDraft = mockWriteAttachmentDraft;
    readTextSendAttempts = mockReadTextSendAttempts;
    writeTextSendAttempts = mockWriteTextSendAttempts;
    readRecentState = mockRecentState;
    writeRecentState = mockSaveRecentState;
    forget = mockForget;
    forgetThread = mockForgetThread;
    writeSnapshot = mockWriteSnapshot;
    writeThread = mockWriteThread;
    createThreadIfAbsent = mockCreateThread;
  },
}));

const host = 'a'.repeat(32);
const otherHost = 'b'.repeat(32);

function shortCode(record: MobileInvite, alternates?: string[]): string {
  function compact(hex: string) {
    return Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  }
  const link = formatMobilePairingCode({ endpoint: record.endpoints[0]!, alternates, pairingId: compact(record.host.id + record.credentialId),
    exchangeToken: compact(record.secret) });
  if (!link) throw new Error('Invalid pairing fixture');
  return link;
}

const invite = (id: string): MobileInvite => ({
  host: { id, name: '已配对电脑', platform: 'darwin' },
  credentialId: 'c'.repeat(32), secret: 'd'.repeat(64), endpoints: ['https://signals.example.test/mobile/v1/connect'],
});
const active: MobileConversation = {
  target: { kind: 'agent', id: 'work' }, workspaceId: 'work', workspaceName: '工作区', title: '工作区',
  phase: 'idle', updatedAt: 100, hasMessages: true,
};
const empty: MobileConversation = { ...active, target: { kind: 'agent', id: 'empty' }, updatedAt: 200, hasMessages: false, phase: 'working' };
const emptyKey = JSON.stringify([empty.target.kind, empty.target.id]);
const thread: MobileThread = { ...active, type: 'thread', canSend: true, messages: [{
  id: 'answer', role: 'assistant', text: '保存过的消息', createdAt: 100,
}] };
const snapshot = (conversation = active): MobileSnapshot => ({ type: 'snapshot', agents: [conversation, empty], conversations: [] });
const ref: MobileThreadRef = { hostId: host, ...active.target };
const localAttachment: MobileDraftAttachment = {
  id: '1'.repeat(32), name: '草稿.png', uri: 'file:///isolated-cache/draft.png', mimeType: 'image/png', size: 128,
};
const draftFingerprint = (text: string) => Buffer.from(sha256(Buffer.from(text))).toString('hex');
const message = (id: string, createdAt: number, text = id): MobileThread['messages'][number] =>
  ({ id, role: 'assistant', text, createdAt });
const historyPage = (messages: MobileThread['messages'], olderThan?: number): MobileThread =>
  ({ ...thread, messages, olderThan });

function fakeHistory(initial: MobileThread, older: Map<number, MobileThread | Promise<MobileThread>>) {
  let latest = initial;
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return snapshot();
    if (action.type === 'thread' && action.before === undefined) return latest;
    if (action.type === 'thread' && action.before !== undefined) {
      const page = older.get(action.before);
      if (page) return page;
    }
    throw new Error('Unexpected test request: ' + JSON.stringify(action));
  });
  mockThread.mockResolvedValue(undefined);
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  return { request, setLatest: (value: MobileThread) => { latest = value; } };
}

function holdHandshakes() {
  const attempts: { hostId: string; signal: AbortSignal; close: jest.Mock; request: jest.Mock; finish: () => void }[] = [];
  let running = 0;
  let peak = 0;
  mockConnect.mockImplementation((record: MobileInvite, signal: AbortSignal) => new Promise(resolve => {
    peak = Math.max(peak, ++running);
    const close = jest.fn();
    const request = jest.fn(async (action: MobileAction) => {
      if (action.type === 'thread') return thread;
      if (action.type === 'send') return { type: 'receipt' };
      return snapshot();
    });
    attempts.push({ hostId: record.host.id, signal, close, request, finish: () => {
      running--;
      resolve({ connection: { online: true, close, request }, host: record.host, endpoint: record.endpoints[0] });
    } });
  }));
  return { attempts, peak: () => peak };
}

const savedDevices = (count: number) => Array.from({ length: count }, (_, index) => invite((index + 1).toString(16).padStart(32, '0')));

beforeEach(() => {
  jest.clearAllMocks();
  mockReadHosts.mockResolvedValue([invite(host)]);
  mockSaveHost.mockResolvedValue(undefined);
  mockUpdateHostSignalRoutes.mockResolvedValue(undefined);
  mockInitialize.mockResolvedValue(undefined);
  mockSnapshot.mockResolvedValue(snapshot());
  mockWriteSnapshot.mockResolvedValue(undefined);
  mockThread.mockResolvedValue(thread);
  mockHasThread.mockReset().mockReturnValue(false);
  mockHasMedia.mockReset().mockReturnValue(false);
  mockWriteThread.mockResolvedValue(undefined);
  mockCreateThread.mockReset().mockResolvedValue('committed');
  mockReadDraft.mockResolvedValue(undefined);
  mockWriteDraft.mockResolvedValue(undefined);
  mockReadAttachmentDraft.mockResolvedValue(undefined);
  mockWriteAttachmentDraft.mockImplementation(async (_scope, _target, files: readonly MobileDraftAttachment[]) => files);
  mockUploadAttachment.mockResolvedValue(undefined);
  mockAttachmentDraftPreviewsAvailable.mockReturnValue(true);
  mockReadTextSendAttempts.mockResolvedValue([]);
  mockWriteTextSendAttempts.mockResolvedValue(undefined);
  mockRandomId.mockReset().mockReturnValue('a'.repeat(32));
  mockRecentState.mockResolvedValue(undefined);
  mockSaveRecentState.mockResolvedValue(undefined);
  mockForget.mockResolvedValue(undefined);
  mockForgetThread.mockResolvedValue(undefined);
  mockPrefetchImages.mockReset().mockResolvedValue(true);
  mockConnect.mockRejectedValue(new MobileConnectionError('设备离线'));
});

afterEach(() => jest.useRealTimers());

test('restores conversation text and contacts while offline and omits untouched agents from Recents', async () => {
  const client = new MobileController();
  await client.start();
  expect(client.getSnapshot().devices[0]).toMatchObject({ state: 'offline', agents: [active, empty] });
  expect(client.getSnapshot().recent).toEqual([ref]);
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.data?.messages[0]?.text).toBe('保存过的消息');
});

test('restores a staged attachment on an offline cold open and keeps it when a draft edit fails', async () => {
  mockReadAttachmentDraft.mockResolvedValue([localAttachment]);
  mockWriteAttachmentDraft.mockRejectedValueOnce(new Error('手机空间不足'));
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  await client.getSnapshot().openThread(ref);
  const model = client.getSnapshot();
  expect(model.thread?.attachmentDraftReady).toBe(true);
  expect(model.draftAttachments?.(ref)).toEqual([localAttachment]);
  expect(mockReadAttachmentDraft).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref);
  await expect(model.rememberDraftAttachments?.(ref, [])).rejects.toThrow('手机空间不足');
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([localAttachment]);
  expect(mockConnect).not.toHaveBeenCalled();
});

test('recovers vanished staged previews on reopen and send without restarting the controller', async () => {
  const reopened = { ...localAttachment, uri: 'file:///isolated-cache/reopened.png' };
  const forUpload = { ...localAttachment, uri: 'file:///isolated-cache/upload.png' };
  const available = new Set([localAttachment.uri, reopened.uri, forUpload.uri]);
  mockAttachmentDraftPreviewsAvailable.mockImplementation((files: MobileDraftAttachment[]) => files.every(file => available.has(file.uri)));
  mockReadAttachmentDraft.mockResolvedValueOnce([localAttachment]).mockResolvedValueOnce([reopened]).mockResolvedValueOnce([forUpload]);
  let stored: readonly TextSendAttempt[] = [];
  mockReadTextSendAttempts.mockImplementation(async () => stored);
  mockWriteTextSendAttempts.mockImplementation(async (_scope, _target, next: readonly TextSendAttempt[]) => { stored = next; });
  const request = jest.fn(async (action: MobileAction) => action.type === 'send' ? { type: 'receipt' }
    : (action.type === 'thread' ? thread : snapshot()));
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  client.getSnapshot().closeThread();
  await client.getSnapshot().openThread(ref);
  expect(mockReadAttachmentDraft).toHaveBeenCalledTimes(1);

  available.delete(localAttachment.uri);
  client.getSnapshot().closeThread();
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([reopened]);

  available.delete(reopened.uri);
  await client.getSnapshot().send(ref, '', [reopened]);
  expect(mockUploadAttachment).toHaveBeenCalledWith(forUpload, active.target, expect.any(Function));
  expect(mockReadAttachmentDraft).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenCalledWith({ type: 'send', target: active.target, text: '', attachmentIds: [forUpload.id] }, expect.any(String));
});

test('reports missing durable attachment data without dropping the in-memory draft', async () => {
  mockReadAttachmentDraft.mockResolvedValueOnce([localAttachment]).mockResolvedValue(undefined);
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  await client.getSnapshot().openThread(ref);
  mockAttachmentDraftPreviewsAvailable.mockReturnValue(false);
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.attachmentDraftReady).toBe(false);
  expect(client.getSnapshot().thread?.attachmentDraftError).toContain('无法恢复附件草稿');
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([localAttachment]);
  expect(mockWriteAttachmentDraft).not.toHaveBeenCalled();
});

test('restores composer access in place after the host makes an unavailable conversation readable', async () => {
  jest.useFakeTimers();
  let denied = true;
  mockReadAttachmentDraft.mockResolvedValueOnce([localAttachment]).mockResolvedValue(undefined);
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'thread' && denied) throw new MobileActionError('会话不存在', 'not_found');
    return action.type === 'thread' ? thread : snapshot();
  });
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  const client = new MobileController();
  client.setForeground(true);
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.draftDenied).toBe(true);
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([]);
  denied = false;
  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.data).toEqual(thread);
  expect(client.getSnapshot().thread?.attachmentDraftReady).toBe(true);
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([]);
  client.setForeground(false);
});

test('an attachment send with a lost receipt reuploads the frozen file and reuses its ID after restart', async () => {
  const expectedText = '带图草稿';
  let text = '';
  let files: readonly MobileDraftAttachment[] = [localAttachment];
  let stored: readonly TextSendAttempt[] = [];
  mockReadDraft.mockImplementation(async () => text);
  mockWriteDraft.mockImplementation(async (_scope, _target, value: string) => { text = value; });
  mockReadAttachmentDraft.mockImplementation(async () => files);
  mockWriteAttachmentDraft.mockImplementation(async (_scope, _target, next: readonly MobileDraftAttachment[]) => {
    expect(stored[0]?.cleanup).toEqual({ attachmentIds: [localAttachment.id],
      textHash: draftFingerprint(expectedText) });
    files = next;
    return files;
  });
  mockReadTextSendAttempts.mockImplementation(async () => stored);
  mockWriteTextSendAttempts.mockImplementation(async (_scope, _target, next: readonly TextSendAttempt[]) => { stored = next; });
  const ids: string[] = [];
  const request = jest.fn(async (action: MobileAction, id?: string) => {
    if (action.type === 'thread') return thread;
    if (action.type === 'send') {
      expect(action.attachmentIds).toEqual([localAttachment.id]);
      expect(stored[0]?.id).toBe(id);
      expect(text).toBe(expectedText);
      ids.push(id!);
      if (ids.length === 1) throw new Error('确认回复丢失');
      return { type: 'receipt' };
    }
    return action.type === 'discardUploads' ? { type: 'receipt' } : snapshot();
  });
  mockConnect.mockImplementation(async () => ({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  }));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  client.getSnapshot().rememberDraftText(ref, expectedText);
  await expect(client.getSnapshot().send(ref, expectedText, [localAttachment])).rejects.toThrow('未收到电脑确认');
  expect(files).toEqual([localAttachment]);
  expect(stored[0]?.cleanup).toBeUndefined();
  mockRandomId.mockReturnValue('f'.repeat(32));

  const restarted = new MobileController();
  await restarted.start();
  await restarted.getSnapshot().openThread(ref);
  await restarted.getSnapshot().send(ref, text, restarted.getSnapshot().draftAttachments?.(ref));
  expect(ids).toEqual(['a'.repeat(32), 'a'.repeat(32)]);
  expect(mockUploadAttachment.mock.calls.map(([file]) => file)).toEqual([localAttachment, localAttachment]);
  expect(text).toBe('');
  expect(files).toEqual([]);
  expect(stored).toEqual([]);
});

test('keeps both draft parts and the retry ID when persisting the receipt marker fails', async () => {
  let stored: readonly TextSendAttempt[] = [];
  mockReadDraft.mockResolvedValue('一并发送');
  mockReadAttachmentDraft.mockResolvedValue([localAttachment]);
  mockReadTextSendAttempts.mockImplementation(async () => stored);
  mockWriteTextSendAttempts.mockImplementation(async (_scope, _target, next: readonly TextSendAttempt[]) => {
    if (next.some(item => item.cleanup)) throw new Error('手机无法保存确认记录');
    stored = next;
  });
  const request = jest.fn(async (action: MobileAction) => action.type === 'send'
    ? { type: 'receipt' } : (action.type === 'thread' ? thread : snapshot()));
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().send(ref, '一并发送', [localAttachment]);
  expect(client.getSnapshot().draftText(ref)).toBe('一并发送');
  expect(client.getSnapshot().draftAttachments?.(ref)).toEqual([localAttachment]);
  expect(mockWriteAttachmentDraft).not.toHaveBeenCalled();
  expect(mockWriteDraft).not.toHaveBeenCalled();
  expect(stored).toEqual([{ fingerprint: expect.any(String), id: 'a'.repeat(32) }]);
  expect(client.getSnapshot().thread?.attachmentDraftError).toContain('请重试同一次发送');
});

test.each([
  ['matching text left after the attachment clear', ' 已发出的文字 ', [], '', []],
  ['a sent attachment left with newer text and a newer file', '新写入的文字', [
    localAttachment, { ...localAttachment, id: '2'.repeat(32) },
  ], '新写入的文字', ['2'.repeat(32)]],
] as const)('recovers an acknowledged attachment send after a cold launch with %s', async (_scenario, savedText, savedFiles, wantedText, wantedIds) => {
  const acknowledged: TextSendAttempt = { fingerprint: '1'.repeat(64), id: '2'.repeat(32), cleanup: {
    attachmentIds: [localAttachment.id],
    textHash: draftFingerprint(' 已发出的文字 '),
  } };
  mockReadDraft.mockResolvedValue(savedText);
  mockReadAttachmentDraft.mockResolvedValue(savedFiles);
  mockReadTextSendAttempts.mockResolvedValue([acknowledged]);
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  const opening = client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.attachmentDraftReady).toBe(false);
  await opening;
  expect(client.getSnapshot().thread?.attachmentDraftReady).toBe(true);
  expect(client.getSnapshot().draftText(ref)).toBe(wantedText);
  expect(client.getSnapshot().draftAttachments?.(ref).map(file => file.id)).toEqual(wantedIds);
  expect(mockWriteTextSendAttempts).toHaveBeenLastCalledWith(expect.anything(), ref, []);
  expect(mockUploadAttachment).not.toHaveBeenCalled();
});

test('remembers current authenticated dialing routes across disconnect and relaunch without replacing the grant', async () => {
  jest.useFakeTimers();
  const local = 'http://192.168.1.30:7331/mobile/v1/connect';
  const first = { endpoints: [local, 'https://first.example.test/mobile/v1/connect'], stunUrls: ['stun:stun.example.test:3478'] };
  const next = { endpoints: [local, 'https://next.example.test/mobile/v1/connect'], stunUrls: first.stunUrls };
  const cleared = { endpoints: [local], stunUrls: [] };
  const record = { ...invite(host), ...cleared };
  let stored: MobileInvite = record;
  let finishWrites!: () => void;
  const held = new Promise<void>(resolve => { finishWrites = resolve; });
  mockReadHosts.mockImplementation(async () => [stored]);
  mockUpdateHostSignalRoutes.mockImplementation(async (updated: MobileInvite) => {
    await held;
    stored = { ...updated, stunUrls: updated.stunUrls ?? [] };
  });
  mockReadDraft.mockResolvedValue('现有草稿');
  const peers = Array.from({ length: 3 }, (): {
    online: boolean;
    signalRoutes?: MobileSignalRoutes;
    onSignalRoutes?: (routes: MobileSignalRoutes) => void;
    close: jest.Mock;
    request: jest.Mock;
  } => ({ online: true, close: jest.fn(), request: jest.fn(async (action: MobileAction) =>
    action.type === 'thread' ? thread : snapshot()) }));
  mockConnect.mockImplementation(async (saved: MobileInvite) => ({
    host: saved.host, endpoint: saved.endpoints[0], connection: peers[mockConnect.mock.calls.length - 1],
  }));
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  const staleListener = peers[0]!.onSignalRoutes;
  staleListener?.(first);
  staleListener?.(next);
  staleListener?.(next);
  expect(mockUpdateHostSignalRoutes.mock.calls).toEqual([[{ ...record, ...first }], [{ ...record, ...next }]]);
  expect(peers[0]!.close).not.toHaveBeenCalled();
  expect(client.getSnapshot().thread?.data).toEqual(thread);
  expect(client.getSnapshot().draftText(ref)).toBe('现有草稿');

  client.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(0);
  expect(mockConnect).toHaveBeenNthCalledWith(2, { ...record, ...next }, expect.anything());
  staleListener?.(first);
  expect(mockUpdateHostSignalRoutes).toHaveBeenCalledTimes(2);
  finishWrites();
  await jest.advanceTimersByTimeAsync(0);
  expect(stored).toEqual({ ...record, ...next });

  client.setForeground(false);
  const restarted = new MobileController();
  await restarted.start();
  await restarted.getSnapshot().refresh();
  expect(mockConnect).toHaveBeenNthCalledWith(3, { ...record, ...next }, expect.anything());
  peers[2]!.onSignalRoutes?.(cleared);
  await jest.advanceTimersByTimeAsync(0);
  expect(stored).toEqual(record);
  expect(peers[2]!.close).not.toHaveBeenCalled();
  expect(mockReadDraft).toHaveBeenCalledWith({ hostId: host, credentialId: record.credentialId }, ref);
  expect(mockSaveHost).not.toHaveBeenCalled();
  expect(mockForget).not.toHaveBeenCalled();
});

test('uses the last working path without re-saving the same advertised routes on each reconnect', async () => {
  jest.useFakeTimers();
  const local = 'http://192.168.1.30:7331/mobile/v1/connect';
  const alternate = 'http://10.1.1.30:7331/mobile/v1/connect';
  const advertised = { endpoints: [local, alternate], stunUrls: [] };
  const record = { ...invite(host), ...advertised };
  mockReadHosts.mockResolvedValue([record]);
  mockConnect.mockImplementation(async () => ({
    host: record.host, endpoint: alternate,
    connection: { online: true, signalRoutes: advertised, close: jest.fn(), request: jest.fn(async () => snapshot()) },
  }));
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().refresh();
  client.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(0);
  expect(mockConnect).toHaveBeenNthCalledWith(2, { ...record, endpoints: [alternate, local] }, expect.anything());
  expect(mockUpdateHostSignalRoutes).not.toHaveBeenCalled();
  client.setForeground(false);
});

test('dismisses only the selected host, restores removal on restart, and restores a row after new activity', async () => {
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const first = new MobileController();
  await first.start();
  await first.getSnapshot().removeRecent(ref);
  const removed = mockSaveRecentState.mock.calls[0]?.[1];
  expect(removed.entries).toEqual([[JSON.stringify(['agent', 'work']), 100]]);
  expect(first.getSnapshot().recent.map(item => item.hostId)).toEqual([otherHost]);
  expect(first.getSnapshot().devices[0]?.agents).toContainEqual(active);

  mockRecentState.mockImplementation(async (scope: { hostId: string }) => scope.hostId === host ? removed : undefined);
  const restarted = new MobileController();
  await restarted.start();
  expect(restarted.getSnapshot().recent.map(item => item.hostId)).toEqual([otherHost]);

  mockSnapshot.mockResolvedValue(snapshot({ ...active, updatedAt: 101 }));
  const afterMessage = new MobileController();
  await afterMessage.start();
  expect(afterMessage.getSnapshot().recent.map(item => item.hostId)).toEqual([host, otherHost]);
});

test('undo recent removal restores the paired row and preserves pin changes and other hosts', async () => {
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const client = new MobileController();
  await client.start();
  const undo = await client.getSnapshot().removeRecent(ref);
  expect(undo).toEqual(expect.any(Function));
  await client.getSnapshot().setRecentPinned!(ref, true);
  if (undo) await undo();
  expect(client.getSnapshot().recent).toEqual([ref, { ...ref, hostId: otherHost }]);
  expect(client.getSnapshot().pinnedRecent).toContainEqual(ref);
  const removedAgain = await client.getSnapshot().removeRecent(ref);
  await client.getSnapshot().removeHost(host);
  const writes = mockSaveRecentState.mock.calls.length;
  if (removedAgain) await removedAgain();
  expect(mockSaveRecentState).toHaveBeenCalledTimes(writes);
});

test('retains recent items when dismissal cannot be saved', async () => {
  mockSaveRecentState.mockRejectedValue(new Error('存储不足'));
  const client = new MobileController();
  await client.start();
  await expect(client.getSnapshot().removeRecent(ref)).rejects.toThrow('存储不足');
  expect(client.getSnapshot().recent).toEqual([ref]);
});

test('viewing a manual conversation on the board keeps its dismissal until a mobile send adds activity', async () => {
  jest.useFakeTimers();
  const worker: MobileConversation = { ...active, target: { kind: 'worker', id: 'manual' }, phase: 'needs_you' };
  const opened = { hostId: host, ...worker.target };
  let current = worker;
  const deviceSnapshot = () => ({ ...snapshot(), conversations: [current] });
  mockSnapshot.mockResolvedValue(deviceSnapshot());
  mockThread.mockResolvedValue({ ...thread, ...worker });
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return deviceSnapshot();
    if (action.type === 'send') {
      current = { ...worker, updatedAt: 101, preview: action.text };
      return { type: 'receipt' };
    }
    return { ...thread, ...current };
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(opened, { fromBoard: true });
  expect(client.getSnapshot().recent).toContainEqual(opened);
  client.getSnapshot().closeThread();
  await client.getSnapshot().removeRecent(opened);

  await client.getSnapshot().openThread(opened, { fromBoard: true });
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.ref).toEqual(opened);
  expect(client.getSnapshot().recent).not.toContainEqual(opened);
  await client.getSnapshot().openThread(opened);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).not.toContainEqual(opened);

  await client.getSnapshot().send(opened, '手机端的新消息');
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).toContainEqual(opened);
});

test.each(['thread-first', 'snapshot-first', 'new-activity-first'] as const)(
  'viewing legacy board history preserves new activity but leaves the historical backfill out of Recents (%s)', async order => {
    jest.useFakeTimers();
    const legacy: MobileConversation = { ...active, target: { kind: 'worker', id: 'legacy-manual' },
      phase: 'needs_you', updatedAt: 90, hasMessages: undefined, preview: undefined };
    const backfill: MobileConversation = { ...legacy, hasMessages: true, updatedAt: 100, preview: '历史回复' };
    const newActivity = { ...backfill, updatedAt: order === 'new-activity-first' ? 101 : backfill.updatedAt, preview: '真正的新回复' };
    const opened = { hostId: host, ...legacy.target };
    let current = legacy;
    const deviceSnapshot = () => ({ ...snapshot(), conversations: [current] });
    mockSnapshot.mockResolvedValue(deviceSnapshot());
    mockThread.mockResolvedValue(undefined);
    let finish!: (page: MobileThread) => void;
    const page = new Promise<MobileThread>(resolve => { finish = resolve; });
    const request = jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? deviceSnapshot() : page);
    mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
    const client = new MobileController();
    await client.start();
    const opening = client.getSnapshot().openThread(opened, { fromBoard: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledWith({ type: 'thread', target: legacy.target });

    if (order !== 'thread-first') {
      current = order === 'snapshot-first' ? backfill : newActivity;
      await client.getSnapshot().refresh();
      expect(client.getSnapshot().recent).not.toContainEqual(opened);
    }
    finish({ ...thread, ...backfill, messages: [message('legacy-history', backfill.updatedAt, backfill.preview)] });
    await opening;
    if (order === 'thread-first') {
      current = backfill;
      await client.getSnapshot().refresh();
    }
    if (order !== 'new-activity-first') {
      expect(client.getSnapshot().recent).not.toContainEqual(opened);
      current = newActivity;
      client.getSnapshot().closeThread();
      await client.getSnapshot().refresh();
    }
    await jest.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().recent).toContainEqual(opened);
    expect(client.getSnapshot().unreadRecent).toContainEqual(opened);
  });

test.each([200, 199])('marks the first visible reply to a known empty contact unread at time %i', async activityTime => {
  jest.useFakeTimers();
  const previous = { ...active, updatedAt: 200, preview: '已有回复' };
  const appeared = { ...empty, hasMessages: true, updatedAt: activityTime, preview: '第一条回复' };
  const imported = { ...appeared, target: { ...appeared.target, id: 'unknown' }, preview: '补发的既有历史' };
  let current = { ...snapshot(previous), agents: [previous, empty] };
  mockSnapshot.mockResolvedValue(undefined);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request: async () => current }, host: invite(host).host });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).toEqual([ref]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);

  await client.getSnapshot().refresh();
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  current = { ...current, agents: [previous, appeared, imported] };
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  const newRef = { hostId: host, ...appeared.target };
  expect(client.getSnapshot().recent).toContainEqual(newRef);
  expect(client.getSnapshot().recent).toContainEqual({ hostId: host, ...imported.target });
  expect(client.getSnapshot().unreadRecent).toEqual([newRef]);
});

test('restores a first reply to a known empty contact when only its newer snapshot reached disk', async () => {
  jest.useFakeTimers();
  const previous = { ...active, updatedAt: 200, preview: '已有回复' };
  const appeared = { ...empty, hasMessages: true, updatedAt: 199, preview: '第一条回复' };
  let current = { ...snapshot(previous), agents: [previous, empty] };
  let savedSnapshot: MobileSnapshot | undefined;
  let savedRecents: RecentConversationState | undefined;
  mockSnapshot.mockImplementation(async () => savedSnapshot);
  mockRecentState.mockImplementation(async () => savedRecents);
  mockWriteSnapshot.mockImplementation(async (_, value: MobileSnapshot) => { savedSnapshot = value; });
  mockSaveRecentState.mockImplementation(async (_, value: RecentConversationState) => { savedRecents = value; });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request: async () => current }, host: invite(host).host });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);

  mockSaveRecentState.mockRejectedValueOnce(new Error('recents write interrupted'));
  current = { ...current, agents: [previous, appeared] };
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().unreadRecent).toEqual([]);

  const reopened = new MobileController();
  reopened.updateNetworkRoute(null);
  await reopened.start();
  const newRef = { hostId: host, ...appeared.target };
  expect(reopened.getSnapshot().recent).toContainEqual(newRef);
  expect(reopened.getSnapshot().unreadRecent).toEqual([newRef]);
});

test('keeps pins and unread markers on their own device and conversation across a relaunch', async () => {
  jest.useFakeTimers();
  mockSnapshot.mockResolvedValue(undefined);
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const worker = { ...active, target: { ...active.target, kind: 'worker' as const }, updatedAt: 110 };
  const workerRef = { ...ref, kind: 'worker' as const };
  const otherRef = { ...ref, hostId: otherHost };
  const snapshots = new Map<string, MobileSnapshot>([
    [host, { ...snapshot({ ...active, preview: '原回复' }), conversations: [worker] }],
    [otherHost, snapshot({ ...active, updatedAt: 130, preview: '另一台电脑的原回复' })],
  ]);
  const stored = new Map<string, RecentConversationState>();
  const reply = '同一时间戳的新回复';
  mockSaveRecentState.mockImplementation(async (scope: { hostId: string }, state: RecentConversationState) => {
    stored.set(scope.hostId, state);
  });
  mockRecentState.mockImplementation(async (scope: { hostId: string }) => stored.get(scope.hostId));
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    host: record.host, endpoint: record.endpoints[0],
    connection: { online: true, close: jest.fn(), request: async (action: MobileAction) =>
      action.type === 'thread' ? { ...thread, preview: reply, messages: [message('answer', 100, reply)] } : snapshots.get(record.host.id) },
  }));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).toEqual([otherRef, workerRef, ref]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);

  await client.getSnapshot().setRecentPinned!(ref, true);
  expect(client.getSnapshot().recent).toEqual([ref, otherRef, workerRef]);
  expect(client.getSnapshot().pinnedRecent).toEqual([ref]);
  await client.getSnapshot().removeRecent(ref);
  expect(client.getSnapshot().recent).toEqual([otherRef, workerRef]);
  expect(client.getSnapshot().devices[0].agents).toContainEqual({ ...active, preview: '原回复' });

  snapshots.set(host, { ...snapshot({ ...active, preview: reply }), conversations: [worker] });
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).toEqual([ref, otherRef, workerRef]);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);

  mockSnapshot.mockImplementation(async (scope: { hostId: string }) => snapshots.get(scope.hostId));
  const restarted = new MobileController();
  await restarted.start();
  expect(restarted.getSnapshot().pinnedRecent).toEqual([ref]);
  expect(restarted.getSnapshot().unreadRecent).toEqual([ref]);
  restarted.setForeground(true);
  await restarted.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(restarted.getSnapshot().thread?.data?.messages.at(-1)?.text).toBe(reply);
  expect(restarted.getSnapshot().unreadRecent).toEqual([]);
  expect(stored.get(host)?.activity?.find(row => row[0] === JSON.stringify(['agent', 'work']))?.[3]).toBe(false);
  await restarted.getSnapshot().setRecentPinned!(ref, false);
  expect(restarted.getSnapshot().recent).toEqual([otherRef, workerRef, ref]);
  restarted.setForeground(false);
});

test.each([false, true])('recovers an unread reply on relaunch when the snapshot was saved before recents (dismissed=%s)', async dismissed => {
  const key = JSON.stringify([ref.kind, ref.id]);
  const newlyListed = { ...active, target: { kind: 'agent' as const, id: 'new' }, updatedAt: active.updatedAt + 1 };
  const updated = { ...active, preview: '同一时间戳的新回复' };
  const otherRef = { ...ref, hostId: otherHost };
  const snapshots = new Map([
    [host, { ...snapshot(updated), agents: [updated, newlyListed] }],
    [otherHost, snapshot({ ...active, preview: '另一台电脑的原回复' })],
  ]);
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockSnapshot.mockImplementation(async (scope: { hostId: string }) => ({
    ...snapshots.get(scope.hostId), observation: scope.hostId === host ? 8 : 5,
  }));
  mockRecentState.mockImplementation(async (scope: { hostId: string }) => scope.hostId === host ? {
    entries: dismissed ? [[key, active.updatedAt]] : [], pinned: [key], observation: 7,
    activity: [[key, active.updatedAt, '原来已读的摘要', false]],
  } : undefined);
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    host: record.host, endpoint: record.endpoints[0],
    connection: { online: true, close: jest.fn(), request: async () => snapshots.get(record.host.id) },
  }));
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  expect(client.getSnapshot().recent).toEqual([ref, { hostId: host, ...newlyListed.target }, otherRef]);
  expect(client.getSnapshot().pinnedRecent).toEqual([ref]);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  expect(mockSaveRecentState).not.toHaveBeenCalled();

  client.updateNetworkRoute('wifi');
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  expect(client.getSnapshot().pinnedRecent).toEqual([ref]);
  expect(mockWriteSnapshot).not.toHaveBeenCalled();
  expect(mockSaveRecentState).not.toHaveBeenCalled();
});

test('a failed snapshot write cannot revive a dismissed reply at the same timestamp after relaunch', async () => {
  jest.useFakeTimers();
  const key = JSON.stringify([ref.kind, ref.id]);
  const seen = { ...active, preview: '后来已读并关闭的回复' };
  const latest = snapshot(seen);
  const oldSnapshot = { ...snapshot({ ...active, preview: '原来的回复' }), observation: 7 };
  mockSnapshot.mockResolvedValue(oldSnapshot);
  mockRecentState.mockResolvedValue({ entries: [[key, seen.updatedAt]], pinned: [key], observation: 8,
    activity: [[key, seen.updatedAt, seen.preview, false]] });
  mockConnect.mockResolvedValue({
    host: invite(host).host, endpoint: invite(host).endpoints[0],
    connection: { online: true, close: jest.fn(), request: async () => latest },
  });
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  expect(client.getSnapshot().recent).toEqual([]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);

  client.updateNetworkRoute('wifi');
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().recent).toEqual([]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  const scope = { hostId: host, credentialId: invite(host).credentialId };
  expect(mockWriteSnapshot).toHaveBeenCalledWith(scope, { ...latest, observation: 9, syncedAt: expect.any(Number) });
  expect(mockSaveRecentState).toHaveBeenCalledWith(scope, {
    entries: [[key, seen.updatedAt]], pinned: [key], emptyTargets: [emptyKey], observation: 9,
    activity: [[key, seen.updatedAt, seen.preview, false]],
  });
  await client.getSnapshot().refresh();
  await jest.advanceTimersByTimeAsync(0);
  expect(mockWriteSnapshot).toHaveBeenCalledTimes(1);
  expect(mockSaveRecentState).toHaveBeenCalledTimes(1);
});

test('legacy snapshots preserve equal-time closures and recover only advancing activity', async () => {
  jest.useFakeTimers();
  const key = JSON.stringify([ref.kind, ref.id]);
  const next = { ...active, target: { kind: 'agent' as const, id: 'next' }, updatedAt: active.updatedAt + 1 };
  const nextKey = JSON.stringify([next.target.kind, next.target.id]);
  mockSnapshot.mockResolvedValue({ ...snapshot(), agents: [{ ...active, preview: '同一时间戳下无法排序的回复' }, next] });
  mockRecentState.mockResolvedValue({
    entries: [[key, active.updatedAt], [nextKey, active.updatedAt]], pinned: [key],
    activity: [[key, active.updatedAt, '另一份已读摘要', false], [nextKey, active.updatedAt, '已读的旧时间', false]],
  });
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  const nextRef = { hostId: host, ...next.target };
  expect(client.getSnapshot().recent).toEqual([nextRef]);
  expect(client.getSnapshot().unreadRecent).toEqual([nextRef]);
  expect(mockSaveRecentState).not.toHaveBeenCalled();
});

test('migrates an older dismissal-only record without marking imported history unread', async () => {
  const key = JSON.stringify([ref.kind, ref.id]);
  const visible = { ...active, updatedAt: active.updatedAt + 1, target: { kind: 'agent' as const, id: 'other' } };
  mockSnapshot.mockResolvedValue({ ...snapshot(), agents: [active, visible] });
  mockRecentState.mockResolvedValue({ entries: [[key, active.updatedAt]] });
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  expect(client.getSnapshot().recent).toEqual([{ hostId: host, ...visible.target }]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  expect(mockSaveRecentState).not.toHaveBeenCalled();
});

test.each([
  ['no cached history', undefined],
  ['history from before the unread activity', thread],
  ['older history with the same timestamp as the unread activity', { ...thread, updatedAt: 101, preview: '旧回复' }],
  ['cached metadata with no readable history', { ...thread, updatedAt: 101, preview: '还没有读到的回复', messages: [] }],
] as const)('keeps an unread recent badge offline with %s', async (_scenario, cached) => {
  jest.useFakeTimers();
  const key = JSON.stringify(['agent', 'work']);
  const updated = { ...active, updatedAt: 101, preview: '还没有读到的回复' };
  mockSnapshot.mockResolvedValue(snapshot(updated));
  mockRecentState.mockResolvedValue({ entries: [], pinned: [key], activity: [[key, 101, updated.preview, true]] });
  mockThread.mockResolvedValue(cached);
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  client.setForeground(true);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);

  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toBe(cached);
  if (!cached) expect(client.getSnapshot().thread?.error).toBeTruthy();
  client.getSnapshot().closeThread();
  expect(client.getSnapshot().pinnedRecent).toEqual([ref]);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  expect(mockSaveRecentState).not.toHaveBeenCalled();
  client.setForeground(false);
});

test('clears unread while offline when opening displays current cached history', async () => {
  jest.useFakeTimers();
  const key = JSON.stringify(['agent', 'work']);
  const preview = '缓存中的新回复';
  const updated = { ...active, updatedAt: 101, preview };
  const cached = { ...thread, ...updated, messages: [message('latest', 101, preview)] };
  mockSnapshot.mockResolvedValue(snapshot(updated));
  mockRecentState.mockResolvedValue({ entries: [[key, 101]], pinned: [key], activity: [[key, 101, preview, true]] });
  mockThread.mockResolvedValue(cached);
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  client.setForeground(true);
  expect(client.getSnapshot().recent).toEqual([]);

  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages.at(-1)?.text).toBe(preview);
  expect(client.getSnapshot().pinnedRecent).toEqual([ref]);
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  expect(mockSaveRecentState).toHaveBeenLastCalledWith(expect.anything(), {
    entries: [], pinned: [key], activity: [[key, 101, preview, false]], emptyTargets: [emptyKey],
  });
  client.setForeground(false);
});

test('keeps newer activity unread until the live thread receives its reply', async () => {
  jest.useFakeTimers();
  const key = JSON.stringify(['agent', 'work']);
  const preview = '连线后收到的回复';
  const updated = { ...active, updatedAt: 101, preview };
  let finishThread!: (value: MobileThread) => void;
  const live = new Promise<MobileThread>(resolve => { finishThread = resolve; });
  const request = jest.fn(async (action: MobileAction) => action.type === 'thread' ? live : snapshot(updated));
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request }, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  const client = new MobileController();
  client.updateNetworkRoute(null);
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toBe(thread);
  expect(client.getSnapshot().unreadRecent).toEqual([]);

  client.updateNetworkRoute('wifi');
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toBe(thread);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  finishThread({ ...thread, ...updated, messages: [message('latest', 101, preview)] });
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages.at(-1)?.text).toBe(preview);
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  expect(mockSaveRecentState).toHaveBeenLastCalledWith(expect.anything(), {
    entries: [], pinned: [], observation: 1, activity: [[key, 101, preview, false]], emptyTargets: [emptyKey],
  });
  client.setForeground(false);
});

test('clears known unread activity from a fresh host thread with a differently summarized preview', async () => {
  jest.useFakeTimers();
  const key = JSON.stringify(['agent', 'work']);
  const preview = '快照较短的历史窗口生成的摘要';
  const updated = { ...active, updatedAt: 101, preview };
  const live = { ...thread, ...updated, preview: '会话较长的历史窗口生成的摘要', messages: [message('latest', 101)] };
  mockSnapshot.mockResolvedValue(snapshot(updated));
  mockRecentState.mockResolvedValue({ entries: [], pinned: [], activity: [[key, 101, preview, true]] });
  mockThread.mockResolvedValue(undefined);
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request: async (action: MobileAction) =>
      action.type === 'thread' ? live : snapshot(updated) },
    host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages.at(-1)?.id).toBe('latest');
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  client.setForeground(false);
});

test('a revoked pairing removes cached history from the model and erases the cache scope', async () => {
  mockConnect.mockRejectedValue(new MobileConnectionError('已撤销', 'pairing'));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await expect(client.getSnapshot().retryHost(host)).rejects.toThrow('已撤销');
  expect(client.getSnapshot().recent).toEqual([]);
  expect(client.getSnapshot().thread?.data).toBeUndefined();
  expect(mockForget).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId });
  expect(mockMarkRevoked).toHaveBeenCalledWith(invite(host));
  expect(mockForgetImages).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId });
  expect(mockConnect).toHaveBeenCalledTimes(1);
});

test('an unverified pairing rejection keeps the desktop, transcript and offline cache retryable', async () => {
  mockConnect.mockRejectedValue(new MobileConnectionError('电脑未接受配对，请检查桌面端。', 'pairing-rejected'));
  mockReadDraft.mockResolvedValue('已经保存的草稿');
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await expect(client.getSnapshot().retryHost(host)).rejects.toThrow('电脑未接受配对');
  expect(client.getSnapshot().devices[0]?.state).toBe('offline');
  expect(client.getSnapshot().thread?.data?.messages).toEqual(thread.messages);
  expect(client.getSnapshot().draftText(ref)).toBe('已经保存的草稿');
  expect(mockMarkRevoked).not.toHaveBeenCalled();
  expect(mockForget).not.toHaveBeenCalled();
  expect(mockForgetImages).not.toHaveBeenCalled();
});

test('clears only the unavailable thread when the authenticated host returns not_found', async () => {
  const connection = {
    online: true, close: jest.fn(), request: jest.fn(async (action: MobileAction) => {
      if (action.type === 'thread') throw new MobileActionError('会话不存在', 'not_found');
      return snapshot();
    }),
  };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  const denied = new Promise<void>(resolve => {
    const stop = client.subscribe(() => {
      if (client.getSnapshot().thread?.error !== '会话不存在') return;
      stop();
      resolve();
    });
  });
  await client.getSnapshot().openThread(ref);
  await denied;
  expect(client.getSnapshot().thread).toMatchObject({ data: undefined, error: '会话不存在' });
  expect(client.getSnapshot().recent).toEqual([]);
  expect(client.getSnapshot().devices[0]?.agents).toEqual([empty]);
  expect(mockForgetThread).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref);
  expect(mockForgetThreadImages).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref);
  expect(mockForget).not.toHaveBeenCalled();
});

test('reads host-scoped locally saved media offline and refuses a preview that finishes after removal', async () => {
  const client = new MobileController();
  await client.start();
  mockLoadImages.mockResolvedValueOnce('file:///offline.png');
  await expect(client.getSnapshot().loadImage?.(ref, 'message', 'media')).resolves.toBe('file:///offline.png');
  expect(mockLoadImages).toHaveBeenCalledWith(
    { hostId: host, credentialId: invite(host).credentialId },
    { type: 'image', target: active.target, messageId: 'message', imageId: 'media' },
    undefined
  );

  let finish!: (uri: string) => void;
  mockLoadImages.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  const pending = client.getSnapshot().loadWorkspaceAvatar!(host, active.workspaceId, 'avatar');
  await client.getSnapshot().removeHost(host);
  finish('file:///removed.png');
  await expect(pending).rejects.toThrow('已无法访问');
});

test('commits a negotiated snapshot only when all pages agree and skips unchanged poll data', async () => {
  const revision = 'd'.repeat(64);
  const cursor = 'c'.repeat(32);
  const worker = { ...active, target: { kind: 'worker', id: 'worker' } as const };
  const changed = { ...active, title: '新工作区' };
  let finish!: (value: unknown) => void;
  const connection = {
    supportsSnapshotPages: true, online: true, close: jest.fn(),
    request: jest.fn()
      .mockResolvedValueOnce({ type: 'snapshotPage', revision, agents: [changed], conversations: [], cursor })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ type: 'snapshotPage', revision, unchanged: true })
      .mockResolvedValueOnce({ type: 'snapshotPage', revision: 'e'.repeat(64), agents: [empty], conversations: [], cursor })
      .mockResolvedValueOnce({ type: 'snapshotPage', revision, agents: [], conversations: [] }),
  };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  const connecting = client.getSnapshot().retryHost(host);
  for (let step = 0; step < 5 && !finish; step++) await Promise.resolve();
  expect(connection.request).toHaveBeenNthCalledWith(1, { type: 'snapshotPage', revision: undefined });
  expect(connection.request).toHaveBeenNthCalledWith(2, { type: 'snapshotPage', cursor });
  expect(client.getSnapshot().devices[0]?.agents).toEqual([active, empty]);
  finish({ type: 'snapshotPage', revision, agents: [], conversations: [worker] });
  await connecting;
  expect(client.getSnapshot().devices[0]).toMatchObject({ state: 'online', agents: [changed], conversations: [worker] });
  await client.getSnapshot().refresh();
  expect(connection.request).toHaveBeenNthCalledWith(3, { type: 'snapshotPage', revision });
  expect(client.getSnapshot().devices[0]?.agents).toEqual([changed]);
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().devices[0]).toMatchObject({ state: 'online', agents: [changed], conversations: [worker], error: '电脑返回了不受支持的设备资料。' });
});

test('a desktop with an oversized snapshot keeps its authorized conversation usable and retries the list independently', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const oversized = '会话列表超过手机同步上限。';
  const freshThread = historyPage([message('new-answer', 101, '桌面新回复')]);
  const updated = { ...active, preview: '桌面新回复', updatedAt: 101 };
  let blocked = true;
  const connection = {
    supportsSnapshotPages: true,
    online: true,
    close: jest.fn(),
    request: jest.fn(async (action: MobileAction, _id?: string) => {
      if (action.type === 'thread') return freshThread;
      if (action.type === 'send') return { type: 'receipt' };
      if (blocked) throw new MobileActionError(oversized, 'failed');
      return { type: 'snapshotPage', revision: 'd'.repeat(64), agents: [updated, empty], conversations: [] };
    }),
  };
  const healthy = { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()) };
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: record.host.id === host ? connection : healthy,
    host: record.host,
    endpoint: record.endpoints[0],
  }));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();

  expect(client.getSnapshot().devices[0]).toMatchObject({ state: 'online', agents: [active, empty], error: oversized });
  expect(client.getSnapshot().devices[1]).toMatchObject({ state: 'online', agents: [active, empty] });
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages).toEqual(freshThread.messages);
  await expect(client.getSnapshot().send(ref, '从已知会话发送')).resolves.toBeUndefined();
  expect(connection.request).toHaveBeenCalledWith({ type: 'send', target: active.target, text: '从已知会话发送' }, 'a'.repeat(32));
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices[0]?.error).toBe(oversized);

  blocked = false;
  await client.getSnapshot().retryHost(host);
  expect(client.getSnapshot().devices[0]).toMatchObject({ state: 'online', agents: [updated, empty], error: undefined });
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(connection.close).not.toHaveBeenCalled();
  expect(mockMarkRevoked).not.toHaveBeenCalled();
  expect(mockForget).not.toHaveBeenCalled();
});

test('connected desktops share two automatic snapshot reads while conversation traffic and a manual retry stay responsive', async () => {
  jest.useFakeTimers();
  const records = savedDevices(12);
  const ids = records.map(record => record.host.id);
  const revision = 'd'.repeat(64);
  const cursor = 'c'.repeat(32);
  const requests: { id: string; cursor?: string; finish: (next?: string) => void }[] = [];
  const sent: string[] = [];
  const page = (next?: string) => ({
    type: 'snapshotPage', revision, agents: [active], conversations: [], cursor: next,
  });
  let holdSnapshots = false;
  mockReadHosts.mockResolvedValue(records);
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    host: record.host, endpoint: record.endpoints[0], connection: {
      online: true, close: jest.fn(), supportsSnapshotPages: true,
      request: async (action: MobileAction) => {
        if (action.type === 'thread') return thread;
        if (action.type === 'send') {
          sent.push(record.host.id);
          return { type: 'receipt' };
        }
        if (action.type !== 'snapshotPage') throw new Error('Unexpected test request');
        if (!holdSnapshots) return page();
        return new Promise(resolve => requests.push({
          id: record.host.id, cursor: action.cursor, finish: next => resolve(page(next)),
        }));
      },
    },
  }));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().devices.every(device => device.state === 'online')).toBe(true);

  holdSnapshots = true;
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(6000);
  expect(requests.map(item => item.id)).toEqual(ids.slice(0, 2));

  const activeRef = { ...ref, hostId: ids[11]! };
  await client.getSnapshot().openThread(activeRef);
  await client.getSnapshot().send(activeRef, '列表正在同步时发送');
  expect(client.getSnapshot().thread?.data?.messages).toEqual(thread.messages);
  expect(sent).toEqual([ids[11]]);
  const retry = client.getSnapshot().retryHost(ids[10]!);
  await jest.advanceTimersByTimeAsync(0);
  expect(requests.map(item => item.id)).toEqual([ids[0], ids[1], ids[11], ids[10]]);

  requests[0]!.finish(cursor);
  await jest.advanceTimersByTimeAsync(0);
  expect(requests[4]).toMatchObject({ id: ids[0], cursor });
  expect(requests).toHaveLength(5);
  requests[4]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(requests[5]?.id).toBe(ids[2]);

  await client.getSnapshot().removeHost(ids[3]!);
  requests[1]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(requests[6]?.id).toBe(ids[4]);
  client.setForeground(false);
  for (const index of [2, 3, 5, 6]) requests[index]!.finish();
  await retry;
  await jest.advanceTimersByTimeAsync(0);
  expect(requests).toHaveLength(7);
});

test('retains loaded history in host order when the live window changes across equal or out-of-order timestamps', async () => {
  jest.useFakeTimers();
  const backlog = [message('old-a', 110), message('old-b', 100)];
  const overlap = message('overlap', 100, '正在生成');
  const newer = message('new', 90);
  const history = fakeHistory(historyPage([overlap], 5), new Map([[5, historyPage(backlog, 3)]]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().loadOlder(ref);
  expect(client.getSnapshot().thread?.data?.messages).toEqual([...backlog, overlap]);

  const finished = { ...overlap, text: '已经完成' };
  history.setLatest(historyPage([finished, newer], 5));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  const visible = client.getSnapshot().thread?.data;
  expect(visible?.messages).toEqual([...backlog, finished, newer]);
  expect(visible?.olderThan).toBe(3);

  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.data).toBe(visible);
  client.setForeground(false);
});

test.each(['cache', 'host'])('reopening merges a cached earlier page when %s responds first', async first => {
  jest.useFakeTimers();
  const early = message('previous-page', 100);
  const overlap = message('streaming', 100, '尚未生成完');
  const updated = { ...overlap, text: '生成完成' };
  const latest = message('latest', 90);
  let finishCache!: (data: MobileThread) => void;
  let finishLive!: (data: MobileThread) => void;
  const cached = new Promise<MobileThread>(resolve => { finishCache = resolve; });
  const live = new Promise<MobileThread>(resolve => { finishLive = resolve; });
  const history = fakeHistory(historyPage([]), new Map());
  history.request.mockImplementation(async action => action.type === 'thread' ? live : snapshot());
  mockThread.mockReturnValue(cached);
  const client = new MobileController();
  await client.start();
  const opening = client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target });

  const cache = () => finishCache(historyPage([early, overlap], 3));
  const host = () => finishLive(historyPage([updated, latest], 5));
  (first === 'cache' ? cache : host)();
  await jest.advanceTimersByTimeAsync(0);
  (first === 'cache' ? host : cache)();
  await opening;
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [early, updated, latest], olderThan: 3 });
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(1);
});

test.each([undefined, 4])('reopening a cursorless cache restores verified history and the live cursor %s', async cursor => {
  jest.useFakeTimers();
  const earliest = message('verified-prefix', 99);
  const overlap = message('last-cached', 100);
  const latest = message('latest', 101);
  const history = fakeHistory(historyPage([overlap, latest], 7), new Map([[7, historyPage([earliest], cursor)]]));
  mockThread.mockResolvedValue(historyPage([earliest, overlap]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 7 });
  expect(client.getSnapshot().thread?.data?.messages).toEqual([earliest, overlap, latest]);
  expect(client.getSnapshot().thread?.data?.olderThan).toBe(cursor);

  const next = message('another', 102);
  history.setLatest(historyPage([latest, next], 8));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages).toEqual([earliest, overlap, latest, next]);
  expect(client.getSnapshot().thread?.data?.olderThan).toBe(cursor);
  client.setForeground(false);
});

test.each([
  { label: 'empty', messages: [] },
  { label: 'replacement', messages: [message('replacement', 101)] },
])('a live complete reset discards the old cache ($label)', async ({ messages }) => {
  jest.useFakeTimers();
  const history = fakeHistory(historyPage(messages), new Map());
  mockThread.mockResolvedValue(historyPage([message('retired', 100)], 3));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages).toEqual(messages);
  expect(client.getSnapshot().thread?.data?.olderThan).toBeUndefined();
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(1);
});

test('a first live page containing the complete cached prefix preserves the live cursor without a backfill', async () => {
  jest.useFakeTimers();
  const cached = message('first', 100);
  const current = { ...cached, text: '更新后的正文' };
  const history = fakeHistory(historyPage([current], 5), new Map());
  mockThread.mockResolvedValue(historyPage([cached]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [current], olderThan: 5 });
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(1);
});

test('reconciling a clipped cache stops after the bounded backfill and keeps the remaining live cursor', async () => {
  jest.useFakeTimers();
  const old = message('outside-backfill', 1);
  const head = message('latest', 7);
  const extra = message('verified-later', 6);
  const history = fakeHistory(historyPage([head], 9), new Map([
    [9, historyPage([], 7)], [7, historyPage([], 5)], [5, historyPage([extra], 3)], [3, historyPage([old])],
  ]));
  mockThread.mockResolvedValue(historyPage([old, head]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [extra, head], olderThan: 3 });
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(4);
  await client.getSnapshot().loadOlder(ref);
  expect(client.getSnapshot().thread?.data?.messages).toEqual([old, extra, head]);
});

test('a legacy cache at 120 messages retains its older visible prefix without repeated backfill when reopening', async () => {
  jest.useFakeTimers();
  const rows = Array.from({ length: 144 }, (_, index) => message(`turn-${index + 1}`, index + 1));
  const retained = rows.slice(-120);
  const head = historyPage(rows.slice(-24), 120);
  const older = new Map([120, 96, 72].map(before => [before, historyPage(rows.slice(before - 24, before), before - 24)]));
  const history = fakeHistory(head, older);
  mockThread.mockResolvedValue(historyPage(retained));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: retained, olderThan: 48 });
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(4);
  const saved = mockWriteThread.mock.lastCall?.[1];
  expect(saved?.messages).toEqual(retained);
  expect(saved?.historyCheckpoints).toContainEqual([rows[48]!.id, 48]);

  mockThread.mockResolvedValue(saved);
  history.request.mockClear();
  client.getSnapshot().closeThread();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: retained, olderThan: 48 });
  expect(history.request.mock.calls.filter(([action]) => action.type === 'thread')).toHaveLength(1);
});

test('loading an overlap for a checkpoint within a cached page leaves already visible rows in host order', async () => {
  jest.useFakeTimers();
  const rows = Array.from({ length: 8 }, (_, index) => message(`turn-${index + 1}`, index + 1));
  const history = fakeHistory(historyPage(rows.slice(6), 6), new Map([
    [6, historyPage(rows.slice(4, 6), 4)],
    [4, historyPage(rows.slice(2, 4))],
  ]));
  mockThread.mockResolvedValue({ ...historyPage(rows, 6), historyCheckpoints: [[rows[6]!.id, 6]] });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages).toEqual(rows);
  await client.getSnapshot().loadOlder(ref);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 6 });
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: rows, olderThan: 4 });
  await client.getSnapshot().loadOlder(ref);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: rows.slice(2), olderThan: undefined });
});

test('an old pagination denial cannot erase a different read of the reopened thread', async () => {
  jest.useFakeTimers();
  const stale = message('stale', 100);
  const replacement = message('replacement', 101);
  let rejectPage!: (error: Error) => void;
  const blocked = new Promise<MobileThread>((_resolve, reject) => { rejectPage = reject; });
  const history = fakeHistory(historyPage([stale], 5), new Map([[5, blocked]]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  const pending = client.getSnapshot().loadOlder(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 5 });
  client.getSnapshot().closeThread();
  history.setLatest(historyPage([replacement]));
  await client.getSnapshot().openThread(ref);
  rejectPage(new MobileActionError('之前的分页失效', 'not_found'));
  await pending;
  expect(mockForgetThread).not.toHaveBeenCalled();
  expect(client.getSnapshot().thread?.data?.messages).toEqual([replacement]);
});

test('negotiated polls keep the loaded history and apply composer changes when the latest revision changes', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue(undefined);
  const firstRevision = 'a'.repeat(64);
  const nextRevision = 'b'.repeat(64);
  const backlog = message('earlier', 110);
  const overlap = message('overlap', 100);
  const models = [{ id: 'fast', label: '快速' }, { id: 'deep', label: '深入' }];
  const initial = { ...historyPage([overlap], 5), revision: firstRevision, composer: { models, modelId: 'fast' } };
  const changed = { ...initial, revision: nextRevision, composer: { models, modelId: 'deep' } };
  let reply: unknown = initial;
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'thread') return action.before === undefined ? reply : historyPage([backlog], 3);
    return snapshot();
  });
  const connection = { online: true, close: jest.fn(), supportsThreadRevisions: true, request };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().loadOlder(ref);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target });
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 5 });
  const visible = client.getSnapshot().thread?.data;
  expect(visible).toMatchObject({ messages: [backlog, overlap], olderThan: 3, composer: { modelId: 'fast' } });

  reply = { type: 'threadUnchanged', revision: firstRevision };
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target, revision: firstRevision });
  expect(client.getSnapshot().thread?.data).toBe(visible);

  reply = changed;
  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [backlog, overlap], olderThan: 3, composer: { modelId: 'deep' } });
  reply = { type: 'threadUnchanged', revision: nextRevision };
  await jest.advanceTimersByTimeAsync(1300);
  expect(request).toHaveBeenLastCalledWith({ type: 'thread', target: active.target, revision: nextRevision });
  expect(client.getSnapshot().thread?.error).toBeUndefined();
  client.setForeground(false);
});

test('invalid negotiated revisions preserve the last good page and a replacement route fetches a fresh page', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue(undefined);
  const trustedRevision = 'a'.repeat(64);
  const trustedMessage = message('trusted', 7);
  const newMessage = message('new-route', 9);
  let reply: unknown = { ...historyPage([trustedMessage]), revision: trustedRevision };
  const before = {
    online: true, close: jest.fn(), supportsThreadRevisions: true,
    request: jest.fn(async (action: MobileAction) => action.type === 'thread' ? reply : snapshot()),
  };
  const after = {
    online: true, close: jest.fn(), supportsThreadRevisions: true,
    request: jest.fn(async (action: MobileAction) =>
      action.type === 'thread' ? { ...historyPage([newMessage]), revision: 'b'.repeat(64) } : snapshot()),
  };
  const result = (connection: typeof before | typeof after) => ({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  mockConnect.mockResolvedValueOnce(result(before)).mockResolvedValueOnce(result(after));
  const client = new MobileController();
  await client.start();
  client.updateNetworkRoute('wifi');
  await client.getSnapshot().openThread(ref);
  const visible = client.getSnapshot().thread?.data;
  expect(visible?.messages).toEqual([trustedMessage]);

  reply = { type: 'threadUnchanged', revision: 'c'.repeat(64) };
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.error).toBe('电脑返回了不支持的会话版本。');
  expect(client.getSnapshot().thread?.data).toBe(visible);

  reply = { ...historyPage([newMessage]), revision: 'A'.repeat(64) };
  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.error).toBe('电脑返回了不支持的会话版本。');
  expect(client.getSnapshot().thread?.data).toBe(visible);
  reply = { type: 'threadUnchanged', revision: trustedRevision };
  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.data).toBe(visible);
  expect(client.getSnapshot().thread?.error).toBeUndefined();

  client.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(0);
  expect(after.request).toHaveBeenCalledWith({ type: 'thread', target: active.target });
  expect(after.request).not.toHaveBeenCalledWith({ type: 'thread', target: active.target, revision: trustedRevision });
  expect(client.getSnapshot().thread?.data?.messages).toEqual([newMessage]);
  client.setForeground(false);
});

test('a receipt waits for a fresh live turn, and resume and disconnect invalidate older observations', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue(undefined);
  const idleRevision = 'a'.repeat(64);
  const activeRevision = 'b'.repeat(64);
  let reply: unknown = { ...thread, revision: idleRevision, turnState: 'idle' };
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'send') return { type: 'receipt' };
    if (action.type === 'thread') return reply;
    return snapshot();
  });
  const connection = { online: true, close: jest.fn(), supportsThreadRevisions: true, request,
    onClose: undefined as ((error: Error) => void) | undefined };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.turnState).toBe('idle');

  let showProcessing!: (page: MobileThread) => void;
  reply = new Promise<MobileThread>(resolve => { showProcessing = resolve; });
  await client.getSnapshot().send(ref, '检查一下');
  expect(client.getSnapshot().thread).toMatchObject({ delivery: 'sent', turnState: undefined });
  const activePage: MobileThread = { ...thread, revision: activeRevision, turnState: 'processing' };
  showProcessing(activePage);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread).toMatchObject({ delivery: undefined, turnState: 'processing' });
  expect(mockWriteThread.mock.lastCall?.[1]).not.toHaveProperty('turnState');

  let stalePoll!: (page: MobileThread) => void;
  reply = new Promise<MobileThread>(resolve => { stalePoll = resolve; });
  await jest.advanceTimersByTimeAsync(1300);
  client.setForeground(false);
  let confirmResume!: (page: unknown) => void;
  reply = new Promise(resolve => { confirmResume = resolve; });
  client.setForeground(true);
  stalePoll(activePage);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.turnState).toBeUndefined();
  confirmResume({ type: 'threadUnchanged', revision: activeRevision });
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.turnState).toBe('processing');

  connection.online = false;
  connection.onClose?.(new MobileConnectionError('电脑已断开'));
  expect(client.getSnapshot().devices[0]?.state).toBe('offline');
  expect(client.getSnapshot().thread?.turnState).toBeUndefined();
  client.setForeground(false);
});

test('a legacy desktop keeps receipts and readable history without reviving an active marker from disk', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue({ ...thread, phase: 'working', turnState: 'processing', queuedCount: 4 });
  const legacyPage: MobileThread = { ...thread, phase: 'working', messages: [
    { id: 'legacy-error', role: 'assistant', text: '', createdAt: 101,
      parts: [{ kind: 'notice', tone: 'error', text: '桌面请求失败。' }] },
    { id: 'legacy-stop', role: 'assistant', text: '已停止', createdAt: 102,
      parts: [{ kind: 'notice', tone: 'info', text: '已停止' }] },
  ] };
  let finishRead!: (value: MobileThread) => void;
  let head = new Promise<MobileThread>(resolve => { finishRead = resolve; });
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'thread') return head;
    if (action.type === 'send') return { type: 'receipt' };
    return snapshot();
  });
  const connection = { online: true, close: jest.fn(), request, supportsThreadRevisions: false };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);

  const cached = client.getSnapshot().thread;
  expect(cached?.data).toMatchObject({ phase: 'working', messages: thread.messages });
  expect(cached?.turnState).toBeUndefined();
  expect(cached?.queuedCount).toBeUndefined();
  expect(cached?.data).not.toHaveProperty('turnState');
  expect(cached?.data).not.toHaveProperty('queuedCount');

  finishRead(legacyPage);
  head = Promise.resolve(legacyPage);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data?.messages).toEqual(legacyPage.messages);
  expect(client.getSnapshot().thread?.turnState).toBeUndefined();
  await client.getSnapshot().send(ref, '请重试');
  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread).toMatchObject({ delivery: 'sent', turnState: undefined });
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target });
  client.setForeground(false);
});

test('scheduler queue receipts and counts are scoped to the foreground connection and clear after host cancellation', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue(undefined);
  const secondRef: MobileThreadRef = { hostId: host, ...empty.target };
  const activePage = { ...thread, revision: 'a'.repeat(64), turnState: 'processing', queuedCount: 0 } as const;
  const queuedPage = { ...activePage, revision: 'b'.repeat(64), queuedCount: 1 };
  let head: unknown = activePage;
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'send') return { type: 'receipt', queued: true };
    if (action.type === 'thread') return action.target.id === ref.id ? head
      : { ...empty, type: 'thread', canSend: true, revision: 'c'.repeat(64), messages: [], turnState: 'idle', queuedCount: 0 };
    return snapshot();
  });
  const connection = { online: true, close: jest.fn(), supportsThreadRevisions: true, request,
    onClose: undefined as ((error: Error) => void) | undefined };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  const state = () => client.getSnapshot().thread;
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  expect(state()).toMatchObject({ turnState: 'processing', queuedCount: 0 });

  let respond!: (page: unknown) => void;
  head = new Promise(resolve => { respond = resolve; });
  await client.getSnapshot().send(ref, '调度忙时仍发出');
  expect(state()).toMatchObject({ delivery: 'queued', turnState: 'processing', queuedCount: 0 });
  respond(queuedPage);
  await jest.advanceTimersByTimeAsync(0);
  expect(state()).toMatchObject({ delivery: undefined, queuedCount: 1 });
  expect(state()?.data).not.toHaveProperty('queuedCount');
  expect(mockWriteThread.mock.lastCall?.[1]).not.toHaveProperty('queuedCount');

  client.setForeground(false);
  head = new Promise(resolve => { respond = resolve; });
  client.setForeground(true);
  expect(state()?.queuedCount).toBeUndefined();
  await jest.advanceTimersByTimeAsync(0);
  respond({ type: 'threadUnchanged', revision: queuedPage.revision });
  await jest.advanceTimersByTimeAsync(0);
  expect(state()?.queuedCount).toBe(1);

  await client.getSnapshot().openThread(secondRef);
  expect(state()).toMatchObject({ ref: secondRef, queuedCount: 0 });
  head = { ...activePage, revision: 'd'.repeat(64) };
  await client.getSnapshot().openThread(ref);
  expect(state()).toMatchObject({ ref, queuedCount: 0, delivery: undefined });
  head = queuedPage;
  await jest.advanceTimersByTimeAsync(1300);
  expect(state()?.queuedCount).toBe(1);
  head = { ...activePage, revision: 'e'.repeat(64) };
  await jest.advanceTimersByTimeAsync(1300);
  expect(state()).toMatchObject({ queuedCount: 0, delivery: undefined, turnState: 'processing' });

  head = queuedPage;
  await jest.advanceTimersByTimeAsync(1300);
  expect(state()?.queuedCount).toBe(1);
  connection.online = false;
  connection.onClose?.(new MobileConnectionError('电脑已断开'));
  expect(state()).toMatchObject({ queuedCount: undefined, delivery: undefined, turnState: undefined });
  client.setForeground(false);
});

test('another conversation on the same connection waits for its own turn observation', async () => {
  jest.useFakeTimers();
  const history = fakeHistory({ ...thread, turnState: 'processing' }, new Map());
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.turnState).toBe('processing');

  const secondRef: MobileThreadRef = { hostId: host, ...empty.target };
  const secondPage: MobileThread = { ...empty, type: 'thread', canSend: true, messages: [] };
  mockThread.mockResolvedValue(secondPage);
  let finishHead!: (page: MobileThread) => void;
  const awaitingHead = new Promise<MobileThread>(resolve => { finishHead = resolve; });
  history.request.mockImplementation(async action => action.type === 'thread' ? awaitingHead : snapshot());
  await client.getSnapshot().openThread(secondRef);
  expect(client.getSnapshot().thread?.ref).toEqual(secondRef);
  expect(client.getSnapshot().thread?.data?.phase).toBe('working');
  expect(client.getSnapshot().thread?.turnState).toBeUndefined();
  finishHead(secondPage);
  await jest.advanceTimersByTimeAsync(0);
  client.setForeground(false);
});

test.each<MobileThread['messages'][number]>([
  { id: 'finished', role: 'assistant', text: '处理完成。', createdAt: 102 },
  { id: 'failed', role: 'assistant', text: '请求失败。', createdAt: 102,
    parts: [{ kind: 'notice', tone: 'error', text: '请求失败。' }] },
  { id: 'stopped', role: 'assistant', text: '已停止', createdAt: 102,
    parts: [{ kind: 'notice', tone: 'info', text: '已停止', outcome: 'stopped' }] },
])('a $id round ends processing even if the board phase is still working', async settled => {
  jest.useFakeTimers();
  const current: MobileThread = { ...thread, phase: 'working', turnState: 'processing' };
  const history = fakeHistory(current, new Map());
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.turnState).toBe('processing');
  history.setLatest({ ...current, turnState: 'idle', messages: [...current.messages, settled] });

  await jest.advanceTimersByTimeAsync(1300);
  expect(client.getSnapshot().thread?.data?.messages.at(-1)).toEqual(settled);
  expect(client.getSnapshot().thread?.turnState).toBe('idle');
  client.setForeground(false);
});

test('a rejected history backfill cannot advance the negotiated latest revision', async () => {
  jest.useFakeTimers();
  mockThread.mockResolvedValue(undefined);
  const firstRevision = 'a'.repeat(64);
  const nextRevision = 'b'.repeat(64);
  const old = message('old', 1);
  const anchor = message('anchor', 2);
  const latest = message('latest', 3);
  let head = { ...historyPage([anchor], 5), revision: firstRevision };
  let older: unknown = { type: 'threadUnchanged', revision: nextRevision };
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type !== 'thread') return snapshot();
    if (action.before === undefined) return head;
    return action.before === 5 ? historyPage([old], 3) : older;
  });
  const connection = { online: true, close: jest.fn(), supportsThreadRevisions: true, request };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().loadOlder(ref);
  const visible = client.getSnapshot().thread?.data;
  head = { ...historyPage([latest], 9), revision: nextRevision };
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.error).toBe('电脑返回了不支持的会话分页。');
  expect(client.getSnapshot().thread?.data).toBe(visible);

  request.mockClear();
  older = historyPage([anchor], 5);
  await jest.advanceTimersByTimeAsync(1300);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target, revision: firstRevision });
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 9 });
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [old, anchor, latest], olderThan: 3 });
  expect(client.getSnapshot().thread?.error).toBeUndefined();
  client.setForeground(false);
});

test('fills a burst between the loaded history and live messages before advancing past the old cursor', async () => {
  jest.useFakeTimers();
  const loaded = [message('old-a', 1), message('old-b', 2)];
  const anchor = message('anchor', 3);
  const middle = [message('middle-a', 4), message('middle-b', 5)];
  const latest = [message('new-a', 6), message('new-b', 7)];
  const history = fakeHistory(historyPage([anchor], 7), new Map([
    [7, historyPage(loaded, 5)],
    [10, historyPage([anchor, ...middle], 7)],
  ]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().loadOlder(ref);

  history.setLatest(historyPage(latest, 10));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 10 });
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [...loaded, anchor, ...middle, ...latest], olderThan: 5 });
  client.setForeground(false);
});

test('starts a fresh reachable history after the host replaces the old transcript', async () => {
  jest.useFakeTimers();
  const loaded = message('former-old', 1);
  const former = message('former-last', 2);
  const head = message('replacement-head', 3);
  const latest = message('replacement-tail', 4);
  const history = fakeHistory(historyPage([former], 7), new Map([
    [7, historyPage([loaded], 5)],
    [1, historyPage([head])],
  ]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await client.getSnapshot().loadOlder(ref);

  history.setLatest(historyPage([latest], 1));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [latest], olderThan: 1 });
  await client.getSnapshot().loadOlder(ref);
  expect(client.getSnapshot().thread?.data?.messages).toEqual([head, latest]);
  client.setForeground(false);
});

test('finds recent visible messages behind pages containing only desktop activity', async () => {
  const body = message('actual-answer', 3);
  const history = fakeHistory(historyPage([], 48), new Map([
    [48, historyPage([], 24)],
    [24, historyPage([body], 7)],
  ]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [body], olderThan: 7 });
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 48 });
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 24 });
});

test('only-hidden pages preserve the cached transcript and its cursor across an offline cold open', async () => {
  jest.useFakeTimers();
  const rows = Array.from({ length: 145 }, (_, index) => message(`turn-${index + 1}`, index + 1));
  const saved = historyPage(rows.slice(-120), 25);
  const history = fakeHistory(historyPage([], 217), new Map([
    [217, historyPage([], 193)], [193, historyPage([], 169)], [169, historyPage([], 145)],
  ]));
  let stored = saved;
  mockThread.mockImplementation(async () => stored);
  mockWriteThread.mockImplementation(async (_scope, data: MobileThread) => { stored = data; });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request.mock.calls.flatMap(([action]) => action.type === 'thread' ? [action.before] : []))
    .toEqual([undefined, 217, 193, 169]);
  expect(client.getSnapshot().thread?.data).toEqual(saved);
  expect(mockWriteThread).not.toHaveBeenCalled();

  const restarted = new MobileController();
  restarted.updateNetworkRoute(null);
  await restarted.start();
  await restarted.getSnapshot().openThread(ref);
  expect(restarted.getSnapshot().thread?.data).toEqual(saved);
});

test.each([false, true])('continues an empty bounded scan on later polls and reads only the discovered reply (revisions: %s)', async revisions => {
  jest.useFakeTimers();
  const preview = '隐藏活动之前的新回复';
  const updated = { ...active, updatedAt: 151, preview };
  const rows = Array.from({ length: 145 }, (_, index) => message(`turn-${index + 1}`, index + 1));
  const saved = historyPage(rows.slice(-120), 25);
  const reply = message('buried-reply', 151, preview);
  const revision = 'f'.repeat(64);
  const latest = { ...historyPage([], 242), ...updated, ...(revisions ? { revision } : {}) };
  const older = new Map([
    [242, historyPage([], 218)], [218, historyPage([], 194)], [194, historyPage([], 170)],
    [170, historyPage([], 146)], [146, historyPage([...rows.slice(-23), reply], 122)],
  ]);
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type !== 'thread') return snapshot(updated);
    if (action.before !== undefined) return older.get(action.before);
    if (action.revision === revision) return { type: 'threadUnchanged', revision };
    return latest;
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request, supportsThreadRevisions: revisions },
    host: invite(host).host, endpoint: invite(host).endpoints[0] });
  mockThread.mockResolvedValue(saved);
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  const beforeRequests = () => request.mock.calls.flatMap(([action]) => action.type === 'thread' ? [action.before] : []);
  expect(beforeRequests()).toEqual([undefined, 242, 218, 194]);
  expect(client.getSnapshot().unreadRecent).toEqual([ref]);
  expect(mockWriteThread).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(1_300);
  expect(beforeRequests()).toEqual([undefined, 242, 218, 194, undefined, 170, 146]);
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [...saved.messages, reply], olderThan: 25 });
  expect(client.getSnapshot().unreadRecent).toEqual([]);
  expect(mockWriteThread).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1_300);
  expect(beforeRequests()).toEqual([undefined, 242, 218, 194, undefined, 170, 146, undefined]);
  expect(mockWriteThread).toHaveBeenCalledTimes(1);
  client.setForeground(false);
});

test('a reset observed while the hidden-page scan is unfinished clears the cache without visiting the old cursor', async () => {
  jest.useFakeTimers();
  const saved = historyPage([message('old-reply', 1)], 12);
  const history = fakeHistory(historyPage([], 100), new Map([
    [100, historyPage([], 76)], [76, historyPage([], 52)], [52, historyPage([], 28)],
  ]));
  mockThread.mockResolvedValue(saved);
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);

  history.setLatest(historyPage([]));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request.mock.calls.flatMap(([action]) => action.type === 'thread' ? [action.before] : []))
    .toEqual([undefined, 100, 76, 52, undefined]);
  expect(client.getSnapshot().thread?.data).toEqual(historyPage([]));
  expect(mockWriteThread).toHaveBeenCalledTimes(1);
  expect(mockWriteThread).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ messages: [], olderThan: undefined }));
  client.setForeground(false);
});

test('does not insert an in-flight older page after a different active cursor arrives', async () => {
  jest.useFakeTimers();
  let finish!: (page: MobileThread) => void;
  const earlier = new Promise<MobileThread>(resolve => { finish = resolve; });
  const replacement = message('replacement', 3);
  const history = fakeHistory(historyPage([message('former', 1)], 7), new Map([[7, earlier]]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  const paging = client.getSnapshot().loadOlder(ref);

  history.setLatest(historyPage([replacement], 1));
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  finish(historyPage([message('former-old', 2)], 5));
  await paging;
  expect(client.getSnapshot().thread?.data).toMatchObject({ messages: [replacement], olderThan: 1 });
  client.setForeground(false);
});

test('returning from lock retries an offline device immediately instead of waiting for its previous backoff', async () => {
  jest.useFakeTimers();
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  client.setForeground(false);
  await jest.advanceTimersByTimeAsync(200);
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockConnect).toHaveBeenCalledTimes(2);
  client.setForeground(false);
});

test('many background reconnects reserve a lane for the open conversation, sending and a manual device retry', async () => {
  jest.useFakeTimers();
  const records = savedDevices(12);
  mockReadHosts.mockResolvedValue(records);
  const { attempts, peak } = holdHandshakes();
  const client = new MobileController();
  await client.start();
  client.updateNetworkRoute('wifi');
  client.setForeground(true);
  const ids = records.map(record => record.host.id);
  expect(attempts.map(item => item.hostId)).toEqual(ids.slice(0, 2));
  await jest.advanceTimersByTimeAsync(6000);
  expect(attempts).toHaveLength(2);

  const opening = client.getSnapshot().openThread({ ...ref, hostId: ids[11]! });
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts.map(item => item.hostId)).toEqual([ids[0], ids[1], ids[11]]);
  const sending = client.getSnapshot().send({ ...ref, hostId: ids[8]! }, '优先送达');
  const retrying = client.getSnapshot().retryHost(ids[9]!);
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts).toHaveLength(3);

  attempts[0]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts[3]?.hostId).toBe(ids[8]);
  attempts[1]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts[4]?.hostId).toBe(ids[9]);
  expect(peak()).toBe(3);

  client.setForeground(false);
  for (const attempt of attempts.slice(2)) attempt.finish();
  await Promise.all([opening, sending, retrying]);
  expect(attempts).toHaveLength(5);
});

test('a fresh pairing can authenticate while the saved-device handshake queue is full', async () => {
  jest.useFakeTimers();
  const records = savedDevices(4);
  const { attempts, peak } = holdHandshakes();
  const handshake = mockConnect.getMockImplementation()!;
  const freshInvite = invite(otherHost);
  const freshSecret = 'e'.repeat(64);
  mockReadHosts.mockResolvedValue(records);
  mockConnect.mockImplementation((record: MobileInvite, signal: AbortSignal) => {
    if (record.host.id !== freshInvite.host.id) return handshake(record, signal);
    return Promise.resolve({
      connection: { online: true, close: jest.fn(), request: jest.fn().mockResolvedValue(snapshot()) },
      host: freshInvite.host, endpoint: record.endpoints[0], pairedSecret: freshSecret,
    });
  });
  const client = new MobileController();
  await client.start();
  client.setForeground(true);
  const urgent = client.getSnapshot().retryHost(records[3]!.host.id);
  expect(attempts).toHaveLength(3);

  await client.getSnapshot().pair(shortCode(freshInvite));
  expect(mockSaveHost).toHaveBeenCalledWith(expect.objectContaining({ ...freshInvite, secret: freshSecret, stunUrls: [MOBILE_DEFAULT_PUBLIC_STUN] }));
  expect(client.getSnapshot().devices.find(device => device.id === freshInvite.host.id)?.state).toBe('online');
  expect(peak()).toBe(3);
  expect(attempts).toHaveLength(3);

  client.setForeground(false);
  for (const attempt of attempts) attempt.finish();
  await urgent;
});

test('a route change drops old queued reconnects, closes a late old peer and skips a removed queued desktop', async () => {
  jest.useFakeTimers();
  const records = savedDevices(5);
  mockReadHosts.mockResolvedValue(records);
  const { attempts, peak } = holdHandshakes();
  const client = new MobileController();
  await client.start();
  client.updateNetworkRoute('wifi');
  client.setForeground(true);
  const ids = records.map(record => record.host.id);
  expect(attempts.map(item => item.hostId)).toEqual(ids.slice(0, 2));

  client.updateNetworkRoute(null);
  expect(attempts.every(item => item.signal.aborted)).toBe(true);
  client.updateNetworkRoute('cellular');
  expect(attempts).toHaveLength(2);
  await client.getSnapshot().removeHost(ids[2]!);
  attempts[1]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts[1]!.close).toHaveBeenCalledTimes(1);
  expect(attempts[2]?.hostId).toBe(ids[0]);
  expect(attempts[2]?.signal.aborted).toBe(false);
  attempts[0]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts[0]!.close).toHaveBeenCalledTimes(1);
  expect(attempts[3]?.hostId).toBe(ids[1]);
  expect(attempts.slice(2).every(item => !item.signal.aborted)).toBe(true);

  attempts[2]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts[4]?.hostId).toBe(ids[3]);
  expect(peak()).toBe(2);
  client.setForeground(false);
  attempts[3]!.finish();
  attempts[4]!.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(attempts).toHaveLength(5);
  expect(client.getSnapshot().devices.find(device => device.id === ids[0])?.state).toBe('online');
});

test('draft edits are coalesced and a stopped foreground flushes the latest offline text', async () => {
  jest.useFakeTimers();
  let saved: string | undefined;
  mockReadDraft.mockImplementation(async () => saved);
  mockWriteDraft.mockImplementation(async (_scope: unknown, _ref: MobileThreadRef, text: string) => { saved = text; });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  client.setForeground(true);
  client.getSnapshot().rememberDraftText(ref, '存');
  client.getSnapshot().rememberDraftText(ref, '存一条');
  client.getSnapshot().rememberDraftText(ref, '存一条离线草稿');
  expect(mockWriteDraft).not.toHaveBeenCalled();
  client.setForeground(false);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockWriteDraft).toHaveBeenCalledTimes(1);
  expect(mockWriteDraft).toHaveBeenLastCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref, '存一条离线草稿');

  const restarted = new MobileController();
  await restarted.start();
  await restarted.getSnapshot().openThread(ref);
  expect(restarted.getSnapshot().draftText(ref)).toBe('存一条离线草稿');
});

test('a late storage load cannot replace newly typed text and a failed save remains editable', async () => {
  jest.useFakeTimers();
  let loaded!: (text: string) => void;
  mockReadDraft.mockImplementationOnce(() => new Promise(resolve => { loaded = resolve; }));
  mockWriteDraft.mockRejectedValueOnce(new Error('存储不可用'));
  const client = new MobileController();
  await client.start();
  const opening = client.getSnapshot().openThread(ref);
  client.getSnapshot().rememberDraftText(ref, '最新输入');
  loaded('旧草稿');
  await opening;
  await jest.advanceTimersByTimeAsync(220);
  expect(client.getSnapshot().draftText(ref)).toBe('最新输入');
  expect(client.getSnapshot().thread?.draftSaveError).toBe('草稿未能保存到手机。');
  client.getSnapshot().rememberDraftText(ref, '更新后重试');
  await jest.advanceTimersByTimeAsync(220);
  expect(client.getSnapshot().thread?.draftSaveError).toBeUndefined();
  expect(mockWriteDraft).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: host }), ref, '更新后重试');
});

test('an acknowledged send clears the matching draft even after closing its conversation', async () => {
  jest.useFakeTimers();
  let acknowledge!: (value: { type: 'receipt' }) => void;
  const connection = {
    online: true, close: jest.fn(),
    request: jest.fn(async (action: MobileAction) => {
      if (action.type === 'send') return new Promise<{ type: 'receipt' }>(resolve => { acknowledge = resolve; });
      return action.type === 'thread' ? thread : snapshot();
    }),
  };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  client.getSnapshot().rememberDraftText(ref, '发给这台电脑');
  const sending = client.getSnapshot().send(ref, '发给这台电脑');
  await jest.advanceTimersByTimeAsync(0);
  client.getSnapshot().closeThread();
  acknowledge({ type: 'receipt' });
  await sending;
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().draftText(ref)).toBe('');
  expect(mockWriteDraft).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: host }), ref, '');
});

test('a send pressed before the Android network event uses the new authenticated connection exactly once', async () => {
  jest.useFakeTimers();
  let route = 'wifi';
  const old = { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()) };
  const next = {
    online: true,
    close: jest.fn(),
    request: jest.fn(async (action: MobileAction) => action.type === 'send' ? { type: 'receipt' } : snapshot()),
  };
  const connected = (connection: typeof old | typeof next) => ({
    connection, host: invite(host).host, endpoint: invite(host).endpoints[0],
  });
  mockConnect.mockResolvedValueOnce(connected(old)).mockResolvedValueOnce(connected(next));
  const client = new MobileController(() => route);
  client.updateNetworkRoute(route);
  await client.start();
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices[0]?.state).toBe('online');

  route = 'cellular';
  await client.getSnapshot().send(ref, '网络切换时发送');
  expect(old.close).toHaveBeenCalledTimes(1);
  expect(old.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'send' }), expect.anything());
  expect(next.request.mock.calls.filter(([action]) => action.type === 'send')).toEqual([[{
    type: 'send', target: active.target, text: '网络切换时发送',
  }, 'a'.repeat(32)]]);
  expect(mockConnect).toHaveBeenNthCalledWith(2, invite(host), expect.anything());
  expect(mockForget).not.toHaveBeenCalled();
  client.updateNetworkRoute(route);
  expect(mockConnect).toHaveBeenCalledTimes(2);
  client.setForeground(false);
});

test('one admitted text send keeps waiting through no default route and a superseded Android handshake', async () => {
  jest.useFakeTimers();
  const initial = { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()) };
  const onCellular = jest.fn((_invite: MobileInvite, signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new MobileConnectionError('网络变更')), { once: true });
  }));
  const final = { online: true, close: jest.fn(), request: jest.fn(async (action: MobileAction) =>
    action.type === 'send' ? { type: 'receipt' } : snapshot()) };
  const result = (connection: typeof initial | typeof final) => ({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  mockConnect.mockResolvedValueOnce(result(initial)).mockImplementationOnce(onCellular).mockResolvedValueOnce(result(final));
  const client = new MobileController();
  client.updateNetworkRoute('old-wifi');
  await client.start();
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  client.updateNetworkRoute(null);
  const sending = client.getSnapshot().send(ref, '连续换网时仍是一次发送');
  const completed = expect(sending).resolves.toBeUndefined();
  client.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(0);
  expect(onCellular).toHaveBeenCalledTimes(1);
  client.updateNetworkRoute('new-wifi');
  await completed;
  expect(final.request.mock.calls.filter(([action]) => action.type === 'send')).toHaveLength(1);
  expect(mockConnect).toHaveBeenCalledTimes(3);
  client.setForeground(false);
});

test('an unconfirmed text send reuses its ID after a phone restart and a confirmed repeat gets a new ID', async () => {
  const firstId = '1'.repeat(32);
  const nextId = '2'.repeat(32);
  mockRandomId.mockReturnValueOnce(firstId).mockReturnValueOnce(nextId);
  let stored: readonly TextSendAttempt[] = [];
  mockReadTextSendAttempts.mockImplementation(async () => stored);
  mockWriteTextSendAttempts.mockImplementation(async (_scope, _target, attempts: readonly TextSendAttempt[]) => { stored = attempts; });
  const accepted = new Set<string>();
  const connection = { online: true, close: jest.fn(), request: jest.fn(async (action: MobileAction, id?: string) => {
    if (action.type !== 'send' || !id) return action.type === 'thread' ? thread : snapshot();
    expect(stored.some(attempt => attempt.id === id)).toBe(true);
    const receivedBefore = accepted.has(id);
    accepted.add(id);
    if (!receivedBefore && id === firstId) throw new MobileActionError('回执已丢失', 'failed');
    return { type: 'receipt' };
  }) };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const start = async () => {
    const client = new MobileController();
    await client.start();
    await client.getSnapshot().retryHost(host);
    return client;
  };
  const first = await start();
  await expect(first.getSnapshot().send(ref, '同一条正文')).rejects.toThrow('未收到电脑确认');
  const restarted = await start();
  await restarted.getSnapshot().send(ref, '同一条正文');
  expect(accepted).toEqual(new Set([firstId]));
  expect(stored).toEqual([]);
  await restarted.getSnapshot().send(ref, '同一条正文');
  expect(accepted).toEqual(new Set([firstId, nextId]));
  expect(connection.request.mock.calls.filter(([action]) => action.type === 'send').map(([, id]) => id)).toEqual([firstId, firstId, nextId]);
});

test('no Android default route pauses retries, preserves offline history, and restoring a route reconnects both hosts', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: async () => snapshot() },
    host: record.host, endpoint: record.endpoints[0],
  }));
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);

  client.updateNetworkRoute(null);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['offline', 'offline']);
  expect(client.getSnapshot().recent.map(item => item.hostId)).toEqual([host, otherHost]);
  await jest.advanceTimersByTimeAsync(30_000);
  await expect(client.getSnapshot().retryHost(host)).rejects.toThrow('手机当前未连接网络');
  expect(mockConnect).toHaveBeenCalledTimes(2);

  client.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);
  expect(mockConnect.mock.calls.map(([grant]) => grant.host.id)).toEqual([host, otherHost, host, otherHost]);
  expect(mockMarkRevoked).not.toHaveBeenCalled();
  expect(mockForget).not.toHaveBeenCalled();
  client.setForeground(false);
});

test('a network switch while saving a consumed invite reconnects with the new grant', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([]);
  let persist!: () => void;
  mockSaveHost.mockImplementationOnce(() => new Promise<void>(resolve => { persist = resolve; }));
  const initial = { online: true, signalRoutes: undefined as MobileSignalRoutes | undefined,
    close: jest.fn(), request: jest.fn(async () => snapshot()) };
  const updated = { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()) };
  const record = { ...invite(host), stunUrls: [] };
  const resolvedHost = { host: record.host, endpoint: record.endpoints[0] };
  const grant = 'e'.repeat(64);
  mockConnect.mockResolvedValueOnce({ ...resolvedHost, connection: initial, pairedSecret: grant })
    .mockResolvedValueOnce({ ...resolvedHost, connection: updated });
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  const pairing = client.getSnapshot().pair(shortCode(record));
  await jest.advanceTimersByTimeAsync(0);
  expect(mockSaveHost).toHaveBeenCalledWith({ ...record, secret: grant, stunUrls: [MOBILE_DEFAULT_PUBLIC_STUN] });
  const routes = { endpoints: ['https://new.example.test/mobile/v1/connect'], stunUrls: [] };
  initial.signalRoutes = routes;
  client.updateNetworkRoute('cellular');
  persist();
  await pairing;

  expect(initial.close).toHaveBeenCalledTimes(1);
  expect(initial.request).not.toHaveBeenCalled();
  expect(mockConnect).toHaveBeenNthCalledWith(2, { ...record, secret: grant, ...routes }, expect.anything());
  expect(updated.request).toHaveBeenCalledWith({ type: 'snapshot' });
  expect(client.getSnapshot().devices[0]?.state).toBe('online');
  client.setForeground(false);
});

test('rejects the old full invite before dialing', async () => {
  const client = new MobileController();
  await expect(client.getSnapshot().pair(formatMobileInvite(invite(host)))).rejects.toThrow('配对短码');
  expect(mockConnect).not.toHaveBeenCalled();
});

test('a fresh invite cannot attach a desktop without a new pairing credential', async () => {
  mockReadHosts.mockResolvedValueOnce([]);
  const record = invite(host);
  const connection = { online: true, close: jest.fn(), request: jest.fn() };
  mockConnect.mockResolvedValueOnce({
    connection, host: record.host, endpoint: record.endpoints[0], pairedSecret: record.secret,
  });
  const client = new MobileController();
  await expect(client.getSnapshot().pair(shortCode(record))).rejects.toThrow('电脑未提供新的授权凭据');
  expect(connection.close).toHaveBeenCalledTimes(1);
  expect(connection.request).not.toHaveBeenCalled();
  expect(mockSaveHost).not.toHaveBeenCalled();
  expect(client.getSnapshot().devices).toEqual([]);
});

test('a route update during the first paired snapshot is available before the network handoff starts', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([]);
  const record = invite(host);
  const grant = 'e'.repeat(64);
  const learned = { endpoints: ['https://new.example.test/mobile/v1/connect'], stunUrls: [] };
  let finishSnapshot!: (value: MobileSnapshot) => void;
  const reply = new Promise<MobileSnapshot>(resolve => { finishSnapshot = resolve; });
  const initial = { online: true, signalRoutes: undefined as MobileSignalRoutes | undefined,
    close: jest.fn(() => finishSnapshot(snapshot())), request: jest.fn(() => reply) };
  mockConnect.mockResolvedValueOnce({ connection: initial, host: record.host, endpoint: record.endpoints[0], pairedSecret: grant })
    .mockResolvedValueOnce({
      connection: { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()) },
      host: record.host, endpoint: learned.endpoints[0],
    });
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  const pairing = client.getSnapshot().pair(shortCode(record));
  await jest.advanceTimersByTimeAsync(0);
  expect(initial.request).toHaveBeenCalledWith({ type: 'snapshot' });
  initial.signalRoutes = learned;
  client.updateNetworkRoute('cellular');
  await pairing;
  expect(mockConnect).toHaveBeenNthCalledWith(2, { ...record, ...learned, secret: grant }, expect.anything());
  expect(mockUpdateHostSignalRoutes).toHaveBeenCalledWith({ ...record, ...learned, secret: grant });
  expect(client.getSnapshot().devices[0]?.state).toBe('online');
  client.setForeground(false);
});

test('only the explicit Android lease schedules background reconnect work', async () => {
  jest.useFakeTimers();
  const client = new MobileController();
  await client.start();
  await jest.advanceTimersByTimeAsync(35_000);
  expect(mockConnect).not.toHaveBeenCalled();
  client.setKeepConnected(true);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  client.setKeepConnected(false);
  await jest.advanceTimersByTimeAsync(35_000);
  expect(mockConnect).toHaveBeenCalledTimes(1);
});

test('an acknowledged cold Android lease reconnects restored hosts without a mounted surface', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const client = new MobileController();
  await client.start();
  expect(mockConnect).not.toHaveBeenCalled();

  client.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockConnect.mock.calls.map(([record]) => record.host.id)).toEqual([host, otherHost]);
  client.setKeepConnected(false);
});

test('locked cold recovery saves new text for previously cached same-ID threads on both hosts without marking them read', async () => {
  jest.useFakeTimers();
  const hosts = [host, otherHost];
  mockReadHosts.mockResolvedValue(hosts.map(invite));
  const older = message('saved-first', 80);
  const newest = message('saved-last', 100);
  const key = JSON.stringify([active.target.kind, active.target.id]);
  const neverOpened = { ...active, target: { ...active.target, id: 'never-opened' }, updatedAt: 300 };
  const cached = new Map<string, CachedMobileThread>();
  const snapshots = new Map<string, MobileSnapshot>();
  const recents = new Map<string, RecentConversationState>();
  const replies = new Map<string, MobileThread>();
  for (const id of hosts) {
    cached.set(id, { ...historyPage([older, newest], 12), historyCheckpoints: [[older.id, 12]] });
    snapshots.set(id, snapshot());
    const header = { ...active, updatedAt: 101, preview: `新正文 ${id[0]}` };
    replies.set(id, { ...historyPage([newest, message(`reply-${id[0]}`, 101, header.preview)], 14), ...header });
  }
  mockSnapshot.mockImplementation(async (scope: MobileCacheScope) => snapshots.get(scope.hostId));
  mockWriteSnapshot.mockImplementation(async (scope: MobileCacheScope, data: MobileSnapshot) => { snapshots.set(scope.hostId, data); });
  mockRecentState.mockImplementation(async (scope: MobileCacheScope) => recents.get(scope.hostId));
  mockSaveRecentState.mockImplementation(async (scope: MobileCacheScope, data: RecentConversationState) => { recents.set(scope.hostId, data); });
  mockHasThread.mockImplementation((scope: MobileCacheScope, target: MobileThreadRef) => target.id === ref.id && cached.has(scope.hostId));
  mockThread.mockImplementation(async (scope: MobileCacheScope, target: MobileThreadRef) => target.id === ref.id ? cached.get(scope.hostId) : undefined);
  mockWriteThread.mockImplementation(async (scope: MobileCacheScope, value: CachedMobileThread) => {
    cached.set(scope.hostId, value);
    return 'committed';
  });
  const requests = jest.fn(async (id: string, action: MobileAction) => {
    if (action.type === 'snapshot') return { ...snapshot(replies.get(id)!), agents: [replies.get(id)!, neverOpened] };
    if (action.type === 'thread' && action.target.id === ref.id && action.before === undefined) return replies.get(id)!;
    throw new Error('Unexpected request');
  });
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: (action: MobileAction) => requests(record.host.id, action) },
    host: record.host, endpoint: record.endpoints[0],
  }));
  const locked = new MobileController();
  locked.updateNetworkRoute('wifi');
  await locked.start();
  expect(locked.getSnapshot().unreadRecent).toEqual([]);
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  const threadFetches = requests.mock.calls.filter(([, action]) => action.type === 'thread');
  expect(threadFetches).toEqual(hosts.map(id => [id, { type: 'thread', target: active.target }]));
  expect(locked.getSnapshot().thread).toBeUndefined();
  expect(locked.getSnapshot().unreadRecent).toEqual(expect.arrayContaining(hosts.map(hostId => ({ hostId, ...active.target }))));
  expect(mockWriteThread).toHaveBeenCalledTimes(2);
  locked.setKeepConnected(false);

  const offline = new MobileController();
  offline.updateNetworkRoute(null);
  await offline.start();
  offline.setForeground(true);
  for (const hostId of hosts) {
    const opened = { hostId, ...active.target };
    expect(offline.getSnapshot().unreadRecent).toContainEqual(opened);
    await offline.getSnapshot().openThread(opened);
    await jest.advanceTimersByTimeAsync(0);
    expect(offline.getSnapshot().thread?.data).toMatchObject({ olderThan: 12,
      messages: [older, newest, replies.get(hostId)!.messages[1]] });
    expect(offline.getSnapshot().unreadRecent).not.toContainEqual(opened);
    offline.getSnapshot().closeThread();
  }
  expect(recents.get(host)?.activity).toContainEqual([key, 101, '新正文 a', false]);
  offline.setForeground(false);
});

test('a locked phone saves the first reply of a known empty contact once its unread observation commits', async () => {
  jest.useFakeTimers();
  const proof = { ...empty, hasMessages: true, updatedAt: active.updatedAt, preview: '首次回复' };
  const backfill = { ...proof, target: { kind: 'agent' as const, id: 'imported-backfill' }, updatedAt: 300 };
  const previousThread = { ...active, preview: '原有会话的新回复', updatedAt: 101 };
  const backfillRef = { hostId: host, ...backfill.target };
  const opened = { hostId: host, ...proof.target };
  const imageId = 'a'.repeat(32);
  const latest = { ...thread, ...proof, olderThan: 12,
    messages: [{ ...message('first-reply', proof.updatedAt, proof.preview), images: [{ id: imageId }] }] };
  let current = snapshot();
  let durableSnapshot: MobileSnapshot = current;
  let durableRecents: RecentConversationState | undefined;
  let durableThread: CachedMobileThread | undefined;
  let finishRecent!: () => void;
  mockSnapshot.mockImplementation(async () => durableSnapshot);
  mockWriteSnapshot.mockImplementation(async (_, next: MobileSnapshot) => { durableSnapshot = next; });
  mockRecentState.mockImplementation(async () => durableRecents);
  mockSaveRecentState.mockImplementation(async (_, next: RecentConversationState) => {
    if (next.activity?.some(row => row[0] === emptyKey && row[3])) {
      await new Promise<void>(resolve => { finishRecent = resolve; });
    }
    durableRecents = next;
  });
  mockHasThread.mockImplementation((_, target: MobileThreadRef) => target.id === ref.id || (target.id === opened.id && !!durableThread));
  mockThread.mockImplementation(async (_, target: MobileThreadRef) => target.id === opened.id ? durableThread : thread);
  mockWriteThread.mockResolvedValue('committed');
  mockCreateThread.mockImplementation(async (_, value: CachedMobileThread) => { durableThread = value; return 'committed'; });
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return current;
    if (action.type === 'thread' && action.target.id === ref.id) {
      return { ...thread, ...previousThread, messages: [...thread.messages, message('cached-new', 101, previousThread.preview)] };
    }
    return latest;
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request.mock.calls.map(([action]) => action.type)).toEqual(['snapshot']);

  current = { ...current, agents: [previousThread, proof, backfill] };
  await jest.advanceTimersByTimeAsync(30_000);
  expect(finishRecent).toEqual(expect.any(Function));
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    { type: 'snapshot' }, { type: 'snapshot' }, { type: 'thread', target: active.target },
  ]);
  expect(mockWriteThread).toHaveBeenCalledTimes(1);
  finishRecent();
  await jest.advanceTimersByTimeAsync(0);
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    { type: 'snapshot' }, { type: 'snapshot' }, { type: 'thread', target: active.target }, { type: 'thread', target: proof.target },
  ]);
  expect(mockCreateThread).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages.mock.calls[0]?.[1]).toEqual({ type: 'image', target: proof.target, messageId: 'first-reply', imageId });
  expect(locked.getSnapshot().unreadRecent).toEqual(expect.arrayContaining([backfillRef, ref, opened]));
  expect(locked.getSnapshot().thread).toBeUndefined();
  locked.setKeepConnected(false);

  const offline = new MobileController();
  offline.updateNetworkRoute(null);
  await offline.start();
  expect(offline.getSnapshot().unreadRecent).toContainEqual(opened);
  await offline.getSnapshot().openThread(opened);
  expect(offline.getSnapshot().thread?.data).toMatchObject({ olderThan: 12, messages: latest.messages });
});

test.each(['snapshot-ahead', 'activity-committed'])('cold headless recovery seeds only the known first unread (%s)', async ordering => {
  jest.useFakeTimers();
  const proof = { ...empty, hasMessages: true, updatedAt: 99, preview: '重启前收到的首条消息' };
  const current = { ...snapshot(), agents: [active, proof] };
  mockSnapshot.mockResolvedValue({ ...current, observation: 8 });
  const prior = [JSON.stringify([ref.kind, ref.id]), active.updatedAt, '', false] as const;
  mockRecentState.mockResolvedValue(ordering === 'snapshot-ahead'
    ? { entries: [], emptyTargets: [emptyKey], activity: [prior], observation: 7 }
    : { entries: [], activity: [prior, [emptyKey, proof.updatedAt, proof.preview, true, true]], observation: 8 });
  const latest = { ...thread, ...proof, messages: [message('first-before-restart', proof.updatedAt, proof.preview)] };
  const request = jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? current : latest);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  expect(locked.getSnapshot().unreadRecent).toEqual([{ hostId: host, ...proof.target }]);
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request.mock.calls.map(([action]) => action)).toEqual([{ type: 'snapshot' }, { type: 'thread', target: proof.target }]);
  expect(mockCreateThread).toHaveBeenCalledWith(expect.objectContaining({ hostId: host }),
    expect.objectContaining({ target: proof.target, messages: latest.messages }), expect.any(Function));
  expect(locked.getSnapshot().unreadRecent).toEqual([{ hostId: host, ...proof.target }]);
  locked.setKeepConnected(false);
});

test('first import never pulls historical transcripts and only a later observed change seeds a known active target', async () => {
  jest.useFakeTimers();
  const previous = { ...active, preview: '以前的正文' };
  const updated = { ...active, updatedAt: 101, preview: '新正文' };
  let current = previous;
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockSnapshot.mockResolvedValue(undefined);
  const request = jest.fn(async (id: string, action: MobileAction) => {
    if (action.type === 'snapshot') return snapshot(id === host ? current : previous);
    return { ...thread, ...updated, messages: [message('new-after-import', 101, updated.preview)] };
  });
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: (action: MobileAction) => request(record.host.id, action) },
    host: record.host,
  }));
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(locked.getSnapshot().unreadRecent).toEqual([]);
  expect(request.mock.calls.filter(([, action]) => action.type === 'thread')).toEqual([]);
  expect(mockCreateThread).not.toHaveBeenCalled();

  current = updated;
  await jest.advanceTimersByTimeAsync(30_000);
  expect(request.mock.calls.filter(([, action]) => action.type === 'thread')).toEqual([[host, { type: 'thread', target: active.target }]]);
  expect(mockCreateThread).toHaveBeenCalledTimes(1);
  expect(locked.getSnapshot().unreadRecent).toEqual([ref]);
  locked.setKeepConnected(false);
});

test('a locked open detail leaves the same round for the first unread body in a different conversation', async () => {
  jest.useFakeTimers();
  const proof = { ...empty, hasMessages: true, updatedAt: 101, preview: '另一段会话的首条消息' };
  const latest = { ...thread, ...proof, messages: [message('first-other', 101, proof.preview)] };
  const request = jest.fn(async (action: MobileAction, id?: string, options?: { passive?: boolean }) => {
    if (action.type === 'snapshot') return { ...snapshot(), agents: [active, proof] };
    if (action.type === 'thread' && action.target.id === ref.id) return thread;
    return latest;
  });
  mockHasThread.mockImplementation((_, target: MobileThreadRef) => target.id === ref.id);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  locked.updateNetworkRoute(null);
  await locked.start();
  await locked.getSnapshot().openThread(ref);
  locked.setKeepConnected(true);
  locked.updateNetworkRoute('wifi');
  await jest.advanceTimersByTimeAsync(0);
  expect(request.mock.calls.filter(([, , options]) => options?.passive).map(([action]) => action))
    .toEqual([{ type: 'thread', target: proof.target }]);
  expect(mockCreateThread).toHaveBeenCalledTimes(1);
  expect(locked.getSnapshot().thread?.ref).toEqual(ref);
  expect(locked.getSnapshot().unreadRecent).toEqual([{ hostId: host, ...proof.target }]);
  locked.setKeepConnected(false);
});

test.each(['stop', 'open-close', 'hidden', 'host-only', 'stale'] as const)('an unopened thread never seeds its cache from a %s result', async boundary => {
  jest.useFakeTimers();
  const header = { ...empty, hasMessages: true, updatedAt: 101, preview: '新消息' };
  const opened = { hostId: host, ...header.target };
  const snapshotWithUpdate = { ...snapshot(), agents: [active, header] };
  mockSnapshot.mockResolvedValue({ ...snapshotWithUpdate, observation: 8 });
  mockRecentState.mockResolvedValue({ entries: [], emptyTargets: [emptyKey], activity: [], observation: 7 });
  mockThread.mockResolvedValue(undefined);
  let finish!: (page: MobileThread) => void;
  const pending = new Promise<MobileThread>(resolve => { finish = resolve; });
  const request = jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? snapshotWithUpdate : pending);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: header.target }, undefined, expect.objectContaining({ passive: true }));
  if (boundary === 'stop') locked.setKeepConnected(false);
  if (boundary === 'open-close') {
    const opening = locked.getSnapshot().openThread(opened);
    locked.getSnapshot().closeThread();
    await opening;
  }
  const body = message('reply', 101, header.preview);
  if (boundary === 'host-only') body.role = 'system';
  finish({ ...thread, ...header, updatedAt: boundary === 'stale' ? 100 : 101,
    olderThan: boundary === 'hidden' ? 20 : undefined,
    messages: boundary === 'hidden' ? [] : [body] });
  await jest.advanceTimersByTimeAsync(0);
  expect(mockCreateThread).not.toHaveBeenCalled();
  expect(mockWriteThread).not.toHaveBeenCalled();
  expect(locked.getSnapshot().unreadRecent).toContainEqual(opened);
  locked.setKeepConnected(false);
});

test.each(['no cached body', 'current cached body', 'outdated cached body'] as const)('background prefetch skips a dispatched Worker with %s and still fetches an adopted manual conversation', async cacheState => {
  jest.useFakeTimers();
  // A scheduler-adopted manual session has no excludeFromRecents in the desktop projection.
  const adopted: MobileConversation = { ...active, target: { kind: 'worker', id: 'user-adopted' }, preview: '手工会话的回复' };
  const delegated: MobileConversation = { ...adopted, target: { kind: 'worker', id: 'delegated' }, phase: 'needs_you',
    updatedAt: 200, preview: '派活会话的回复', excludeFromRecents: true };
  const current: MobileSnapshot = { type: 'snapshot', agents: [], conversations: [adopted, delegated] };
  const adoptedKey = JSON.stringify([adopted.target.kind, adopted.target.id]);
  const delegatedKey = JSON.stringify([delegated.target.kind, delegated.target.id]);
  mockSnapshot.mockResolvedValue({ ...current, observation: 8 });
  mockRecentState.mockResolvedValue({ entries: [], pinned: [delegatedKey], observation: 8, activity: [
    [adoptedKey, adopted.updatedAt, adopted.preview, true, true],
    [delegatedKey, delegated.updatedAt, delegated.preview, true, true],
  ] });
  const imageId = 'a'.repeat(32);
  const bodyFor = ({ target, updatedAt, phase, preview }: MobileConversation): MobileThread => ({
    ...thread, target, updatedAt, phase, preview,
    messages: [{ ...message(`${target.id}-reply`, updatedAt, preview), images: [{ id: imageId }] }],
  });
  const cached = new Map<string, CachedMobileThread>();
  const older = message('delegated-earlier', 150);
  const delegatedBody = bodyFor(delegated);
  if (cacheState === 'current cached body') cached.set(delegated.target.id, delegatedBody);
  if (cacheState === 'outdated cached body') cached.set(delegated.target.id, {
    ...delegatedBody, updatedAt: older.createdAt, preview: older.text, messages: [older],
  });
  mockHasThread.mockImplementation((_scope, target: MobileConversation['target']) => cached.has(target.id));
  mockThread.mockImplementation(async (_scope, target: MobileConversation['target']) => cached.get(target.id));
  mockCreateThread.mockImplementation(async (_scope, value: CachedMobileThread) => {
    cached.set(value.target.id, value);
    return 'committed';
  });
  mockWriteThread.mockResolvedValue('committed');
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return current;
    if (action.type === 'thread') return action.target.id === delegated.target.id
      ? { ...delegatedBody, messages: [older, ...delegatedBody.messages] } : bodyFor(adopted);
    throw new Error('Unexpected action');
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  locked.setKeepConnected(false);

  expect(request.mock.calls.map(([action]) => action)).toEqual([{ type: 'snapshot' }, { type: 'thread', target: adopted.target }]);
  expect(mockThread).not.toHaveBeenCalled();
  expect(mockWriteThread).not.toHaveBeenCalled();
  expect(mockCreateThread).toHaveBeenCalledTimes(1);
  expect(mockCreateThread).toHaveBeenCalledWith(expect.objectContaining({ hostId: host }),
    expect.objectContaining({ target: adopted.target }), expect.any(Function));
  expect(mockPrefetchImages.mock.calls.map(([, action]) => action)).toEqual([
    { type: 'image', target: adopted.target, messageId: 'user-adopted-reply', imageId },
  ]);
});

test('background prefetch accepts an older desktop Worker and fences its image when the desktop marks it', async () => {
  jest.useFakeTimers();
  const legacy: MobileConversation = { ...active, target: { kind: 'worker', id: 'legacy-dispatched' }, phase: 'needs_you' };
  let current = legacy;
  const imageId = 'a'.repeat(32);
  const body = { ...thread, ...legacy, messages: [{ ...thread.messages[0]!, images: [{ id: imageId }] }] };
  mockHasThread.mockReturnValue(true);
  mockThread.mockResolvedValue(body);
  mockSnapshot.mockResolvedValue({ type: 'snapshot', agents: [], conversations: [legacy] });
  const request = jest.fn(async (action: MobileAction) =>
    action.type === 'snapshot' ? { type: 'snapshot', agents: [], conversations: [current] } : body);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  let finish!: (complete: boolean) => void;
  mockPrefetchImages.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  try {
    await jest.advanceTimersByTimeAsync(0);
    const [, action, readImage, , stillEligible] = mockPrefetchImages.mock.calls[0]!;
    expect(action).toEqual({ type: 'image', target: legacy.target, messageId: 'answer', imageId });
    expect(stillEligible()).toBe(true);

    current = { ...legacy, excludeFromRecents: true };
    await jest.advanceTimersByTimeAsync(30_000);
    expect(stillEligible()).toBe(false);
    await expect(readImage(action)).rejects.toThrow('图片同步已取消');
    expect(request.mock.calls.every(([requestAction]) => requestAction.type === 'snapshot')).toBe(true);
  } finally {
    locked.setKeepConnected(false);
    finish(false);
    await jest.advanceTimersByTimeAsync(0);
  }
});

test('a cold locked peer queues only an opaque image from a previously cached body', async () => {
  jest.useFakeTimers();
  const imageId = 'a'.repeat(32);
  const unseen = { ...active, target: { ...active.target, id: 'unseen-image' }, updatedAt: 121, preview: '未查看过' };
  const current = { ...active, updatedAt: 120, preview: '图片与说明' };
  const local = { id: imageId, source: `muster-mobile-image:${imageId}` };
  const external = { id: 'b'.repeat(32), source: 'https://images.invalid/unseen.png' };
  const cached = { ...thread, ...current, messages: [
    { ...message('image-in-reply', 120), images: [external, local] },
  ] };
  mockHasThread.mockImplementation((_scope, target: MobileThreadRef) => target.id === ref.id);
  mockThread.mockResolvedValue(cached);
  mockPrefetchImages.mockResolvedValueOnce(false);
  mockSnapshot.mockResolvedValue({ ...snapshot(current), agents: [current, unseen] });
  const request = jest.fn(async () => ({ ...snapshot(current), agents: [current, unseen] }));
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId },
    { type: 'image', target: active.target, messageId: 'image-in-reply', imageId }, expect.any(Function),
    expect.objectContaining({ aborted: false }), expect.any(Function), { remainingBytes: 1024 * 1024 });
  expect(request).toHaveBeenCalledTimes(1);
  expect(mockLoadImages).not.toHaveBeenCalled();
  expect(locked.getSnapshot().thread).toBeUndefined();
  await jest.advanceTimersByTimeAsync(90_000);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(2);
  locked.setKeepConnected(false);
});

test.each(['before offer', 'after offer'])('a durable image on one desktop %s leaves the same round for a missing image on another', async timing => {
  jest.useFakeTimers();
  const imageId = 'a'.repeat(32);
  const body = { ...thread, messages: [{ ...thread.messages[0]!, images: [{ id: imageId }] }] };
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockHasThread.mockReturnValue(true);
  mockThread.mockResolvedValue(body);
  let firstHostChecks = 0;
  mockHasMedia.mockImplementation((scope: MobileCacheScope) => scope.hostId === host &&
    (timing === 'before offer' || ++firstHostChecks > 1));
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: async () => snapshot() }, host: record.host,
  }));
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages.mock.calls[0]?.[0]).toEqual({ hostId: otherHost, credentialId: invite(otherHost).credentialId });
  expect(mockPrefetchImages.mock.calls[0]?.[1]).toEqual({ type: 'image', target: active.target, messageId: 'answer', imageId });
  locked.setKeepConnected(false);
});

test('a held image never blocks either desktop’s text writes and a later round chooses the other desktop', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockHasThread.mockReturnValue(true);
  mockWriteThread.mockResolvedValue('committed');
  const initialImage = { id: 'a'.repeat(32) };
  const replyFor = (id: string, stamp: number) => {
    const header = { ...active, updatedAt: stamp, preview: `回复 ${id[0]} ${stamp}` };
    return { ...thread, ...header, messages: [...thread.messages, { ...message(`reply-${stamp}`, stamp), images: [initialImage] }] };
  };
  let stamp = 101;
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: async (action: MobileAction) => {
      const body = replyFor(record.host.id, record.host.id === host ? 101 : stamp);
      return action.type === 'snapshot' ? snapshot(body) : body;
    } }, host: record.host,
  }));
  let finish!: () => void;
  mockPrefetchImages.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = () => resolve(true); }));
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages.mock.calls[0]![0]).toMatchObject({ hostId: host });
  expect(mockWriteThread).toHaveBeenCalledTimes(2);

  stamp++;
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockWriteThread).toHaveBeenCalledTimes(3);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(1);
  expect(mockPrefetchImages.mock.calls[0]![3].aborted).toBe(false);
  finish();
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(2);
  expect(mockPrefetchImages.mock.calls[1]![0]).toMatchObject({ hostId: otherHost });
  expect(locked.getSnapshot().unreadRecent).toEqual(expect.arrayContaining([ref, { ...ref, hostId: otherHost }]));
  locked.setKeepConnected(false);
});

test.each(['stop', 'route', 'open', 'revoked'] as const)('passive image chunks are fenced by %s and interrupted work can be retried', async boundary => {
  jest.useFakeTimers();
  const data = { ...thread, messages: [{ ...thread.messages[0]!, images: [{ id: 'a'.repeat(32) }] }] };
  mockHasThread.mockReturnValue(true);
  mockThread.mockResolvedValue(data);
  const connection = { online: true, close: jest.fn(), onClose: undefined as ((error: Error) => void) | undefined,
    request: jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? snapshot() : data) };
  mockConnect.mockResolvedValue({ connection, host: invite(host).host });
  let finish!: (value: boolean) => void;
  mockPrefetchImages.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  const locked = new MobileController();
  locked.updateNetworkRoute('wifi');
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  const [, action, request, signal, current] = mockPrefetchImages.mock.calls[0]!;
  expect(current()).toBe(true);
  if (boundary === 'stop') locked.setKeepConnected(false);
  if (boundary === 'route') locked.updateNetworkRoute(null);
  if (boundary === 'open') {
    const opened = locked.getSnapshot().openThread(ref);
    locked.getSnapshot().closeThread();
    await opened;
  }
  if (boundary === 'revoked') connection.onClose?.(new MobileConnectionError('授权已撤销', 'pairing'));
  expect(signal.aborted).toBe(true);
  expect(current()).toBe(false);
  await expect(request(action)).rejects.toThrow('图片同步已取消');
  expect(connection.request).not.toHaveBeenCalledWith(action, undefined, expect.anything());
  finish(true);
  await jest.advanceTimersByTimeAsync(0);
  if (boundary === 'stop') locked.setKeepConnected(true, true);
  if (boundary === 'route') locked.updateNetworkRoute('cellular');
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockPrefetchImages).toHaveBeenCalledTimes(boundary === 'revoked' ? 1 : 2);
  locked.setKeepConnected(false);
});

test('open cached detail offers its newest exact local image without consuming an inactive text slot', async () => {
  jest.useFakeTimers();
  const otherRef = { ...ref, hostId: otherHost };
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockHasThread.mockReturnValue(true);
  mockWriteThread.mockResolvedValue('committed');
  const ready = { ...active, updatedAt: 101, preview: '新图片回复' };
  const imageId = 'd'.repeat(32);
  let reply = { ...thread, ...ready, messages: [...thread.messages, { ...message('image-reply', 101), images: [{ id: imageId }] }] };
  const requests = jest.fn(async (id: string, action: MobileAction) => {
    if (action.type === 'snapshot') return snapshot(id === host ? ready : { ...ready, preview: '别台正文' });
    if (id === host) return reply;
    return { ...thread, ...ready, preview: '别台正文', messages: [...thread.messages, message('other-reply', 101)] };
  });
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: (action: MobileAction) => requests(record.host.id, action) }, host: record.host,
  }));
  let finish!: () => void;
  mockPrefetchImages.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = () => resolve(true); }));
  const locked = new MobileController();
  locked.updateNetworkRoute(null);
  await locked.start();
  await locked.getSnapshot().openThread(ref);
  locked.setKeepConnected(true);
  locked.updateNetworkRoute('wifi');
  await jest.advanceTimersByTimeAsync(0);
  const [, action, , , current] = mockPrefetchImages.mock.calls[0]!;
  expect(action).toEqual({ type: 'image', target: active.target, messageId: 'image-reply', imageId });
  expect(current()).toBe(true);
  expect(mockWriteThread).toHaveBeenCalledWith(expect.objectContaining({ hostId: otherRef.hostId }),
    expect.objectContaining({ messages: [...thread.messages, message('other-reply', 101)] }), expect.any(Function));
  expect(locked.getSnapshot().unreadRecent).toContainEqual(ref);

  reply = { ...reply, messages: [...thread.messages, { ...message('image-reply', 101), images: [{ id: 'f'.repeat(32) }] }] };
  await jest.advanceTimersByTimeAsync(30_000);
  expect(current()).toBe(false);
  expect(locked.getSnapshot().unreadRecent).toContainEqual(ref);
  finish();
  await jest.advanceTimersByTimeAsync(0);
  locked.setKeepConnected(false);
});

test('a ready desktop saves its inactive body while a different cold reconnect is still pending', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  mockHasThread.mockReturnValue(true);
  const updated = { ...active, updatedAt: 101, preview: '已就绪的新正文' };
  let offlinePending = false;
  let failOffline!: (error: Error) => void;
  const request = jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? snapshot(updated)
    : { ...thread, ...updated, messages: [...thread.messages, message('new', 101)] });
  mockConnect.mockImplementation((record: MobileInvite) => {
    if (record.host.id === host) return Promise.resolve({ connection: { online: true, close: jest.fn(), request }, host: record.host });
    offlinePending = true;
    return new Promise((_, reject) => { failOffline = reject; });
  });
  const locked = new MobileController();
  await locked.start();
  await locked.getSnapshot().retryHost(host);
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(offlinePending).toBe(true);
  expect(mockWriteThread).toHaveBeenCalledWith(expect.objectContaining({ hostId: host }),
    expect.objectContaining({ messages: [...thread.messages, message('new', 101)] }), expect.any(Function));
  locked.setKeepConnected(false);
  failOffline(new MobileConnectionError('无可用路由'));
  await jest.advanceTimersByTimeAsync(0);
});

test('locked passive rounds reserve a bounded rotating share for multiple changing desktops', async () => {
  jest.useFakeTimers();
  const records = savedDevices(5);
  mockReadHosts.mockResolvedValue(records);
  mockHasThread.mockReturnValue(true);
  const bodyHosts = jest.fn();
  let stamp = 101;
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: async (action: MobileAction) => {
      const updated = { ...active, updatedAt: stamp, preview: `新正文 ${stamp}` };
      if (action.type === 'snapshot') return snapshot(updated);
      bodyHosts(record.host.id);
      return { ...thread, ...updated, messages: [...thread.messages, message(`new-${stamp}`, stamp)] };
    } }, host: record.host,
  }));
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(bodyHosts).toHaveBeenCalledTimes(2);
  for (let turn = 1; turn <= 2; turn++) {
    stamp++;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(bodyHosts).toHaveBeenCalledTimes((turn + 1) * 2);
  }
  expect(new Set(bodyHosts.mock.calls.flat())).toEqual(new Set(records.map(record => record.host.id)));
  locked.setKeepConnected(false);
});

test.each(['hidden', 'disjoint'])('passive %s history stops at two earlier pages and preserves the saved prefix', async shape => {
  jest.useFakeTimers();
  const header = { ...active, updatedAt: 101, preview: '新回复' };
  mockHasThread.mockReturnValue(true);
  mockThread.mockResolvedValue(historyPage([message('known', 100)], 12));
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return snapshot(header);
    if (action.type !== 'thread') throw new Error('Unexpected request');
    const before = action.before ?? 124;
    return { ...historyPage(shape === 'hidden' ? [] : [message(`unlinked-${before}`, 101)], before - 24), ...header };
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(request.mock.calls.map(([action]) => action).filter(action => action.type === 'thread')).toEqual([
    { type: 'thread', target: active.target }, { type: 'thread', target: active.target, before: 100 },
    { type: 'thread', target: active.target, before: 76 },
  ]);
  expect(mockWriteThread).not.toHaveBeenCalled();
  expect(mockForgetThread).not.toHaveBeenCalled();
  locked.setKeepConnected(false);
});

test.each(['newer-head', 'disk-retry'])('passive paging retries safely after %s with an unchanged negotiated snapshot', async interruption => {
  jest.useFakeTimers();
  const header = { ...active, updatedAt: 101, preview: '新回复' };
  const prior = message('old', 80);
  const tail = message('prior-tail', 100);
  const reply = message('new', 101, header.preview);
  const revision = 'e'.repeat(64);
  mockHasThread.mockReturnValue(true);
  mockThread.mockResolvedValue({ ...historyPage([prior, tail], 12), historyCheckpoints: [[prior.id, 12]] });
  mockWriteThread.mockResolvedValue(interruption === 'disk-retry' ? 'retry' : 'committed');
  let firstCheck = true;
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshotPage') return action.revision
      ? { type: 'snapshotPage', revision, unchanged: true }
      : { type: 'snapshotPage', revision, agents: [header], conversations: [] };
    if (action.type !== 'thread') throw new Error('Unexpected request');
    if (action.revision) {
      const changed = firstCheck && interruption === 'newer-head';
      firstCheck = false;
      return { type: 'threadUnchanged', revision: changed ? 'f'.repeat(64) : revision };
    }
    if (action.before === 36) return { ...historyPage([tail], 14), ...header };
    return { ...historyPage([reply], 36), ...header, revision };
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request,
    supportsSnapshotPages: true, supportsThreadRevisions: true }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target, revision }, undefined, expect.objectContaining({ passive: true }));
  expect(mockWriteThread).toHaveBeenCalledTimes(interruption === 'disk-retry' ? 1 : 0);
  expect(mockForgetThread).not.toHaveBeenCalled();
  mockWriteThread.mockResolvedValue('committed');
  await jest.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledWith({ type: 'snapshotPage', revision });
  expect(mockWriteThread).toHaveBeenCalledTimes(interruption === 'disk-retry' ? 2 : 1);
  expect(mockWriteThread).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: host }),
    expect.objectContaining({ olderThan: 12, messages: [prior, tail, reply] }), expect.any(Function));
  expect(locked.getSnapshot().unreadRecent).toContainEqual(ref);
  locked.setKeepConnected(false);
});

test.each(['stop', 'route', 'open-close'] as const)('passive reads discard any later thread denial after %s', async boundary => {
  jest.useFakeTimers();
  const header = { ...active, updatedAt: 101, preview: '新回复' };
  mockHasThread.mockReturnValue(true);
  let deny!: (error: Error) => void;
  const pending = new Promise<MobileThread>((_, reject) => { deny = reject; });
  const request = jest.fn(async (action: MobileAction, _id?: string, _options?: { signal?: AbortSignal }) =>
    action.type === 'snapshot' ? snapshot(header) : pending);
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  locked.updateNetworkRoute('wifi');
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: active.target }, undefined, expect.objectContaining({ passive: true }));
  const signal = request.mock.calls.find(([action]) => action.type === 'thread')?.[2]?.signal;
  expect(signal?.aborted).toBe(false);
  if (boundary === 'stop') locked.setKeepConnected(false);
  if (boundary === 'route') locked.updateNetworkRoute(null);
  if (boundary === 'open-close') {
    const opened = locked.getSnapshot().openThread(ref);
    locked.getSnapshot().closeThread();
    await opened;
  }
  expect(signal?.aborted).toBe(true);
  deny(new MobileActionError('会话不存在', 'not_found'));
  await jest.advanceTimersByTimeAsync(0);
  expect(mockForgetThread).not.toHaveBeenCalled();
  expect(mockWriteThread).not.toHaveBeenCalled();
  expect(locked.getSnapshot().recent).toContainEqual(ref);
  locked.setKeepConnected(false);
});

test('an explicit open then close invalidates a queued passive disk commit', async () => {
  jest.useFakeTimers();
  const header = { ...active, updatedAt: 101, preview: '新回复' };
  mockHasThread.mockReturnValue(true);
  let finish!: () => void;
  const admitted = jest.fn();
  mockWriteThread.mockImplementationOnce((_, _data, stillCurrent: () => boolean) => new Promise(resolve => {
    expect(stillCurrent()).toBe(true);
    finish = () => {
      if (stillCurrent()) admitted();
      resolve('retry');
    };
  }));
  const request = jest.fn(async (action: MobileAction) => action.type === 'snapshot' ? snapshot(header)
    : { ...thread, ...header, messages: [...thread.messages, message('new', 101)] });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(finish).toEqual(expect.any(Function));
  const opened = locked.getSnapshot().openThread(ref);
  locked.getSnapshot().closeThread();
  await opened;
  finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(admitted).not.toHaveBeenCalled();
  locked.setKeepConnected(false);
});

test('an authenticated passive denial durably erases its target and preserves a different open conversation', async () => {
  jest.useFakeTimers();
  const header = { ...active, updatedAt: 101, preview: '新回复' };
  const other = { ...active, target: { ...active.target, id: 'other-detail' } };
  const open = { hostId: host, ...other.target };
  const displayed = { ...thread, ...other };
  mockHasThread.mockReturnValue(true);
  mockThread.mockImplementation(async (_, target: MobileThreadRef) => target.id === ref.id ? thread : displayed);
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type === 'snapshot') return { ...snapshot(header), agents: [header, other] };
    if (action.type === 'thread' && action.target.id === other.target.id) return displayed;
    throw new MobileActionError('会话不存在', 'not_found');
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const locked = new MobileController();
  await locked.start();
  await locked.getSnapshot().openThread(open);
  await jest.advanceTimersByTimeAsync(0);
  expect(locked.getSnapshot().thread?.data?.target).toEqual(other.target);
  locked.setKeepConnected(true, true);
  await jest.advanceTimersByTimeAsync(0);
  expect(mockForgetThread).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref);
  expect(mockForgetThreadImages).toHaveBeenCalledWith({ hostId: host, credentialId: invite(host).credentialId }, ref);
  expect(locked.getSnapshot().recent).not.toContainEqual(ref);
  expect(locked.getSnapshot().thread?.data?.target).toEqual(other.target);
  locked.setKeepConnected(false);
});

test('stopping the Android lease aborts a passive handshake and rejects its late connection', async () => {
  jest.useFakeTimers();
  const { attempts } = holdHandshakes();
  const client = new MobileController();
  await client.start();
  client.setKeepConnected(true);
  await jest.advanceTimersByTimeAsync(30_000);
  const pending = attempts[0]!;
  expect(pending.signal.aborted).toBe(false);

  client.setKeepConnected(false);
  pending.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(pending.signal.aborted).toBe(true);
  expect(pending.close).toHaveBeenCalledTimes(1);
  expect(pending.request).not.toHaveBeenCalled();
  expect(client.getSnapshot().devices[0]?.state).toBe('offline');
});

test('explicit retry can adopt an active background handshake before stopping its lease', async () => {
  jest.useFakeTimers();
  const { attempts } = holdHandshakes();
  const client = new MobileController();
  await client.start();
  client.setKeepConnected(true);
  await jest.advanceTimersByTimeAsync(30_000);
  const pending = attempts[0]!;
  const retry = client.getSnapshot().retryHost(host);
  client.setKeepConnected(false);
  pending.finish();
  await retry;
  expect(attempts).toHaveLength(1);
  expect(pending.signal.aborted).toBe(false);
  expect(pending.close).not.toHaveBeenCalled();
  expect(pending.request).toHaveBeenCalledTimes(1);
  expect(client.getSnapshot().devices[0]?.state).toBe('online');
});

test.each([false, true])('stopping the Android lease drops a late snapshot page unless an explicit retry adopted it (%s)', async adopt => {
  jest.useFakeTimers();
  const cursor = '1'.repeat(32);
  const revision = '2'.repeat(64);
  const newer = { ...active, updatedAt: 101, preview: 'new list' };
  const page = { type: 'snapshotPage', revision, agents: [newer], conversations: [] } as const;
  let finish!: (result: typeof page & { cursor: string }) => void;
  const first = new Promise<typeof page & { cursor: string }>(resolve => { finish = resolve; });
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type !== 'snapshotPage') throw new Error(`Unexpected request ${action.type}`);
    return action.cursor ? { ...page, agents: [] } : first;
  });
  const close = jest.fn();
  mockConnect.mockResolvedValue({ connection: { online: true, request, supportsSnapshotPages: true, close },
    host: invite(host).host, endpoint: invite(host).endpoints[0] });
  const client = new MobileController();
  await client.start();
  client.setKeepConnected(true);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(request).toHaveBeenCalledTimes(1);
  const retry = adopt ? client.getSnapshot().retryHost(host) : undefined;
  client.setKeepConnected(false);
  finish({ ...page, cursor });
  await jest.advanceTimersByTimeAsync(0);
  await retry;
  expect(request).toHaveBeenCalledTimes(adopt ? 2 : 1);
  expect(mockWriteSnapshot).toHaveBeenCalledTimes(adopt ? 1 : 0);
  expect(client.getSnapshot().devices[0]?.agents[0]?.updatedAt).toBe(adopt ? 101 : 100);
  expect(close).not.toHaveBeenCalled();
});

test('stopping the Android lease stops thread catch-up and keeps the last readable cache', async () => {
  jest.useFakeTimers();
  const saved = historyPage([message('readable', 100)], 12);
  let finish!: (data: MobileThread) => void;
  const earlier = new Promise<MobileThread>(resolve => { finish = resolve; });
  const history = fakeHistory(saved, new Map<number, MobileThread | Promise<MobileThread>>([
    [100, earlier], [76, historyPage([message('behind-hidden-pages', 101)])],
  ]));
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  expect(client.getSnapshot().thread?.data).toEqual(saved);
  mockWriteThread.mockClear();
  history.setLatest(historyPage([], 100));
  client.setKeepConnected(true);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(history.request).toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 100 });

  client.setKeepConnected(false);
  finish(historyPage([], 76));
  await jest.advanceTimersByTimeAsync(0);
  expect(history.request).not.toHaveBeenCalledWith({ type: 'thread', target: active.target, before: 76 });
  expect(mockWriteThread).not.toHaveBeenCalled();
  expect(client.getSnapshot().thread?.data).toEqual(saved);
});

test('a locked Android client recovers both peers even if the restored route callback is missed', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  let route: string | null | undefined = 'wifi';
  const lists = jest.fn(async (_hostId: string) => snapshot());
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: { online: true, close: jest.fn(), request: () => lists(record.host.id) },
    host: record.host, endpoint: record.endpoints[0],
  }));
  const client = new MobileController(() => route);
  client.updateNetworkRoute(route);
  client.setForeground(true);
  await client.start();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);

  client.setKeepConnected(true);
  client.setForeground(false);
  route = null;
  client.updateNetworkRoute(null);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['offline', 'offline']);
  mockConnect.mockClear();
  lists.mockClear();

  route = 'cellular';
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockConnect.mock.calls.map(([record]) => record.host.id)).toEqual([host, otherHost]);
  expect(lists.mock.calls).toEqual([[host], [otherHost]]);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);

  await jest.advanceTimersByTimeAsync(30_000);
  route = undefined;
  await jest.advanceTimersByTimeAsync(30_000);
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(lists.mock.calls).toEqual([[host], [otherHost], [host], [otherHost], [host], [otherHost]]);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);
  client.setKeepConnected(false);
});

test('the first locked poll detects a silently lost route before using either old peer', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  let route: string | null = 'wifi';
  const peers = [host, otherHost].map(id => ({
    id, online: true, close: jest.fn(), request: jest.fn(async () => snapshot()),
  }));
  mockConnect.mockImplementation(async (record: MobileInvite) => ({
    connection: peers.find(peer => peer.id === record.host.id),
    host: record.host, endpoint: record.endpoints[0],
  }));
  const client = new MobileController(() => route);
  client.updateNetworkRoute(route);
  client.setForeground(true);
  await client.start();
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['online', 'online']);
  expect(peers.map(peer => peer.request.mock.calls.length)).toEqual([1, 1]);

  client.setKeepConnected(true);
  client.setForeground(false);
  route = null;
  await jest.advanceTimersByTimeAsync(30_000);
  expect(client.getSnapshot().devices.map(device => device.state)).toEqual(['offline', 'offline']);
  expect(peers.map(peer => peer.request.mock.calls.length)).toEqual([1, 1]);
  expect(peers.map(peer => peer.close.mock.calls.length)).toEqual([1, 1]);
  expect(client.getSnapshot().recent).toHaveLength(2);
  client.setKeepConnected(false);
});

test('first-use auto pairing supplies both regions and local route and returns to direct after a route switch', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValueOnce([]);
  const endpoints = [MOBILE_CN_ORIGIN + MOBILE_CONNECT_PATH, MOBILE_GLOBAL_ORIGIN + MOBILE_CONNECT_PATH,
    'http://192.168.1.2:7950/mobile/v1/connect'];
  const record = { ...invite(host), endpoints };
  const relay = { online: true, close: jest.fn(), request: jest.fn(async () => snapshot()), diagnostics: { path: '加密中继' } };
  const direct = { ...relay, diagnostics: { path: '直连' } };
  const info = { endpoint: endpoints[0], host: record.host };
  mockConnect.mockResolvedValueOnce({ ...info, connection: relay, pairedSecret: 'e'.repeat(64) })
    .mockResolvedValueOnce({ ...info, connection: direct });
  const client = new MobileController();
  client.updateNetworkRoute('cell');
  await client.start();
  client.setForeground(true);
  await client.getSnapshot().pair(shortCode(record, endpoints.slice(1)));
  expect(mockConnect.mock.calls[0]![0]).toMatchObject({ endpoints, stunUrls: [MOBILE_CN_STUN, MOBILE_DEFAULT_PUBLIC_STUN] });
  expect(client.getSnapshot().devices[0]!.diagnostics?.path).toBe('加密中继');
  client.updateNetworkRoute('wifi');
  await jest.advanceTimersByTimeAsync(0);
  expect(client.getSnapshot().devices[0]!.diagnostics?.path).toBe('直连');
  expect(mockSaveHost).toHaveBeenCalledTimes(1);
  expect(relay.close).toHaveBeenCalledTimes(1);
  client.setForeground(false);
});

test('foreground reconnect starts within a second and is cancelled while the phone has no route', async () => {
  jest.useFakeTimers();
  mockReadHosts.mockResolvedValueOnce([invite(host)]);
  mockConnect.mockRejectedValue(new MobileConnectionError('offline'));
  const client = new MobileController();
  client.updateNetworkRoute('wifi');
  await client.start();
  client.setForeground(true);
  await jest.advanceTimersByTimeAsync(0);
  const first = mockConnect.mock.calls.length;
  expect(first).toBeGreaterThan(0);
  await jest.advanceTimersByTimeAsync(1_001);
  expect(mockConnect.mock.calls.length).toBe(first + 1);
  client.updateNetworkRoute(null);
  await jest.advanceTimersByTimeAsync(16_000);
  expect(mockConnect.mock.calls.length).toBe(first + 1);
  client.setForeground(false);
});

test('uses the previous activity as a durable first-unread boundary, without treating manual reminders as new bodies', async () => {
  jest.useFakeTimers();
  let row = active;
  let state: RecentConversationState | undefined;
  mockSnapshot.mockImplementation(async () => snapshot(row));
  mockRecentState.mockImplementation(async () => state);
  mockSaveRecentState.mockImplementation(async (_scope, next) => { state = next; });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request: async (action: MobileAction) =>
    action.type === 'thread' ? { ...thread, updatedAt: row.updatedAt, messages: [message('new', row.updatedAt)] } : snapshot(row) }, host: invite(host).host });
  const client = new MobileController();
  await client.start();
  for (const updatedAt of [101, 103]) {
    row = { ...active, updatedAt };
    await client.getSnapshot().refresh();
    await jest.advanceTimersByTimeAsync(0);
  }
  const key = JSON.stringify([ref.kind, ref.id]);
  expect(state?.unreadAfter).toEqual([[key, 100]]);
  const restored = new MobileController();
  await restored.start();
  restored.setForeground(true);
  await restored.getSnapshot().openThread(ref);
  await jest.advanceTimersByTimeAsync(0);
  expect(restored.getSnapshot().thread?.unreadAfter).toBe(100);
  expect(restored.getSnapshot().thread?.unreadThrough).toBe(103);
  expect(restored.getSnapshot().unreadRecent).toEqual([]);
  restored.getSnapshot().closeThread();
  await restored.getSnapshot().setRecentUnread!(ref, true);
  expect(restored.getSnapshot().unreadRecent).toEqual([ref]);
  expect(state?.activity?.find(r => r[0] === key)?.[4]).toBeUndefined();
  expect(state?.unreadAfter).toBeUndefined();
  await restored.getSnapshot().setRecentUnread!(ref, false);
  expect(restored.getSnapshot().unreadRecent).toEqual([]);
  restored.setForeground(false);
});

test('incoming shares append to the restored draft and never dispatch a message', async () => {
  mockReadDraft.mockResolvedValue('已写好的内容');
  const { request } = fakeHistory(thread, new Map());
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  await client.getSnapshot().acceptShare!(ref, { id: 'local', text: 'https://example.test/a', files: [] });
  expect(client.getSnapshot().draftText(ref)).toBe('已写好的内容\n\nhttps://example.test/a');
  expect(client.getSnapshot().draftStatus!(ref)).toEqual({ text: true, attachments: false });
  expect(request.mock.calls.some(([action]) => action.type === 'send' || action.type === 'upload')).toBe(false);
  await expect(client.getSnapshot().acceptShare!({ ...ref, kind: 'worker' }, { id: 'bad', text: 'x', files: [] })).rejects.toThrow();
  expect(client.getSnapshot().draftText(ref)).toContain('已写好的内容');
});

test('a receipt check reads this transcript, never just the device list or a stale cached page', async () => {
  let fail = false;
  const request = jest.fn(async (action: MobileAction) => {
    if (action.type !== 'thread') return snapshot();
    if (fail) throw new Error('暂时无法核对');
    return { ...thread, messages: [message('live-reply', 250)] };
  });
  mockConnect.mockResolvedValue({ connection: { online: true, close: jest.fn(), request }, host: invite(host).host });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().openThread(ref);
  request.mockClear();
  fail = true;
  await expect(client.getSnapshot().refresh(ref)).rejects.toThrow();
  expect(request).toHaveBeenCalledWith({ type: 'thread', target: { kind: ref.kind, id: ref.id } });
  fail = false;
  await client.getSnapshot().refresh(ref);
  expect(client.getSnapshot().thread?.data?.messages[0].id).toBe('live-reply');
  expect(request.mock.calls.every(([action]) => action.type === 'thread')).toBe(true);
  client.getSnapshot().closeThread();
  await expect(client.getSnapshot().refresh(ref)).rejects.toThrow();
});

test('share attachment errors leave both drafts intact and retry appends each part once', async () => {
  const incoming = { ...localAttachment, name: '新稿.png', id: '2'.repeat(32), uri: 'file:///share/image' };
  const share = { id: 'local', text: '补充', files: [incoming] };
  mockReadDraft.mockResolvedValue('原稿');
  mockReadAttachmentDraft.mockResolvedValue([localAttachment]);
  mockWriteAttachmentDraft.mockRejectedValueOnce(new Error('空间不足'));
  const { request } = fakeHistory({ ...thread, composer: { models: [], attachments: {
    maxFiles: 2, maxFileBytes: 1024, maxTotalBytes: 2048,
  } } }, new Map());
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  await expect(client.getSnapshot().acceptShare!(ref, share)).rejects.toThrow('空间不足');
  expect(client.getSnapshot().draftText(ref)).toBe('原稿');
  expect(client.getSnapshot().draftAttachments!(ref)).toEqual([localAttachment]);
  await client.getSnapshot().acceptShare!(ref, share);
  expect(client.getSnapshot().draftText(ref)).toBe('原稿\n\n补充');
  expect(client.getSnapshot().draftAttachments!(ref)).toEqual([localAttachment, incoming]);
  await expect(client.getSnapshot().acceptShare!(ref, share)).rejects.toThrow('最多添加');
  expect(client.getSnapshot().draftText(ref)).toBe('原稿\n\n补充');
  expect(mockWriteAttachmentDraft).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.some(([action]) => action.type === 'send' || action.type === 'upload')).toBe(false);
});

test('a share cannot bypass text limits or read-only composer capabilities', async () => {
  mockReadDraft.mockResolvedValue('原稿');
  const { setLatest } = fakeHistory(thread, new Map());
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  const share = { id: 'local', text: '文'.repeat(12_000), files: [] };
  await expect(client.getSnapshot().acceptShare!(ref, share)).rejects.toThrow('合并后超过');
  setLatest({ ...thread, canSend: false });
  await expect(client.getSnapshot().acceptShare!(ref, { ...share, text: '补充' })).rejects.toThrow('无法加入草稿');
  setLatest({ ...thread, composer: { models: [{ id: 'default', label: '文字', acceptsImages: false }],
    attachments: { maxFiles: 2, maxFileBytes: 1024, maxTotalBytes: 2048 } } });
  await expect(client.getSnapshot().acceptShare!(ref, { ...share, text: '', files: [localAttachment] })).rejects.toThrow('不支持图片');
  expect(mockWriteAttachmentDraft).not.toHaveBeenCalled();
  expect(client.getSnapshot().draftText(ref)).toBe('原稿');
});
