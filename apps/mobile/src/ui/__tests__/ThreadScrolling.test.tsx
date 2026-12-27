import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Animated, FlatList, Platform } from 'react-native';
import type { MobileMessage } from '@muster/mobile-protocol';
import type { MobileModel, MobileOpenThread } from '../../model';
import { ThreadScreen } from '../Thread';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);

const ref = { hostId: 'desk', kind: 'agent', id: 'team' } as const;
const messages: MobileMessage[] = Array.from({ length: 30 }, (_, index) => ({
  id: `message-${index}`, role: 'assistant', text: `消息 ${index}`, createdAt: index,
}));
const noop = async () => {};
const model = {
  ready: true, refreshing: false, devices: [], recent: [], refresh: noop, pair: noop, removeHost: noop,
  retryHost: noop, openThread: noop, removeRecent: noop, closeThread: jest.fn(), loadOlder: noop, send: noop,
  draftText: () => undefined, rememberDraftText: jest.fn(), approve: noop, answer: noop,
} satisfies MobileModel;

function Feed({ rows = messages, ready, loading = false, olderThan }: { rows?: MobileMessage[]; ready?: () => void; loading?: boolean; olderThan?: number }) {
  const { colors } = useMobileTheme();
  const thread: MobileOpenThread = { ref, hostName: '桌面', loading, data: loading ? undefined : {
    type: 'thread', target: ref, workspaceId: 'team', workspaceName: '工作区', title: '会话', phase: 'idle',
    updatedAt: 1, canSend: true, messages: rows, olderThan,
  } };
  return <ThreadScreen colors={colors} close={() => {}} model={model} thread={thread} initialDraft=""
    device={{ id: 'desk', name: '桌面', platform: 'darwin', state: 'online', agents: [], conversations: [] }}
    rememberDraft={() => {}} onInitialViewportReady={ready} />;
}

function layout(height = 300) {
  fireEvent(screen.getByTestId('thread-feed'), 'layout', { nativeEvent: { layout: { width: 380, height } } });
}
function size(height: number) { fireEvent(screen.getByTestId('thread-feed'), 'contentSizeChange', 380, height); }
function scroll(height: number, y: number) {
  fireEvent.scroll(screen.getByTestId('thread-feed'), { nativeEvent: {
    contentSize: { height }, contentOffset: { y }, layoutMeasurement: { height: 300 },
  } });
}
function drag(height: number, y: number) {
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'scrollBeginDrag');
  scroll(height, y);
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {} });
}

beforeEach(() => {
  // Keep VirtualizedList's delayed cell batches inside the simulated scroll sequence.
  jest.useFakeTimers();
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: complete => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
  jest.spyOn(FlatList.prototype, 'getNativeScrollRef').mockReturnValue(null);
  jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test.each(['android', 'ios'] as const)('%s opens a virtualized long conversation at its newest row', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  render(<Feed />);
  const feed = screen.getByTestId('thread-feed');
  // The default window starts at row 0 and its native content end can be only
  // the first ten measured rows, not the end of the conversation.
  expect(feed.props.initialScrollIndex).toBe(messages.length - 10);
  expect(feed.props.initialNumToRender).toBe(10);
  expect(screen.getByText('消息 29')).toBeOnTheScreen();
});

test.each(['android', 'ios'] as const)('%s keeps the newest live row mounted when it overtakes the cached opening window', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const ready = jest.fn();
  const view = render(<Feed rows={messages.slice(0, 15)} ready={ready} />);
  expect(screen.getByTestId('thread-feed').props.initialScrollIndex).toBe(5);
  view.rerender(<Feed ready={ready} />);
  const feed = screen.getByTestId('thread-feed');
  expect(feed.props.initialScrollIndex).toBe(20);
  expect(feed.props.scrollEventThrottle).toBeLessThanOrEqual(16);
  expect(screen.getByText('消息 29')).toBeOnTheScreen();
  layout(); size(1500);
  fireEvent(screen.getByTestId('thread-latest-row'), 'layout', { nativeEvent: { layout: { width: 380, height: 50 } } });
  scroll(1500, 1000);
  expect(ready).not.toHaveBeenCalled();
  scroll(1500, 1200);
  expect(ready).toHaveBeenCalledTimes(1);
  view.rerender(<Feed rows={[...messages, { ...messages[0], id: 'later', createdAt: 31 }]} ready={ready} />);
  expect(screen.getByTestId('thread-feed').props.initialScrollIndex).toBe(20);
  expect(screen.getByTestId('thread-feed').props.scrollEventThrottle).toBe(64);
});

test('does not reveal a partially laid out conversation after alignment retries', () => {
  const ready = jest.fn();
  render(<Feed rows={[messages[0]]} ready={ready} />);
  layout();
  size(1100);
  scroll(1100, 0);
  act(() => { jest.advanceTimersByTime(200); });
  expect(ready).not.toHaveBeenCalled();
  // Even reaching the end of an incomplete native range is insufficient.
  scroll(1100, 800);
  expect(ready).not.toHaveBeenCalled();
  fireEvent(screen.getByTestId('thread-latest-row'), 'layout', { nativeEvent: { layout: { width: 380, height: 50 } } });
  scroll(1100, 800);
  expect(ready).toHaveBeenCalledTimes(1);
});

test('a cold cached load starts at the newest window and does not change its initial index on later replies', () => {
  const view = render(<Feed loading />);
  expect(screen.queryByTestId('thread-feed')).toBeNull();
  view.rerender(<Feed />);
  expect(screen.getByTestId('thread-feed').props.initialScrollIndex).toBe(20);
  view.rerender(<Feed rows={[...messages, { id: 'new', role: 'assistant', text: '新回复', createdAt: 31 }]} />);
  expect(screen.getByTestId('thread-feed').props.initialScrollIndex).toBe(20);
});

test.each(['android', 'ios'] as const)('%s follows asynchronous growth after the user returns to the bottom', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const scrollToOffset = jest.mocked(FlatList.prototype.scrollToOffset);
  render(<Feed rows={[messages[0]]} />);
  layout(); size(1100); scroll(1100, 800);
  drag(1100, 100);
  drag(1100, 800);
  scrollToOffset.mockClear();
  // Native can report the increased content size before onContentSizeChange.
  scroll(1350, 800);
  size(1350);
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1050 });
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
});

test.each(['android', 'ios'] as const)('%s follows a new reply only while already at the bottom', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const scrollToOffset = jest.mocked(FlatList.prototype.scrollToOffset);
  const view = render(<Feed rows={[messages[0]]} />);
  layout(); size(1100); scroll(1100, 800);
  scrollToOffset.mockClear();
  view.rerender(<Feed rows={[messages[0], messages[1]]} />);
  size(1200);
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 900 });
  scroll(1200, 900);
  drag(1200, 100);
  scrollToOffset.mockClear();
  view.rerender(<Feed rows={[messages[0], messages[1], messages[2]]} />);
  size(1300);
  expect(scrollToOffset).not.toHaveBeenCalled();
});

test.each(['android', 'ios'] as const)('%s keeps the reader in history through layout changes and new messages', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const scrollToOffset = jest.mocked(FlatList.prototype.scrollToOffset);
  const view = render(<Feed rows={[messages[0]]} />);
  layout(); size(1100); scroll(1100, 800);
  drag(1100, 40);
  scrollToOffset.mockClear();
  // Native size corrections can transiently report an apparent bottom without
  // any user gesture. They must not re-enable following.
  scroll(320, 40);
  view.rerender(<Feed rows={[messages[0], messages[1]]} />);
  size(1400);
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
});

test.each(['android', 'ios'] as const)('%s loading older messages keeps later native layout events in reading mode', async platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const scrollToOffset = jest.mocked(FlatList.prototype.scrollToOffset);
  render(<Feed rows={[messages[0]]} olderThan={1} />);
  layout(); size(1100); scroll(1100, 800);
  drag(1100, 40);
  await act(async () => fireEvent.press(screen.getByTestId('load-older')));
  scrollToOffset.mockClear();
  scroll(320, 40);
  size(1400);
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
});

test.each(['android', 'ios'] as const)('%s tracks the final user fling and ignores later layout-only scroll events', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  const scrollToOffset = jest.mocked(FlatList.prototype.scrollToOffset);
  render(<Feed rows={[messages[0]]} />);
  layout(); size(1100); scroll(1100, 800);
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'scrollBeginDrag');
  scroll(1100, 650);
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {} });
  fireEvent(feed, 'momentumScrollBegin');
  scroll(1100, 100);
  fireEvent(feed, 'momentumScrollEnd', { nativeEvent: {
    contentSize: { height: 1100 }, contentOffset: { y: 100 }, layoutMeasurement: { height: 300 },
  } });
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
  scrollToOffset.mockClear();
  scroll(320, 100);
  size(1400);
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
});

test.each(['android', 'ios'] as const)('%s uses the final drag position even when scroll events are throttled', platformName => {
  jest.replaceProperty(Platform, 'OS', platformName);
  render(<Feed rows={[messages[0]]} />);
  layout(); size(1100); scroll(1100, 800);
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'scrollBeginDrag');
  scroll(1100, 100);
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {
    contentSize: { height: 1100 }, contentOffset: { y: 800 }, layoutMeasurement: { height: 300 },
  } });
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
});
