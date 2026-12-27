import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Animated, Clipboard, FlatList, Image, StyleSheet } from 'react-native';
import type { MobileConversation, MobileMessage } from '@muster/mobile-protocol';
import type { MobileModel, MobileOpenThread } from '../../model';
import { ThreadScreen } from '../Thread';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);

const reference = { hostId: 'desktop', kind: 'agent', id: 'team' } as const;
const uri = 'file:///cache/picture.png';

function Preview({ message, messages, board, unreadAfter, unreadThrough, olderThan, loadOlder, loadImage = async () => uri, onInitialViewportReady, loading = false }: {
  board?: MobileConversation['board']; unreadAfter?: number; unreadThrough?: number;
  message?: MobileMessage; messages?: MobileMessage[]; olderThan?: number; loadOlder?: MobileModel['loadOlder'];
  loadImage?: MobileModel['loadImage']; onInitialViewportReady?: () => void; loading?: boolean;
}) {
  const { colors } = useMobileTheme();
  const noop = async () => {};
  const model: MobileModel = {
    ready: true, refreshing: false, devices: [], recent: [], refresh: noop, pair: noop, removeHost: noop, retryHost: noop,
    openThread: noop, removeRecent: noop, closeThread: jest.fn(), loadOlder: loadOlder ?? noop, loadImage, send: noop,
    draftText: () => undefined, rememberDraftText: jest.fn(), approve: noop, answer: noop,
  };
  const thread: MobileOpenThread = {
    ref: reference, loading, unreadAfter, unreadThrough, hostName: '桌面', data: loading ? undefined : {
      type: 'thread', target: reference, workspaceId: 'team', workspaceName: '工作区', title: '消息',
      phase: 'idle', board, updatedAt: 1, canSend: true, messages: messages ?? (message ? [message] : []), olderThan,
    },
  };
  return <ThreadScreen colors={colors} model={model} thread={thread} initialDraft="" rememberDraft={jest.fn()} close={jest.fn()}
    device={loadOlder ? { id: reference.hostId, name: '桌面', platform: 'darwin', state: 'online', agents: [], conversations: [] } : undefined}
    onInitialViewportReady={onInitialViewportReady} />;
}

function reply(id: string): MobileMessage {
  return { id, role: 'assistant', text: id, createdAt: 1 };
}

function scrollFeed(height: number, y: number) {
  fireEvent.scroll(screen.getByTestId('thread-feed'), { nativeEvent: {
    contentSize: { height }, contentOffset: { y }, layoutMeasurement: { height: 300 },
  } });
}

function measureFeed(height: number) {
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 380, height: 300 } } });
  fireEvent(feed, 'contentSizeChange', 380, height);
}

function readEarlier(height: number) {
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'scrollBeginDrag');
  scrollFeed(height, 40);
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {} });
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: complete => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('the thread header follows the same board summary as the list even with a legacy idle phase', () => {
  const view = render(<Preview board={{ state: 'approval', group: 'needsYou', since: 1 }} />);
  expect(screen.getByText('待授权 · 桌面 · 工作区')).toBeOnTheScreen();
  view.rerender(<Preview board={{ state: 'reply', group: 'done', since: 2 }} />);
  expect(screen.queryByText(/待授权/)).toBeNull();
  expect(screen.getByText('已回复 · 桌面 · 工作区')).toBeOnTheScreen();
});

test('shows the full Chinese list item in a user bubble with a separate image attachment', async () => {
  const bodyText = '手机端打开会话后应显示这段完整说明，2.翻阅较早的消息时保留正在看的位置，3.长按正文可以复制，回到会话后仍能查看图片4.最后检查图片下方的中文长文本能在窄屏自然换行。';
  const text = `1. ${bodyText}`;
  render(<Preview message={{
    id: 'user-list', role: 'user', text, createdAt: 1,
    parts: [{ kind: 'text', text }],
    images: [{ id: 'attachment', name: '会话截图.jpg', mimeType: 'image/jpeg' }],
  }} />);

  const card = screen.getByTestId('message-image-attachment');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri }));
  expect(screen.getByText('1.')).toBeVisible();
  const body = screen.getByText(bodyText);
  expect(body).toBeVisible();
  // Jest can see the text node even when native Yoga measures its container at zero width.
  let container = body.parent;
  while (container && typeof container.type !== 'string') container = container.parent;
  expect(StyleSheet.flatten(container?.props.style)?.flex).toBeUndefined();
  expect(container).toHaveStyle({ flexGrow: 1, flexShrink: 1 });
});

test('tapping a downloaded message image opens an independent preview with zoom and close controls', async () => {
  render(<Preview message={{ id: 'photo', role: 'assistant', text: '', createdAt: 1, images: [{ id: 'one', name: '工作截图' }] }} />);
  const card = screen.getByTestId('message-image-one');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri }));
  fireEvent.press(card);
  const viewer = await screen.findByTestId('thread-image-preview');
  expect(within(viewer).UNSAFE_getByType(Image).props.source).toEqual({ uri });
  fireEvent.press(within(viewer).getByRole('button', { name: '放大' }));
  expect(within(viewer).getByText('200%')).toBeOnTheScreen();
  fireEvent.press(within(viewer).getByRole('button', { name: '关闭图片预览' }));
  expect(screen.queryByTestId('thread-image-preview')).toBeNull();
});

test('one tap opens a linked Markdown image without requesting it before the tap', async () => {
  const source = 'https://example.test/image.png';
  render(<Preview message={{ id: 'linked', role: 'assistant', text: `[![网络示意图](${source})](https://example.test/guide)`, createdAt: 1 }} />);
  const card = screen.getByTestId('linked-image');
  expect(within(card).UNSAFE_queryByType(Image)).toBeNull();
  fireEvent.press(card);
  const viewer = await screen.findByTestId('thread-image-preview');
  expect(within(viewer).UNSAFE_getByType(Image).props.source).toEqual({ uri: source });
});

test('a tap during an authenticated Markdown image load opens its preview after it resolves', async () => {
  let finish!: (uri: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  const request = jest.fn(() => pending);
  const source = 'muster-mobile-image:pending';
  render(<Preview loadImage={request} message={{ id: 'embedded', role: 'assistant', text: `![会话截图](${source})`, createdAt: 1,
    images: [{ id: 'pending', source }] }} />);
  fireEvent.press(screen.getByTestId('message-image-pending'));
  expect(screen.queryByTestId('thread-image-preview')).toBeNull();
  await waitFor(() => expect(request).toHaveBeenCalledWith(reference, 'embedded', 'pending'));
  await act(async () => finish(uri));
  const viewer = await screen.findByTestId('thread-image-preview');
  expect(within(viewer).UNSAFE_getByType(Image).props.source).toEqual({ uri });
  expect(request).toHaveBeenCalledTimes(1);
});

test('long-press offers copy and explicit native text selection while ordinary prose stays unselectable', () => {
  const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
  const text = '**可读文字**和下一句。';
  render(<Preview message={{ id: 'message', role: 'assistant', text, createdAt: 1 }} />);
  const prose = screen.getByText('可读文字');
  expect(prose).not.toHaveProp('selectable', true);
  fireEvent(prose, 'longPress');
  expect(copy).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('menuitem', { name: '复制' }));
  expect(copy).toHaveBeenCalledWith(text);
  expect(screen.getByText('已复制', { includeHiddenElements: true })).toBeOnTheScreen();
  act(() => jest.advanceTimersByTime(2000));
  expect(screen.queryByText('已复制', { includeHiddenElements: true })).toBeNull();

  fireEvent(prose, 'longPress');
  fireEvent.press(screen.getByRole('menuitem', { name: '选择文本' }));
  const selection = screen.getByTestId('thread-selectable-text');
  expect(selection).toHaveProp('selectable', true);
  expect(selection).toHaveTextContent('可读文字和下一句。');
  fireEvent.press(screen.getByRole('button', { name: '关闭文本选择' }));
  expect(screen.queryByTestId('thread-selectable-text')).toBeNull();
  expect(screen.getByText('可读文字')).not.toHaveProp('selectable', true);
});

test('reports initial viewport readiness once the measured long conversation reaches the end', () => {
  const ready = jest.fn();
  render(<Preview onInitialViewportReady={ready} message={{ id: 'message', role: 'assistant', text: '很长的会话', createdAt: 1 }} />);
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 380, height: 300 } } });
  fireEvent(feed, 'contentSizeChange', 380, 1100);
  fireEvent(screen.getByTestId('thread-latest-row'), 'layout', { nativeEvent: { layout: { width: 380, height: 500 } } });
  expect(ready).not.toHaveBeenCalled();
  const scroll = (y: number) => fireEvent.scroll(feed, { nativeEvent: {
    contentSize: { height: 1100 }, contentOffset: { y }, layoutMeasurement: { height: 300 },
  } });
  scroll(200);
  expect(ready).not.toHaveBeenCalled();
  scroll(800);
  expect(ready).toHaveBeenCalledTimes(1);
  scroll(0);
  scroll(800);
  expect(ready).toHaveBeenCalledTimes(1);
});

test('a growing floating composer leaves the latest message and jump control accessible', () => {
  render(<Preview message={reply('最后一条消息')} />);
  const feed = screen.getByTestId('thread-feed');
  const dock = screen.getByTestId('composer-dock');
  expect(dock).toHaveProp('pointerEvents', 'box-none');
  expect(dock).toHaveStyle({ position: 'absolute', bottom: 0 });

  measureFeed(1100);
  readEarlier(1100);
  fireEvent(dock, 'layout', { nativeEvent: { layout: { width: 380, height: 157.2 } } });
  expect(StyleSheet.flatten(feed.props.contentContainerStyle).paddingBottom).toBe(174);
  expect(feed).toHaveProp('scrollIndicatorInsets', { bottom: 158 });
  function jumpOffsets() {
    const offsets: unknown[] = [];
    for (let element = screen.getByTestId('thread-jump-latest').parent; element; element = element.parent) {
      offsets.push(StyleSheet.flatten(element.props.style)?.bottom);
    }
    return offsets;
  }
  expect(jumpOffsets()).toContain(166);

  fireEvent(dock, 'layout', { nativeEvent: { layout: { width: 380, height: 65 } } });
  expect(StyleSheet.flatten(feed.props.contentContainerStyle).paddingBottom).toBe(81);
  expect(jumpOffsets()).toContain(73);
});

test('waits through loading and exposes the empty conversation after a real viewport layout', () => {
  const ready = jest.fn();
  const view = render(<Preview loading onInitialViewportReady={ready} />);
  expect(screen.queryByTestId('thread-feed')).toBeNull();
  expect(ready).not.toHaveBeenCalled();
  view.rerender(<Preview onInitialViewportReady={ready} />);
  expect(ready).not.toHaveBeenCalled();
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 380, height: 0 } } });
  expect(ready).not.toHaveBeenCalled();
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 380, height: 300 } } });
  expect(ready).toHaveBeenCalledTimes(1);
});

test('clears the reading shortcut after an authoritative empty reset before a new short reply', () => {
  const view = render(<Preview messages={[reply('原来最早的回复'), reply('原来最新的回复')]} />);
  measureFeed(1100);
  readEarlier(1100);

  view.rerender(<Preview />);
  measureFeed(180);
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
  view.rerender(<Preview message={reply('重置后的新回复')} />);
  expect(screen.getByText('重置后的新回复')).toBeOnTheScreen();
  // A short transcript fits without emitting a native scroll event.
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
});

test('a measured replacement that fits the viewport clears the shortcut even without an empty frame', () => {
  const view = render(<Preview messages={[reply('很长的前文'), reply('很长的末尾')]} />);
  measureFeed(1100);
  readEarlier(1100);
  view.rerender(<Preview message={reply('新的短会话')} />);
  fireEvent(screen.getByTestId('thread-feed'), 'contentSizeChange', 380, 240);
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
});

test('the last offset in a batch of native scroll events controls the latest-message shortcut', () => {
  render(<Preview messages={[reply('较早的回复'), reply('最新回复')]} />);
  measureFeed(1100);
  readEarlier(1100);
  const feed = screen.getByTestId('thread-feed');
  fireEvent(feed, 'scrollBeginDrag');
  act(() => {
    scrollFeed(1100, 800);
    scrollFeed(1100, 40);
  });
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();

  act(() => {
    scrollFeed(1100, 800);
    scrollFeed(1100, 40);
    scrollFeed(1100, 800);
  });
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
});

test('prepending older history or receiving a reply while reading does not force an offset change', async () => {
  jest.spyOn(FlatList.prototype, 'getNativeScrollRef').mockReturnValue(null);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
  const loadOlder = jest.fn(async () => {});
  const current = reply('正在读的消息');
  const old = reply('更早的消息');
  const incoming = reply('收到的新消息');
  const view = render(<Preview messages={[current]} olderThan={4} loadOlder={loadOlder} />);
  measureFeed(1100);
  readEarlier(1100);
  scrollToOffset.mockClear();

  await act(async () => fireEvent.press(screen.getByTestId('load-older')));
  expect(loadOlder).toHaveBeenCalledWith(reference);
  view.rerender(<Preview messages={[old, current]} olderThan={1} loadOlder={loadOlder} />);
  fireEvent(screen.getByTestId('thread-feed'), 'contentSizeChange', 380, 1500);
  view.rerender(<Preview messages={[old, current, incoming]} olderThan={1} loadOlder={loadOlder} />);
  fireEvent(screen.getByTestId('thread-feed'), 'contentSizeChange', 380, 1550);
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(screen.getByTestId('thread-jump-latest')).toBeOnTheScreen();

  fireEvent.press(screen.getByTestId('thread-jump-latest'));
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: true, offset: 1250 });
  scrollFeed(1550, 1250);
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
  readEarlier(1550);
});

test('double tap, pinch and buttons preserve the inspected region and reset at fit', async () => {
  const transform = () => Object.assign({}, ...StyleSheet.flatten(screen.getByTestId('image-transform').props.style).transform);
  render(<Preview message={{ id: 'photo', role: 'assistant', text: '', createdAt: 1, images: [{ id: 'one' }] }} />);
  const card = screen.getByTestId('message-image-one');
  await waitFor(() => expect(within(card).UNSAFE_getByType(Image).props.source).toEqual({ uri }));
  fireEvent.press(card);
  const viewport = screen.getByTestId('image-viewport');
  fireEvent(viewport, 'layout', { nativeEvent: { layout: { width: 300, height: 400 } } });
  const touch = (event: string, timestamp: number, ...xs: number[]) => fireEvent(viewport, event, {
    nativeEvent: { timestamp, touches: xs.map(locationX => ({ locationX, locationY: 200 })) },
  });
  touch('responderStart', 10, 200);
  touch('responderRelease', 60);
  touch('responderStart', 200, 200);
  touch('responderRelease', 260);
  expect(screen.getByText('200%')).toBeOnTheScreen();
  expect(transform()).toEqual({ translateX: -50, translateY: 0, scale: 2 });
  fireEvent.press(screen.getByRole('button', { name: '放大' }));
  expect(transform()).toEqual({ translateX: -75, translateY: 0, scale: 3 });
  touch('responderStart', 500, 100, 200);
  touch('responderMove', 510, 50, 250);
  expect(screen.getByText('400%')).toBeOnTheScreen();
  expect(transform()).toEqual({ translateX: -100, translateY: 0, scale: 4 });
  touch('responderEnd', 520, 50);
  touch('responderMove', 530, 85);
  expect(transform()).toEqual({ translateX: -65, translateY: 0, scale: 4 });
  touch('responderRelease', 540);
  touch('responderStart', 800, 200);
  touch('responderRelease', 860);
  touch('responderStart', 970, 200);
  touch('responderRelease', 990);
  expect(screen.getByText('100%')).toBeOnTheScreen();
  expect(transform()).toEqual({ translateX: 0, translateY: 0, scale: 1 });
});

test('paragraph copy offers plain text once per line, preserving the native selection action', () => {
  const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
  render(<Preview message={{ id: 'message', role: 'assistant', text: '**第一段**\n\n第二段', createdAt: 1 }} />);
  fireEvent(screen.getByText('第一段'), 'longPress');
  expect(screen.getByRole('menuitem', { name: '选择文本' })).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('menuitem', { name: '按段复制' }));
  fireEvent.press(screen.getByRole('button', { name: '复制段落，第一段' }));
  expect(copy).toHaveBeenCalledWith('第一段');
  expect(screen.queryByRole('button', { name: '复制段落，第二段' })).toBeNull();
});

test('long messages can expand and open an independent reader, show the time, and add a removable quote without replacing a draft', () => {
  const text = ['执行日志', ...Array.from({ length: 19 }, (_, i) => '第' + i + '轮，任务重新执行。'), '最后一步已完成'].join('\n\n');
  render(<Preview messages={[reply('first'), { ...reply('long'), text }]} loadOlder={jest.fn()} />);
  const id = 'message-long-0';
  const input = screen.getByTestId('composer-input');
  fireEvent.changeText(input, '原有草稿');
  expect(screen.queryByTestId('message-time-long')).toBeNull();
  const expectedTime = new Date(1).toLocaleString('zh-CN');
  // Some Android runtimes ignore the locale argument on Date.toLocaleString.
  jest.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('1/1/1970, 8:00:00 AM');
  fireEvent.press(screen.getByTestId(id));
  expect(screen.getByTestId('message-time-long')).toHaveTextContent(expectedTime);
  expect(screen.getByTestId(id + '-expand')).toBeCollapsed();
  fireEvent.press(screen.getByTestId(id + '-expand'));
  expect(screen.getByTestId(id + '-expand')).toBeExpanded();
  fireEvent.press(screen.getByTestId(id + '-read'));
  expect(within(screen.getByTestId('message-reader')).getByText('最后一步已完成')).toBeOnTheScreen();
  fireEvent.press(screen.getByLabelText('关闭全屏阅读'));
  fireEvent.press(screen.getByTestId(id + '-expand'));
  fireEvent(screen.getByTestId(id), 'longPress');
  fireEvent.press(screen.getByTestId('message-quote'));
  expect(screen.getByTestId('composer-quote')).toBeOnTheScreen();
  expect(input).toHaveProp('value', '原有草稿');
  fireEvent.changeText(input, '保留后来修改');
  fireEvent.press(screen.getByTestId('remove-quote'));
  expect(screen.queryByTestId('composer-quote')).toBeNull();
  expect(input).toHaveProp('value', '保留后来修改');
});

test('only explicit unread navigation loads earlier history, skipping user messages when locating the boundary', async () => {
  let done!: () => void;
  const earlier = jest.fn(() => new Promise<void>(resolve => { done = resolve; }));
  const jump = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const rows = [4, 5, 6].map(createdAt => ({ ...reply('msg' + createdAt), createdAt }));
  const view = render(<Preview messages={rows} unreadAfter={1} olderThan={4} loadOlder={earlier} />);
  expect(earlier).not.toHaveBeenCalled();
  fireEvent.press(screen.getByTestId('thread-jump-unread'));
  expect(earlier).toHaveBeenCalledTimes(1);
  await act(async () => {
    view.rerender(<Preview messages={[reply('read'), { ...reply('own'), role: 'user', createdAt: 2 }, { ...reply('unread'), createdAt: 3 }, ...rows]}
      unreadAfter={1} loadOlder={earlier} />);
    done();
  });
  expect(earlier).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('first-unread')).toBeOnTheScreen();
  expect(jump).toHaveBeenCalledWith(expect.objectContaining({ index: 2, viewPosition: 0 }));
  expect(screen.queryByTestId('thread-jump-unread')).toBeNull();
});

test('sending or receiving a reply during this visit cannot turn one unread message into a first-unread jump', () => {
  const rows = [reply('read'), { ...reply('unread'), createdAt: 2 }];
  const view = render(<Preview messages={rows} unreadAfter={1} unreadThrough={2} />);
  expect(screen.queryByTestId('thread-jump-unread')).toBeNull();
  rows.push({ ...reply('own'), role: 'user', createdAt: 3 });
  view.rerender(<Preview messages={[...rows]} unreadAfter={1} unreadThrough={2} />);
  expect(screen.queryByTestId('thread-jump-unread')).toBeNull();
  view.rerender(<Preview messages={[...rows, { ...reply('response'), createdAt: 4 }]} unreadAfter={1} unreadThrough={2} />);
  expect(screen.queryByTestId('thread-jump-unread')).toBeNull();
});

test.each([1200, 180])('first unread settles at offset %i and offers latest only in history', offset => {
  jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const rows = [reply('read'), { ...reply('first'), createdAt: 2 }, { ...reply('end'), createdAt: 3 }];
  render(<Preview messages={rows} unreadAfter={1} />);
  measureFeed(1500);
  scrollFeed(1500, 1200);
  fireEvent.press(screen.getByTestId('thread-jump-unread'));
  fireEvent(screen.getByTestId('first-unread'), 'layout', { nativeEvent: { layout: { height: 35 } } });
  act(() => { jest.advanceTimersToNextTimer(); });
  scrollFeed(1500, offset);
  act(() => { jest.advanceTimersByTime(350); });
  expect(!!screen.queryByTestId('thread-jump-latest')).toBe(offset < 1200);
  expect(screen.getByTestId('first-unread')).toBeOnTheScreen();
});

test.each(['scroll', 'layout'])('the unread jump settles after the native %s event that follows the marker', source => {
  jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const rows = [reply('read'), { ...reply('first'), createdAt: 2 }, { ...reply('end'), createdAt: 3 }];
  render(<Preview messages={rows} unreadAfter={1} />);
  measureFeed(1500);
  scrollFeed(1500, 1200);
  fireEvent.press(screen.getByTestId('thread-jump-unread'));
  fireEvent(screen.getByTestId('first-unread'), 'layout', { nativeEvent: { layout: { height: 35 } } });
  scrollFeed(1544, 1200);
  act(() => { jest.advanceTimersByTime(300); });
  if (source === 'scroll') scrollFeed(1544, 1244);
  else fireEvent(screen.getByTestId('thread-feed'), 'layout', { nativeEvent: { layout: { width: 380, height: 344 } } });
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
  readEarlier(1544);
});

test('while reading, prepended history is excluded from the new message count and jumping to latest resets it', () => {
  const rows = [reply('present'), reply('last')];
  const view = render(<Preview messages={rows} />);
  measureFeed(1700);
  scrollFeed(1700, 1400);
  readEarlier(1700);
  view.rerender(<Preview messages={[reply('older'), ...rows]} />);
  expect(screen.getByTestId('thread-jump-latest')).toHaveAccessibleName('返回最新消息');
  view.rerender(<Preview messages={[reply('older'), ...rows, reply('one'), reply('two'), reply('three')]} />);
  expect(screen.getByTestId('thread-jump-latest')).toHaveAccessibleName('3 条新消息');
  fireEvent.press(screen.getByTestId('thread-jump-latest'));
  expect(screen.queryByText('3 条新消息')).toBeNull();
});
