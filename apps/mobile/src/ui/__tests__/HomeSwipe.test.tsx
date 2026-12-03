import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Animated, Dimensions, I18nManager, type ViewProps } from 'react-native';
import type { MobileModel } from '../../model';
import { MobileRoot } from '../MobileRoot';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-camera', () => ({ useCameraPermissions: () => [{ granted: true }, jest.fn()] }));

const noop = async () => {};
const model: MobileModel = {
  ready: true, refreshing: false, devices: [], recent: [], refresh: noop, pair: noop, removeHost: noop, retryHost: noop,
  openThread: noop, removeRecent: noop, closeThread: jest.fn(), loadOlder: noop, send: noop,
  draftText: () => undefined, rememberDraftText: jest.fn(), approve: noop, answer: noop,
};

function touch(x: number, y: number, timestamp: number, earlier = { x, y, timestamp }, touches = 1) {
  const point = { pageX: x, pageY: y, timestamp, identifier: 0 };
  return {
    nativeEvent: { ...point, touches: Array.from({ length: touches }, () => point), changedTouches: [point] },
    touchHistory: {
      numberActiveTouches: touches, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: timestamp,
      touchBank: [{ touchActive: touches > 0, startPageX: earlier.x, startPageY: earlier.y, startTimeStamp: earlier.timestamp,
        previousPageX: earlier.x, previousPageY: earlier.y, previousTimeStamp: earlier.timestamp,
        currentPageX: x, currentPageY: y, currentTimeStamp: timestamp }],
    },
  } as unknown as Parameters<NonNullable<ViewProps['onResponderMove']>>[0];
}

function stage(width = Dimensions.get('window').width) {
  const root = screen.getByTestId('home-tab-stage');
  fireEvent(root, 'layout', { nativeEvent: { layout: { width, height: 640 } } });
  return screen.getByTestId('home-tab-stage').props as ViewProps;
}

function startSwipe(props: ViewProps, x: number, dx: number, dy = 0, delay = 50) {
  const first = { x, y: 100, timestamp: 1000 };
  const moved = touch(first.x + dx, first.y + dy, first.timestamp + delay, first);
  let granted = false;
  act(() => {
    props.onStartShouldSetResponderCapture?.(touch(first.x, first.y, first.timestamp));
    granted = !!props.onMoveShouldSetResponderCapture?.(moved) || !!props.onMoveShouldSetResponder?.(moved);
    if (granted) props.onResponderGrant?.(moved);
  });
  return { first, granted };
}

function release(props: ViewProps, first: { x: number; y: number; timestamp: number }, dx: number) {
  act(() => props.onResponderRelease?.(touch(first.x + dx, first.y, first.timestamp + 220, first, 0)));
}

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: complete => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});

afterEach(() => jest.restoreAllMocks());

test('swiping across the three main tabs synchronizes the bottom selection', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  for (const [dx, target] of [[-120, 'contacts'], [-120, 'board'], [120, 'contacts'], [120, 'recent']] as const) {
    const props = stage();
    const { first, granted } = startSwipe(props, 155, Math.sign(dx) * 28);
    expect(granted).toBe(true);
    release(props, first, dx);
    expect(screen.getByTestId(`nav-${target}`)).toBeSelected();
  }
});

test('only a clean, sufficiently long horizontal swipe commits an adjacent tab', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  const props = stage();
  const width = Dimensions.get('window').width;
  for (const [x, dx, dy, delay] of [
    [155, -5, 60, 100], [155, -50, 45, 100], [155, -100, 0, 510],
    [12, -100, 0, 100], [width - 12, -100, 0, 100], [155, 100, 0, 100],
  ] as const) {
    expect(startSwipe(props, x, dx, dy, delay).granted).toBe(false);
  }
  const { first, granted } = startSwipe(props, 155, -24);
  expect(granted).toBe(true);
  expect(screen.queryByTestId('add-device')).toBeNull();
  expect(screen.getByTestId('add-device', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  release(props, first, -31);
  expect(screen.queryByTestId('add-device', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test('holding a conversation row keeps its long-press menu and does not turn the same hold into a tab change', async () => {
  const target = { kind: 'agent', id: 'contact' } as const;
  const desktop = { id: 'desktop', name: '桌面', state: 'online', platform: 'darwin', conversations: [], agents: [{
    target, workspaceId: 'contact', workspaceName: '演示', title: '演示', phase: 'idle', updatedAt: 1,
  }] } as const;
  render(<MobileRoot model={{ ...model, devices: [{ ...desktop, agents: [...desktop.agents], conversations: [] }],
    recent: [{ hostId: desktop.id, ...target }] }} />);
  await act(async () => {});
  const props = stage();
  expect(startSwipe(props, 160, -90, 0, 510).granted).toBe(false);
  fireEvent(screen.getByTestId('recent-desktop-contact'), 'longPress');
  expect(screen.getByTestId('recent-close')).toBeOnTheScreen();
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test('native interruption and a second finger discard the adjacent preview', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  for (const interrupt of ['terminate', 'two-touches'] as const) {
    const props = stage();
    const { first, granted } = startSwipe(props, 160, -30);
    expect(granted).toBe(true);
    act(() => {
      props.onResponderMove?.(touch(60, 100, 1110, first));
      if (interrupt === 'terminate') props.onResponderTerminate?.(touch(60, 100, 1200, first));
      else props.onResponderStart?.(touch(60, 100, 1200, first, 2));
    });
    release(props, first, -125);
    expect(screen.getByTestId('nav-recent')).toBeSelected();
    expect(screen.queryByTestId('add-device', { includeHiddenElements: true })).toBeNull();
  }
});

test('rightward swipes advance toward Contacts in RTL and reduced motion commits without a preview animation', async () => {
  jest.replaceProperty(I18nManager, 'isRTL', true);
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  render(<MobileRoot model={model} />);
  await act(async () => {});
  jest.mocked(Animated.timing).mockClear();
  const props = stage();
  expect(startSwipe(props, 155, -25).granted).toBe(false);
  const { first, granted } = startSwipe(props, 155, 25);
  expect(granted).toBe(true);
  expect(screen.queryByTestId('add-device', { includeHiddenElements: true })).toBeNull();
  release(props, first, 120);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('add-device')).toBeOnTheScreen();
  expect(Animated.timing).not.toHaveBeenCalled();
});

test('a bottom tap interrupts a settling swipe and a late callback cannot select its old destination', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  const props = stage();
  const { first, granted } = startSwipe(props, 155, -30);
  expect(granted).toBe(true);
  let completed: Parameters<Animated.CompositeAnimation['start']>[0];
  const stop = jest.fn();
  jest.mocked(Animated.timing).mockImplementationOnce(() => ({ start: callback => { completed = callback; }, stop, reset: () => {} }));
  release(props, first, -120);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => completed?.({ finished: true }));
  expect(screen.getByTestId('nav-board')).toBeSelected();
});
