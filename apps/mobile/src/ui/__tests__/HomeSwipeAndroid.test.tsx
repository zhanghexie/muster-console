import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Host } from '@expo/ui/jetpack-compose';
import { BlurView } from 'expo-blur';
import type { Ref } from 'react';
import { AccessibilityInfo, Animated, I18nManager, Platform, ScrollView, StyleSheet, type ViewProps } from 'react-native';
import type { MobileModel } from '../../model';
import { MobileRoot } from '../MobileRoot';

jest.mock('../HomeTabStage', () => jest.requireActual('../HomeTabStage.android'));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-camera', () => ({ useCameraPermissions: () => [{ granted: true }, jest.fn()] }));
jest.mock('@expo/ui/jetpack-compose', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Host: (props: ViewProps) => createElement(View, props), RNHostView: View };
});
jest.mock('@expo/ui/jetpack-compose/modifiers', () => ({ fillMaxSize: () => ({}) }));

const mockAnimateScrollToPage = jest.fn(async (_page: number) => {});
const mockScrollToPage = jest.fn(async (_page: number) => {});

jest.mock('expo', () => {
  const actual = jest.requireActual('expo');
  const { useImperativeHandle } = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  function HorizontalPager({ ref, ...props }: ViewProps & { ref: Ref<object> }) {
    useImperativeHandle(ref, () => ({ animateScrollToPage: mockAnimateScrollToPage, scrollToPage: mockScrollToPage }), []);
    return <View {...props} />;
  }
  return {
    ...actual,
    requireNativeView: (module: string, name: string) => module === 'ExpoUI' && name === 'HorizontalPagerView'
      ? HorizontalPager : actual.requireNativeView(module, name),
  };
});

const noop = async () => {};
const model: MobileModel = {
  ready: true, refreshing: false, devices: [], recent: [], refresh: noop, pair: noop, removeHost: noop, retryHost: noop,
  openThread: noop, removeRecent: noop, closeThread: jest.fn(), loadOlder: noop, send: noop,
  draftText: () => undefined, rememberDraftText: jest.fn(), approve: noop, answer: noop,
};
const width = 320;

function pager() {
  return screen.getByTestId('home-tab-pager', { includeHiddenElements: true });
}

function progress(currentPage: number, currentPageOffsetFraction: number) {
  fireEvent(pager(), 'pageScroll', { nativeEvent: { currentPage, currentPageOffsetFraction } });
}

function scrolling(isScrollInProgress: boolean) {
  fireEvent(pager(), 'scrollInProgressChange', { nativeEvent: { isScrollInProgress } });
}

function settle(position: number) {
  progress(position, 0);
  fireEvent(pager(), 'settledPageChange', { nativeEvent: { position } });
}

function drag(kind: 'start' | 'stop' | 'cancel') {
  fireEvent(pager(), 'dragInteraction', { nativeEvent: { kind } });
}

function pillX() {
  return StyleSheet.flatten(screen.getByTestId('home-tab-indicator', { includeHiddenElements: true }).props.style)
    .transform[0].translateX as number;
}

async function renderHome() {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  for (const testId of ['home-tab-stage', 'home-tab-bar']) {
    fireEvent(screen.getByTestId(testId), 'layout', { nativeEvent: { layout: { width, height: 610 } } });
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(36);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  mockAnimateScrollToPage.mockClear();
  mockScrollToPage.mockClear();
  const animatedEvent = Animated.event;
  jest.spyOn(Animated, 'event').mockImplementation((mappings, config) => animatedEvent(mappings, { ...config, useNativeDriver: false }));
});

afterEach(() => {
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('releasing a drag leaves native paging in charge and selects only the final page', async () => {
  await renderHome();
  // The previous Android container used this event to interrupt a slow release with scrollTo.
  const legacyPager = screen.UNSAFE_getAllByType(ScrollView).find(view => view.props.testID === 'home-tab-pager');
  const legacyScrollTo = legacyPager ? jest.spyOn(legacyPager.instance, 'scrollTo') : jest.fn();
  fireEvent(pager(), 'scrollBeginDrag', { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
  drag('start');
  progress(0, 0.2);
  const duringDrag = pillX();
  legacyScrollTo.mockClear();
  fireEvent(pager(), 'scrollEndDrag', { nativeEvent: { contentOffset: { x: 64, y: 0 }, velocity: { x: -0.15, y: 0 } } });
  drag('stop');
  expect(legacyScrollTo).not.toHaveBeenCalled();
  expect(duringDrag).toBeGreaterThan(0);
  expect(screen.getByTestId('nav-recent')).toBeSelected();

  progress(1, -0.3);
  expect(pillX()).toBeGreaterThan(duringDrag);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.queryByTestId('contacts-feed')).toBeNull();
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
  expect(mockScrollToPage).not.toHaveBeenCalled();

  settle(1);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('contacts-feed')).toBeOnTheScreen();
  expect(screen.queryByTestId('recent-feed')).toBeNull();
  expect(screen.getByTestId('recent-feed', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test.each(['position', 'idle'])('a slow drag waits for the last native %s event after the early settled page', async lastEvent => {
  await renderHome();
  drag('start');
  scrolling(true);
  progress(0, 0.4);
  progress(1, -0.29);
  drag('stop');
  // Compose reports the closest page between the drag and the snap and may emit it only once.
  fireEvent(pager(), 'settledPageChange', { nativeEvent: { position: 1 } });
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.queryByTestId('contacts-feed')).toBeNull();

  progress(1, -0.1);
  if (lastEvent === 'position') scrolling(false);
  else progress(1, 0);
  expect(screen.getByTestId('nav-recent')).toBeSelected();

  if (lastEvent === 'position') progress(1, 0);
  else scrolling(false);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('contacts-feed')).toBeOnTheScreen();
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test('native rollback restores the indicator without changing selection or issuing a correction', async () => {
  await renderHome();
  expect(screen.UNSAFE_queryByType(BlurView)).toBeNull();
  const material = () => screen.getByTestId('home-tab-material', { includeHiddenElements: true });
  const idleMaterial = material();
  const idleColor = StyleSheet.flatten(idleMaterial.props.style).backgroundColor;
  drag('start');
  progress(0, 0.4);
  expect(pillX()).toBeGreaterThan(0);
  expect(material()).toBe(idleMaterial);
  drag('stop');
  progress(0, 0);
  expect(pillX()).toBe(0);
  expect(material()).toBe(idleMaterial);
  expect(StyleSheet.flatten(material().props.style).backgroundColor).toBe(idleColor);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test('an explicit tab tap supersedes a fling and its earlier settle event', async () => {
  await renderHome();
  drag('start');
  progress(0, 0.3);
  drag('stop');
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(mockAnimateScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockAnimateScrollToPage).toHaveBeenCalledWith(2);
  settle(1);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  settle(2);
  expect(screen.getByTestId('nav-board')).toBeSelected();
  expect(mockAnimateScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test('a new drag takes over an animated tab tap and can settle on another page', async () => {
  await renderHome();
  fireEvent.press(screen.getByTestId('nav-board'));
  drag('start');
  progress(1, -0.1);
  drag('stop');
  settle(1);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(mockAnimateScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test('a pairing action overrides a pending tap and positions the disabled pager without animation', async () => {
  await renderHome();
  fireEvent.press(screen.getByTestId('nav-board'));
  settle(1);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  fireEvent.press(screen.getByTestId('add-first-device'));
  expect(pager().props.userScrollEnabled).toBe(false);
  expect(mockScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockScrollToPage).toHaveBeenCalledWith(1);
  settle(2);
  expect(screen.getByTestId('nav-contacts', { includeHiddenElements: true })).toBeSelected();
  settle(1);
  expect(screen.getByTestId('nav-contacts', { includeHiddenElements: true })).toBeSelected();
  expect(mockAnimateScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockScrollToPage).toHaveBeenCalledTimes(1);
});

test('RTL keeps logical indices and the native indicator moves toward the next tab', async () => {
  jest.replaceProperty(I18nManager, 'isRTL', true);
  await renderHome();
  expect(screen.UNSAFE_getByType(Host).props.layoutDirection).toBe('rightToLeft');
  expect(Animated.event).toHaveBeenCalledWith([{ nativeEvent: {
    currentPage: expect.any(Animated.Value), currentPageOffsetFraction: expect.any(Animated.Value),
  } }], expect.objectContaining({ useNativeDriver: true }));
  expect(pager().props.beyondViewportPageCount).toBe(2);

  drag('start');
  progress(0, 0.25);
  const quarter = pillX();
  expect(quarter).toBeLessThan(0);
  drag('stop');
  settle(1);
  expect(pillX()).toBeCloseTo(quarter * 4);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
  expect(mockScrollToPage).not.toHaveBeenCalled();
});

test('reduced motion jumps on a tap and still leaves the following drag native', async () => {
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  await renderHome();
  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(mockScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockScrollToPage).toHaveBeenCalledWith(1);
  settle(1);
  drag('start');
  progress(2, -0.3);
  drag('stop');
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  settle(2);
  expect(screen.getByTestId('nav-board')).toBeSelected();
  expect(mockScrollToPage).toHaveBeenCalledTimes(1);
  expect(mockAnimateScrollToPage).not.toHaveBeenCalled();
});

test('Android retap returns to the top only after the native pager has settled', async () => {
  await renderHome();
  const list = screen.UNSAFE_getAllByType(ScrollView).find(view => view.props.testID === 'recent-feed')!;
  const scroll = jest.spyOn(list.instance, 'scrollTo').mockClear();
  fireEvent.press(screen.getByTestId('nav-contacts'));
  fireEvent.press(screen.getByTestId('nav-recent'));
  expect(scroll).not.toHaveBeenCalledWith(expect.objectContaining({ y: 0 }));
  settle(0);
  fireEvent.press(screen.getByTestId('nav-recent'));
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ y: 0 }));
});
