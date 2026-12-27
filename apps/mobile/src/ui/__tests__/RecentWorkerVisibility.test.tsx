import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { MobileConversation, MobilePhase, MobileSnapshot } from '@muster/mobile-protocol';
import type { MobileInvite } from '@muster/mobile-protocol/wire';
import { Animated, Platform } from 'react-native';
import { MobileController } from '../../controller';
import type { MobileModel } from '../../model';
import { Recent } from '../Home';
import { MobileRoot } from '../MobileRoot';
import { useMobileTheme } from '../theme';

const mockConnect = jest.fn();
const mockReadSnapshot = jest.fn();
const mockReadRecentState = jest.fn();
const mockReadHosts = jest.fn();

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../../connection', () => ({ connectMobileHost: () => mockConnect() }));
jest.mock('../../credentials', () => ({ readHosts: () => mockReadHosts() }));
jest.mock('../../attachments', () => ({}));
jest.mock('../../receivedImages', () => ({ ReceivedImages: class {} }));
jest.mock('../../conversationCache', () => ({ ConversationCache: class {
  initialize = jest.fn(async () => {});
  readSnapshot = mockReadSnapshot;
  readRecentState = mockReadRecentState;
  writeSnapshot = jest.fn(async () => {});
  writeRecentState = jest.fn(async () => {});
} }));

const desktop: MobileInvite = {
  host: { id: 'a'.repeat(32), name: '已配对电脑', platform: 'darwin' },
  credentialId: 'b'.repeat(32), secret: 'c'.repeat(64), endpoints: ['https://desktop.example.test/mobile/v1/connect'],
};
const manual: MobileConversation = {
  target: { kind: 'worker', id: 'manual' }, workspaceId: 'work', workspaceName: '产品', title: '手工工作会话',
  phase: 'idle', updatedAt: 100, hasMessages: true,
};
const scheduler: MobileConversation = { ...manual, target: { kind: 'agent', id: 'work' }, title: '调度对话', updatedAt: 200 };
const delegated = (phase: MobilePhase): MobileConversation => ({
  ...manual, target: { kind: 'worker', id: 'delegated' }, title: '派活会话',
  phase, updatedAt: 300, preview: '这一条活动来自派活会话', excludeFromRecents: true,
});
const targetKey = (item: MobileConversation) => JSON.stringify([item.target.kind, item.target.id]);
const owned = (item: MobileConversation) => ({ hostId: desktop.host.id, ...item.target });
const snapshot = (worker: MobileConversation): MobileSnapshot => ({
  type: 'snapshot', agents: [scheduler], conversations: [manual, worker],
});

function RecentScreen({ model }: { model: MobileModel }) {
  const { colors } = useMobileTheme();
  return <Recent model={model} colors={colors} open={model.openThread} pair={jest.fn()} contacts={jest.fn()} settings={jest.fn()} />;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockConnect.mockReset();
  mockReadHosts.mockResolvedValue([desktop]);
  mockReadSnapshot.mockResolvedValue(undefined);
  mockReadRecentState.mockResolvedValue(undefined);
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: complete => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});
afterEach(() => {
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test.each(['working', 'needs_you', 'done', 'error'] as const)('omits a cached and previously pinned delegated Worker in %s', async phase => {
  const worker = delegated(phase);
  mockReadSnapshot.mockResolvedValue({ ...snapshot(worker), observation: 1 });
  mockReadRecentState.mockResolvedValue({
    entries: [], pinned: [targetKey(worker), targetKey(manual)],
    activity: [[targetKey(worker), worker.updatedAt, worker.preview, true]], observation: 1,
  });
  const client = new MobileController();
  await client.start();
  const model = client.getSnapshot();
  render(<RecentScreen model={model} />);

  expect(screen.queryByTestId(`recent-${desktop.host.id}-delegated`)).not.toBeOnTheScreen();
  expect(screen.getByTestId(`recent-${desktop.host.id}-manual`)).toBeOnTheScreen();
  expect(screen.getByTestId(`recent-${desktop.host.id}-work`)).toBeOnTheScreen();
  expect(model.recent).toEqual([owned(manual), owned(scheduler)]);
  expect(model.pinnedRecent).toEqual([owned(manual)]);
  expect(model.unreadRecent).toEqual([]);
});

test.each(['android', 'ios'] as const)('keeps live delegated activity off Recents and surfaces needs-you on the %s board and tab', async platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  const worker = delegated('needs_you');
  let current = snapshot({ ...worker, phase: 'working', updatedAt: 10, hasMessages: false, preview: undefined });
  let revision = 'a'.repeat(64);
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), supportsSnapshotPages: true,
      request: jest.fn(async () => ({ ...current, type: 'snapshotPage', revision })) },
    host: desktop.host, endpoint: desktop.endpoints[0],
  });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().recent).toEqual([owned(scheduler), owned(manual)]);

  current = snapshot({ ...worker, phase: 'working' });
  revision = 'b'.repeat(64);
  await client.getSnapshot().refresh();
  const working = client.getSnapshot();

  current = snapshot(worker);
  revision = 'c'.repeat(64);
  await client.getSnapshot().refresh();
  const model = client.getSnapshot();
  const openThread = jest.fn(async () => {});
  render(<MobileRoot model={{ ...model, openThread }} />);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  const recentFeed = within(screen.getByTestId('recent-feed'));
  expect(recentFeed.getByText('调度对话')).toBeOnTheScreen();
  expect(recentFeed.getByText('手工工作会话')).toBeOnTheScreen();
  expect(recentFeed.queryByText('派活会话')).toBeNull();
  fireEvent.press(screen.getByTestId('open-search'));
  expect(screen.queryByText('派活会话')).toBeNull();
  fireEvent.changeText(screen.getByTestId('destination-search'), '派活');
  expect(screen.getByText('派活会话')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('detail-back'));
  const boardTab = screen.getByRole('tab', { name: '全局看板，1 项等你处理' });
  fireEvent.press(boardTab);
  fireEvent.press(screen.getByRole('button', { name: '等你处理，1 项' }));
  fireEvent.press(screen.getByRole('button', { name: '派活会话，等待处理，已配对电脑，这一条活动来自派活会话' }));
  expect(openThread).toHaveBeenCalledWith(owned(worker), { fromBoard: true });
  expect(working.recent).toEqual([owned(scheduler), owned(manual)]);
  expect(model.recent).toEqual([owned(scheduler), owned(manual)]);
  expect(model.unreadRecent).toEqual([]);
});

test('accepts an older desktop snapshot until it provides recents eligibility', async () => {
  const worker = delegated('needs_you');
  const { excludeFromRecents: _excludeFromRecents, ...legacyWorker } = worker;
  let current = snapshot(legacyWorker);
  mockReadSnapshot.mockResolvedValue({ ...current, observation: 1 });
  mockReadRecentState.mockResolvedValue({
    entries: [], pinned: [targetKey(worker)], observation: 1,
    activity: [
      [targetKey(worker), worker.updatedAt, worker.preview, true],
      [targetKey(scheduler), scheduler.updatedAt, '', false],
      [targetKey(manual), manual.updatedAt, '', false],
    ],
  });
  mockConnect.mockResolvedValue({
    connection: { online: true, close: jest.fn(), request: jest.fn(async () => current) },
    host: desktop.host, endpoint: desktop.endpoints[0],
  });
  const client = new MobileController();
  await client.start();
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().recent).toEqual([owned(worker), owned(scheduler), owned(manual)]);

  const newerManual: MobileConversation = { ...manual, target: { kind: 'worker', id: 'new-manual' }, updatedAt: 250 };
  current = { ...snapshot(worker), conversations: [manual, worker, newerManual] };
  await client.getSnapshot().refresh();
  expect(client.getSnapshot().recent).toEqual([owned(newerManual), owned(scheduler), owned(manual)]);
  expect(client.getSnapshot().pinnedRecent).toEqual([]);
  await waitFor(() => expect(client.getSnapshot().unreadRecent).toEqual([owned(newerManual)]));
});
