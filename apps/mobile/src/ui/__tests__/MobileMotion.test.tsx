/// <reference types="jest" />

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Animated, Modal, Text } from 'react-native';
import type { MobileModel } from '../../model';
import { MobileRoot } from '../MobileRoot';
import { MobileMotionProvider, MotionPanel } from '../motion';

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

test('tab navigation keeps the outgoing list only for its animation and interrupts a rapid reversal', () => {
  render(<MobileRoot model={model} />);
  const before = timings.length;
  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('add-device')).toBeOnTheScreen();
  expect(screen.queryByTestId('add-first-device')).toBeNull();
  expect(screen.getByTestId('add-first-device', { includeHiddenElements: true })).toBeOnTheScreen();

  const recentExit = timings.slice(before).filter(({ config }) => config.toValue === -24 || (config.toValue === 0 && config.duration === 120));
  expect(recentExit).toHaveLength(2);
  expect(recentExit.every(({ config }) => config.useNativeDriver)).toBe(true);

  fireEvent.press(screen.getByTestId('nav-recent'));
  expect(recentExit.every(({ stop }) => stop.mock.calls.length > 0)).toBe(true);
  act(() => recentExit.forEach(({ finish }) => finish()));
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.getByTestId('add-first-device')).toBeOnTheScreen();

  const contactsExit = timings.slice(-2);
  act(() => contactsExit.forEach(({ finish }) => finish()));
  expect(screen.queryByTestId('add-device', { includeHiddenElements: true })).toBeNull();
});

test('detail animation starts on the native show event and keeps its visual exit noninteractive', () => {
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  const dialog = screen.UNSAFE_getByType(Modal);
  expect(dialog.props.transparent).toBe(true);
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  const before = timings.length;
  fireEvent(dialog, 'show');
  expect(timings.slice(before).map(({ config }) => [config.duration, config.useNativeDriver])).toEqual([[280, true], [280, true]]);

  fireEvent.press(screen.getByTestId('detail-back'));
  expect(screen.queryByTestId('pair-paste-input')).toBeNull();
  expect(screen.getByTestId('pair-paste-input', { includeHiddenElements: true })).toBeOnTheScreen();
  const exit = timings.slice(-2);
  expect(exit.map(({ config }) => config.duration)).toEqual([200, 200]);
  act(() => exit.forEach(({ finish }) => finish()));
  expect(screen.queryByTestId('pair-paste-input', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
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
