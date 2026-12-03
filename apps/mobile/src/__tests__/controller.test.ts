import type { MobileConversation, MobileSnapshot, MobileThread } from '@muster/mobile-protocol';
import type { MobileInvite } from '@muster/mobile-protocol/wire';
import { MobileActionError, MobileConnectionError } from '../connection';
import { MobileController } from '../controller';
import type { MobileThreadRef } from '../model';

const mockConnect = jest.fn();
const mockReadHosts = jest.fn();
const mockInitialize = jest.fn();
const mockSnapshot = jest.fn();
const mockThread = jest.fn();
const mockDismissals = jest.fn();
const mockSaveDismissals = jest.fn();
const mockForget = jest.fn();
const mockForgetThread = jest.fn();
const mockMarkRevoked = jest.fn();
const mockForgetImages = jest.fn();
const mockForgetThreadImages = jest.fn();
const mockLoadImages = jest.fn();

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
}));
jest.mock('../credentials', () => ({ readHosts: () => mockReadHosts(), forgetHost: () => Promise.resolve(), markHostRevoked: (...args: unknown[]) => mockMarkRevoked(...args) }));
jest.mock('../attachments', () => ({}));
jest.mock('../receivedImages', () => ({ ReceivedImages: class {
  forgetScope = mockForgetImages;
  forgetThread = mockForgetThreadImages;
  load = mockLoadImages;
} }));
jest.mock('../conversationCache', () => ({
  ConversationCache: class {
    initialize = mockInitialize;
    readSnapshot = mockSnapshot;
    readThread = mockThread;
    readRecentDismissals = mockDismissals;
    writeRecentDismissals = mockSaveDismissals;
    forget = mockForget;
    forgetThread = mockForgetThread;
    writeSnapshot = jest.fn().mockResolvedValue(undefined);
    writeThread = jest.fn().mockResolvedValue(undefined);
  },
}));

const host = 'a'.repeat(32);
const otherHost = 'b'.repeat(32);
const invite = (id: string): MobileInvite => ({
  host: { id, name: '已配对电脑', platform: 'darwin' },
  credentialId: 'c'.repeat(32), secret: 'd'.repeat(64), endpoints: ['https://signals.example.test/mobile/v1/connect'],
});
const active: MobileConversation = {
  target: { kind: 'agent', id: 'work' }, workspaceId: 'work', workspaceName: '工作区', title: '工作区',
  phase: 'idle', updatedAt: 100, hasMessages: true,
};
const empty: MobileConversation = { ...active, target: { kind: 'agent', id: 'empty' }, updatedAt: 200, hasMessages: false, phase: 'working' };
const thread: MobileThread = { ...active, type: 'thread', canSend: true, messages: [{
  id: 'answer', role: 'assistant', text: '保存过的消息', createdAt: 100,
}] };
const snapshot = (conversation = active): MobileSnapshot => ({ type: 'snapshot', agents: [conversation, empty], conversations: [] });
const ref: MobileThreadRef = { hostId: host, ...active.target };

beforeEach(() => {
  jest.clearAllMocks();
  mockReadHosts.mockResolvedValue([invite(host)]);
  mockInitialize.mockResolvedValue(undefined);
  mockSnapshot.mockResolvedValue(snapshot());
  mockThread.mockResolvedValue(thread);
  mockDismissals.mockResolvedValue(undefined);
  mockSaveDismissals.mockResolvedValue(undefined);
  mockForget.mockResolvedValue(undefined);
  mockForgetThread.mockResolvedValue(undefined);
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

test('dismisses only the selected host, restores removal on restart, and restores a row after new activity', async () => {
  mockReadHosts.mockResolvedValue([invite(host), invite(otherHost)]);
  const first = new MobileController();
  await first.start();
  await first.getSnapshot().removeRecent(ref);
  const removed = mockSaveDismissals.mock.calls[0]?.[1];
  expect(removed).toEqual([[JSON.stringify(['agent', 'work']), 100]]);
  expect(first.getSnapshot().recent.map(item => item.hostId)).toEqual([otherHost]);
  expect(first.getSnapshot().devices[0]?.agents).toContainEqual(active);

  mockDismissals.mockImplementation(async (scope: { hostId: string }) => scope.hostId === host ? removed : undefined);
  const restarted = new MobileController();
  await restarted.start();
  expect(restarted.getSnapshot().recent.map(item => item.hostId)).toEqual([otherHost]);

  mockSnapshot.mockResolvedValue(snapshot({ ...active, updatedAt: 101 }));
  const afterMessage = new MobileController();
  await afterMessage.start();
  expect(afterMessage.getSnapshot().recent.map(item => item.hostId)).toEqual([host, otherHost]);
});

test('retains recent items when dismissal cannot be saved', async () => {
  mockSaveDismissals.mockRejectedValue(new Error('存储不足'));
  const client = new MobileController();
  await client.start();
  await expect(client.getSnapshot().removeRecent(ref)).rejects.toThrow('存储不足');
  expect(client.getSnapshot().recent).toEqual([ref]);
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

test('clears only the unavailable thread when the authenticated host returns not_found', async () => {
  const connection = {
    online: true, close: jest.fn(), request: jest.fn().mockResolvedValueOnce(snapshot())
      .mockRejectedValueOnce(new MobileActionError('会话不存在', 'not_found')),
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
