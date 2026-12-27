/// <reference types="jest" />

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Animated, Dimensions, Modal, Platform, Text } from 'react-native';
import type { MobileDevice, MobileModel, MobileOpenThread } from '../../model';
import { MobileRoot } from '../MobileRoot';
import { MobileMotionProvider, MotionPanel } from '../motion';
import { ThreadScreen } from '../Thread';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-camera', () => ({
  CameraView: (props: object) => {
    const React = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return React.createElement(View, { ...props, testID: 'test-motion-camera' });
  },
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
jest.mock('../../androidPredictiveBack', () => ({
  AndroidPredictiveBack: ({ onBack, enabled }: { onBack: (event: unknown) => void; enabled: boolean }) => {
    const React = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return React.createElement(View, { testID: 'detail-native-back', onBack, enabled });
  },
}));

type Timing = {
  config: Parameters<typeof Animated.timing>[1];
  stop: jest.Mock;
  finish: () => void;
};

const model = {
  ready: true, refreshing: false, devices: [], recent: [],
  refresh: jest.fn(async () => {}), pair: jest.fn(async () => {}), removeHost: jest.fn(async () => {}),
  removeRecent: jest.fn(async () => {}),
  retryHost: jest.fn(async () => {}), openThread: jest.fn(async () => {}), closeThread: jest.fn(),
  loadOlder: jest.fn(async () => {}), send: jest.fn(async () => {}), approve: jest.fn(async () => {}), answer: jest.fn(async () => {}),
  draftText: () => undefined, rememberDraftText: () => {},
} satisfies MobileModel;

let timings: Timing[];
let setReduced: ((reduced: boolean) => void) | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  timings = [];
  setReduced = undefined;
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  const addEventListener = jest.spyOn(AccessibilityInfo, 'addEventListener') as unknown as jest.SpyInstance<
    { remove(): void }, ['reduceMotionChanged', (reduced: boolean) => void]
  >;
  addEventListener.mockImplementation((_event, handler) => {
    setReduced = handler;
    return { remove: jest.fn() };
  });
  jest.spyOn(Animated, 'timing').mockImplementation((_value, config) => {
    let complete: Parameters<Animated.CompositeAnimation['start']>[0];
    const stop = jest.fn(() => complete?.({ finished: false }));
    timings.push({ config, stop, finish: () => complete?.({ finished: true }) });
    return { stop, reset: jest.fn(), start: (callback) => { complete = callback; } };
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('tab taps change the visible list while preserving offscreen pages and using native scrolling', () => {
  render(<MobileRoot model={model} />);
  const before = timings.length;
  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('add-device')).toBeOnTheScreen();
  expect(screen.queryByTestId('add-first-device')).toBeNull();
  expect(screen.getByTestId('add-first-device', { includeHiddenElements: true })).toBeOnTheScreen();

  fireEvent.press(screen.getByTestId('nav-recent'));
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.getByTestId('add-first-device')).toBeOnTheScreen();
  expect(screen.queryByTestId('add-device')).toBeNull();
  expect(screen.getByTestId('add-device', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(timings).toHaveLength(before);
});

test('detail slides in from the right on native show and returns to the right when closed', () => {
  const setOffset = jest.spyOn(Animated.Value.prototype, 'setValue');
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  const dialog = screen.UNSAFE_getByType(Modal);
  expect(dialog.props.transparent).toBe(true);
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  const before = timings.length;
  fireEvent(dialog, 'show');
  expect(setOffset).toHaveBeenCalledWith(Dimensions.get('window').width);
  expect(timings.slice(before).map(({ config }) => [config.toValue, config.duration, config.useNativeDriver])).toEqual([[1, 280, true], [0, 280, true]]);

  fireEvent.press(screen.getByTestId('detail-back'));
  expect(screen.queryByTestId('pair-paste-input')).toBeNull();
  expect(screen.getByTestId('pair-paste-input', { includeHiddenElements: true })).toBeOnTheScreen();
  const exit = timings.slice(-2);
  expect(exit.map(({ config }) => config.duration)).toEqual([200, 200]);
  expect(exit.at(-1)?.config.toValue).toBe(Dimensions.get('window').width);
  act(() => exit.forEach(({ finish }) => finish()));
  expect(screen.queryByTestId('pair-paste-input', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('a conversation waits for its first measured viewport before sliding into view', () => {
  const setOffset = jest.spyOn(Animated.Value.prototype, 'setValue');
  const ref = { hostId: 'desk', kind: 'worker', id: 'worker' } as const;
  const waiting: MobileOpenThread = { ref, hostName: '桌面', loading: true };
  const loaded: MobileOpenThread = { ...waiting, loading: false, data: {
    type: 'thread', target: ref, title: '合成会话', workspaceId: 'demo', workspaceName: '演示', phase: 'idle', updatedAt: 1,
    canSend: true, messages: [{ id: 'loaded', role: 'assistant', text: '已定位的正文', createdAt: 1 }],
  } };
  const view = render(<MobileRoot model={{ ...model, thread: waiting }} />);
  fireEvent(screen.UNSAFE_getByType(Modal), 'show');
  const before = timings.length;
  expect(screen.queryByTestId('composer-input')).toBeNull();

  view.rerender(<MobileRoot model={{ ...model, thread: loaded }} />);
  const feed = screen.getByTestId('thread-feed', { includeHiddenElements: true });
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  expect(timings).toHaveLength(before);
  expect(screen.queryByText('已定位的正文')).toBeNull();

  fireEvent(screen.getByTestId('thread-latest-row', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { width: 300, height: 110 } } });
  fireEvent(feed, 'contentSizeChange', 300, 110);
  expect(timings.slice(before).map(({ config }) => config.duration)).toEqual([280, 280]);
  expect(screen.getByText('已定位的正文')).toBeOnTheScreen();

  const back = screen.getByTestId('detail-native-back', { includeHiddenElements: true });
  fireEvent(back, 'back', { type: 'start', edge: 'left', progress: 0 });
  fireEvent(back, 'back', { type: 'progress', edge: 'left', progress: 0.5 });
  expect(setOffset).toHaveBeenCalledWith(Dimensions.get('window').width / 2);
  fireEvent(back, 'back', { type: 'cancel' });

  fireEvent(screen.getByText('已定位的正文'), 'longPress');
  expect(screen.getByText('选择文本')).toBeOnTheScreen();
  setOffset.mockClear();
  fireEvent(back, 'back', { type: 'start', edge: 'left', progress: 0 });
  fireEvent(back, 'back', { type: 'progress', edge: 'left', progress: 0.5 });
  expect(setOffset).not.toHaveBeenCalledWith(Dimensions.get('window').width / 2);
  fireEvent(back, 'back', { type: 'invoke' });
  expect(model.closeThread).not.toHaveBeenCalled();
});

test('reopening the same conversation during its exit starts a new viewport', () => {
  const ref = { hostId: 'desk', kind: 'worker', id: 'worker' } as const;
  const conversation = { target: { kind: 'worker', id: 'worker' }, title: '合成会话', workspaceId: 'demo',
    workspaceName: '演示', phase: 'idle', updatedAt: 1, preview: '最新正文' } as const;
  const otherConversation = { ...conversation, target: { kind: 'worker', id: 'other' }, title: '另一会话' } as const;
  const device: MobileDevice = { id: 'desk', name: '桌面', platform: 'darwin', state: 'online', agents: [], conversations: [conversation, otherConversation] };
  const thread: MobileOpenThread = { ref, hostName: '桌面', loading: false, data: {
    type: 'thread', target: ref, title: '合成会话', workspaceId: 'demo', workspaceName: '演示', phase: 'idle', updatedAt: 1, canSend: true,
    messages: [{ id: 'one', role: 'assistant', text: '最新正文', createdAt: 1 }],
  } };
  const otherRef = { ...ref, id: 'other' };
  const visibleModel = { ...model, devices: [device], recent: [ref, otherRef] };
  const view = render(<MobileRoot model={{ ...visibleModel, thread }} />);
  fireEvent(screen.UNSAFE_getByType(Modal), 'show');
  let feed = screen.getByTestId('thread-feed', { includeHiddenElements: true });
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  fireEvent(feed, 'contentSizeChange', 300, 1100);
  fireEvent(screen.getByTestId('thread-latest-row', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { width: 300, height: 1100 } } });
  fireEvent.scroll(feed, { nativeEvent: { contentSize: { height: 1100 }, contentOffset: { y: 800 }, layoutMeasurement: { height: 300 } } });
  fireEvent(feed, 'scrollBeginDrag');
  fireEvent.scroll(feed, { nativeEvent: { contentSize: { height: 1100 }, contentOffset: { y: 100 }, layoutMeasurement: { height: 300 } } });
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {} });
  expect(screen.getByTestId('thread-jump-latest', { includeHiddenElements: true })).toBeOnTheScreen();

  // Keep the exit animation unfinished, then enter through the recent list.
  view.rerender(<MobileRoot model={visibleModel} />);
  fireEvent.press(screen.getByTestId('recent-desk-worker', { includeHiddenElements: true }));
  view.rerender(<MobileRoot model={{ ...visibleModel, thread }} />);
  feed = screen.getByTestId('thread-feed', { includeHiddenElements: true });
  expect(screen.queryByTestId('thread-jump-latest', { includeHiddenElements: true })).toBeNull();
  expect(screen.queryByText('最新正文')).toBeNull();
  expect(feed).toBeOnTheScreen();
  fireEvent(feed, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  fireEvent(feed, 'contentSizeChange', 300, 1100);
  fireEvent(screen.getByTestId('thread-latest-row', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { width: 300, height: 1100 } } });
  fireEvent.scroll(feed, { nativeEvent: { contentSize: { height: 1100 }, contentOffset: { y: 800 }, layoutMeasurement: { height: 300 } } });
  expect(screen.getByText('最新正文')).toBeOnTheScreen();

  // A different conversation and then this one each get an independent feed.
  const other = { ...thread, ref: otherRef, data: { ...thread.data!, target: otherRef } };
  view.rerender(<MobileRoot model={visibleModel} />);
  fireEvent.press(screen.getByTestId('recent-desk-other', { includeHiddenElements: true }));
  view.rerender(<MobileRoot model={{ ...visibleModel, thread: other }} />);
  expect(screen.queryByText('最新正文')).toBeNull();
  view.rerender(<MobileRoot model={visibleModel} />);
  fireEvent.press(screen.getByTestId('recent-desk-worker', { includeHiddenElements: true }));
  view.rerender(<MobileRoot model={{ ...visibleModel, thread }} />);
  expect(screen.queryByText('最新正文')).toBeNull();
  expect(screen.queryByTestId('thread-jump-latest', { includeHiddenElements: true })).toBeNull();
});

test.each(['left', 'right'] as const)('Android back from the %s edge uses the same right exit and supports cancellation', edge => {
  const setOffset = jest.spyOn(Animated.Value.prototype, 'setValue');
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  fireEvent(screen.UNSAFE_getByType(Modal), 'show');
  const sendBack = (event: unknown) => fireEvent(screen.getByTestId('detail-native-back', { includeHiddenElements: true }), 'back', event);
  const width = Dimensions.get('window').width;
  sendBack({ type: 'start', edge, progress: 0 });
  sendBack({ type: 'progress', edge, progress: 0.5 });
  expect(setOffset).toHaveBeenCalledWith(width / 2);
  sendBack({ type: 'cancel' });
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  expect(timings.at(-1)?.config).toMatchObject({ toValue: 0, duration: 200, useNativeDriver: true });

  sendBack({ type: 'start', edge, progress: 0 });
  sendBack({ type: 'progress', edge, progress: 0.5 });
  sendBack({ type: 'invoke' });
  expect(screen.queryByTestId('pair-paste-input')).toBeNull();
  expect(timings.at(-1)?.config).toMatchObject({ toValue: width, duration: 200, useNativeDriver: true });
});

test('hardware back closes the camera immediately and ignores a barcode delivered during the detail exit', async () => {
  model.pair.mockClear();
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  const dialog = screen.UNSAFE_getByType(Modal);
  fireEvent(dialog, 'show');
  await act(async () => fireEvent.press(screen.getByTestId('pair-camera')));
  const scan = screen.getByTestId('test-motion-camera').props.onBarcodeScanned;

  fireEvent(dialog, 'requestClose');
  expect(screen.queryByTestId('test-motion-camera', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByTestId('pair-paste-input', { includeHiddenElements: true })).toBeOnTheScreen();
  act(() => scan({ data: 'muster-mobile://pair/late-fixture' }));
  expect(model.pair).not.toHaveBeenCalled();
});

test('board filtering reveals the rows without replaying animation on a device refresh', () => {
  const boardModel: MobileModel = { ...model, devices: [{
    id: 'desk', name: '工作电脑', platform: 'darwin', state: 'online', agents: [], conversations: [{
      target: { kind: 'worker', id: 'work' }, title: '待确认', workspaceId: 'p', workspaceName: '产品',
      phase: 'needs_you', updatedAt: 1,
    }],
  }] };
  const view = render(<MobileRoot model={boardModel} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const before = timings.length;
  fireEvent.press(screen.getByTestId('board-filter-needs_you'));
  expect(screen.getByTestId('board-filter-needs_you')).toBeSelected();
  expect(screen.getByText('待确认')).toBeOnTheScreen();
  const reveal = timings.slice(before);
  expect(reveal.map(({ config }) => [config.duration, config.useNativeDriver])).toEqual([[160, true]]);

  fireEvent.press(screen.getByTestId('board-filter-done'));
  expect(screen.getByText('没有匹配的会话')).toBeOnTheScreen();
  view.rerender(<MobileRoot model={{ ...boardModel, refreshing: true }} />);
  expect(timings).toHaveLength(before + reveal.length);
});

test('turning on reduced motion finishes an in-progress menu exit and skips new transitions', () => {
  const panel = (open: boolean) => (
    <MobileMotionProvider><MotionPanel open={open}><Text testID="panel-label">模型</Text></MotionPanel></MobileMotionProvider>
  );
  const view = render(panel(true));
  expect(timings.map(({ config }) => config.duration)).toEqual([160, 160]);
  view.rerender(panel(false));
  expect(screen.getByTestId('panel-label', { includeHiddenElements: true })).toBeOnTheScreen();
  const exit = timings.slice(-2);
  act(() => setReduced?.(true));
  expect(exit.every(({ stop }) => stop.mock.calls.length > 0)).toBe(true);
  expect(screen.queryByTestId('panel-label', { includeHiddenElements: true })).toBeNull();

  const count = timings.length;
  view.rerender(panel(true));
  expect(screen.getByTestId('panel-label')).toBeOnTheScreen();
  view.rerender(panel(false));
  expect(screen.queryByTestId('panel-label', { includeHiddenElements: true })).toBeNull();
  expect(timings).toHaveLength(count);
});

test('the processing notice finishes its exit and skips later transitions with reduced motion', () => {
  const ref = { hostId: 'desk', kind: 'worker', id: 'worker' } as const;
  const device: MobileDevice = { id: 'desk', name: '桌面', platform: 'darwin', state: 'online', agents: [], conversations: [] };
  function Conversation({ processing }: { processing: boolean }) {
    const { colors } = useMobileTheme();
    return <ThreadScreen colors={colors} model={model} close={model.closeThread} initialDraft="" rememberDraft={model.rememberDraftText}
      device={device}
      thread={{ ref, hostName: '桌面', loading: false, turnState: processing ? 'processing' : 'idle' }} />;
  }
  const thread = (processing: boolean) => <MobileMotionProvider><Conversation processing={processing} /></MobileMotionProvider>;
  const view = render(thread(true));
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  expect(timings.slice(-2).map(({ config }) => config.useNativeDriver)).toEqual([true, true]);
  view.rerender(thread(false));
  expect(screen.getByText('处理中…', { includeHiddenElements: true })).toBeOnTheScreen();
  const exit = timings.slice(-2);
  act(() => setReduced?.(true));
  expect(exit.every(({ stop }) => stop.mock.calls.length > 0)).toBe(true);
  expect(screen.queryByText('处理中…', { includeHiddenElements: true })).toBeNull();

  const before = timings.length;
  view.rerender(thread(true));
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  view.rerender(thread(false));
  expect(screen.queryByText('处理中…', { includeHiddenElements: true })).toBeNull();
  expect(timings).toHaveLength(before);
});

test('iOS restricts back to the screen edge, rejects diagonal gestures and supports cancellation', () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  fireEvent(screen.UNSAFE_getByType(Modal), 'show');
  const edge = screen.getByTestId('detail-back-edge');
  expect(edge).toHaveStyle({ left: 0, width: 16 });
  function gesture(name: string, pageX: number, pageY: number, timestamp: number) {
    fireEvent(edge, name, { nativeEvent: { touches: [{}], pageX, pageY, timestamp } });
  }
  gesture('responderGrant', 5, 200, 10);
  gesture('responderMove', 50, 250, 120);
  gesture('responderRelease', 290, 250, 160);
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  gesture('responderGrant', 5, 200, 200);
  gesture('responderMove', 64, 200, 400);
  gesture('responderRelease', 65, 200, 420);
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  expect(timings.at(-1)?.config.toValue).toBe(0);
  gesture('responderGrant', 5, 200, 500);
  gesture('responderMove', 80, 200, 560);
  gesture('responderRelease', 81, 200, 570);
  expect(screen.queryByTestId('pair-paste-input')).toBeNull();
});
