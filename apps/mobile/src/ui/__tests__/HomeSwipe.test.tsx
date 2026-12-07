import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { BlurView } from 'expo-blur';
import { AccessibilityInfo, Animated, I18nManager, Platform, ScrollView, StyleSheet } from 'react-native';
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
const width = 320;

function scrollEvent(name: 'scrollBeginDrag' | 'scroll' | 'scrollEndDrag' | 'momentumScrollEnd', x: number, vx = 0, vy = 0) {
  fireEvent(screen.getByTestId('home-tab-pager'), name, {
    nativeEvent: { contentOffset: { x, y: 0 }, layoutMeasurement: { width, height: 610 }, velocity: { x: vx, y: vy } },
  });
}

function measureHome() {
  for (const testId of ['home-tab-stage', 'home-tab-bar']) {
    fireEvent(screen.getByTestId(testId), 'layout', { nativeEvent: { layout: { width, height: 610 } } });
  }
}

function pillX() {
  return StyleSheet.flatten(screen.getByTestId('home-tab-indicator', { includeHiddenElements: true }).props.style)
    .transform[0].translateX as number;
}

function trackScrollTo() {
  const instance = screen.UNSAFE_getAllByType(ScrollView).find(view => view.props.testID === 'home-tab-pager')?.instance;
  return jest.spyOn(instance, 'scrollTo');
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  const animatedEvent = Animated.event;
  // Evaluate the same event graph with JS in Jest and assert that production requests native delivery.
  jest.spyOn(Animated, 'event').mockImplementation((mappings, config) => animatedEvent(mappings, { ...config, useNativeDriver: false }));
});

afterEach(() => {
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('the native position moves the tab indicator before selection and across all three pages', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  expect(Animated.event).toHaveBeenCalledWith([{ nativeEvent: { contentOffset: { x: expect.any(Animated.Value) } } }], { useNativeDriver: true });
  expect(screen.queryByTestId('contacts-feed')).toBeNull();
  expect(screen.getByTestId('contacts-feed', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(pillX()).toBe(0);

  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', width / 4);
  const quarter = pillX();
  expect(quarter).toBeGreaterThan(0);
  scrollEvent('scroll', width / 2);
  expect(pillX()).toBeCloseTo(quarter * 2);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  scrollEvent('scrollEndDrag', width / 2, 0.8);
  scrollEvent('scroll', width);
  scrollEvent('momentumScrollEnd', width);
  expect(pillX()).toBeCloseTo(quarter * 4);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByTestId('contacts-feed')).toBeOnTheScreen();
  expect(screen.queryByTestId('recent-feed')).toBeNull();
  expect(screen.getByTestId('recent-feed', { includeHiddenElements: true })).toBeOnTheScreen();

  scrollEvent('scrollBeginDrag', width);
  scrollEvent('scroll', width * 1.5);
  expect(pillX()).toBeCloseTo(quarter * 6);
  scrollEvent('scrollEndDrag', width * 1.5, 0.9);
  scrollEvent('scroll', width * 2);
  scrollEvent('momentumScrollEnd', width * 2);
  expect(screen.getByTestId('nav-board')).toBeSelected();
  expect(pillX()).toBeCloseTo(quarter * 8);
});

test('a swipe that returns to its starting page also restores the indicator', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', 35);
  expect(pillX()).toBeGreaterThan(0);
  scrollEvent('scrollEndDrag', 35);
  scrollEvent('scroll', 0);
  scrollEvent('momentumScrollEnd', 0);
  expect(pillX()).toBe(0);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.queryByTestId('contacts-feed')).toBeNull();
});

test.each(['android', 'ios'] as const)('keeps the %s bottom bar material during drag, rollback and tab changes', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  if (os === 'android') jest.spyOn(Platform, 'Version', 'get').mockReturnValue(36);
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const blur = () => screen.UNSAFE_queryByType(BlurView);
  const idleMaterial = blur();
  if (os === 'android') expect(idleMaterial).toBeNull();
  else expect(idleMaterial).not.toBeNull();
  const material = () => screen.getByTestId('home-tab-material', { includeHiddenElements: true });
  const idleFill = material();
  const idleColor = StyleSheet.flatten(idleFill.props.style).backgroundColor;
  const checkMaterial = () => {
    expect(blur()).toBe(idleMaterial);
    expect(material()).toBe(idleFill);
    expect(StyleSheet.flatten(material().props.style).backgroundColor).toBe(idleColor);
  };

  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', 35);
  checkMaterial();
  expect(pillX()).toBeGreaterThan(0);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  scrollEvent('scrollEndDrag', 35);
  scrollEvent('momentumScrollEnd', 0);
  checkMaterial();

  fireEvent.press(screen.getByTestId('nav-contacts'));
  checkMaterial();
  fireEvent.press(screen.getByTestId('nav-board'));
  checkMaterial();
});

test('iOS settles by drag distance', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();
  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scrollEndDrag', 52, 0.65);
  expect(screen.getByTestId('nav-recent')).toBeSelected();

  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', 105);
  expect(screen.getByTestId('nav-recent')).toBeSelected();

  scrollEvent('scrollEndDrag', 105);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: width, animated: true });
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('Android turns one page after a shorter slow drag in either direction', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();

  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', 52);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  scrollEvent('scrollEndDrag', 52);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: width, animated: true });
  expect(screen.getByTestId('nav-contacts')).toBeSelected();

  scrollEvent('scrollBeginDrag', width);
  scrollEvent('scrollEndDrag', width - 52);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test('Android uses release velocity to turn after a short flick in either direction', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();

  // Android reports finger velocity, which is opposite the scroll offset.
  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scrollEndDrag', 25, -0.65, 0.1);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: width, animated: true });
  expect(screen.getByTestId('nav-contacts')).toBeSelected();

  scrollEvent('scrollBeginDrag', width);
  scrollEvent('scrollEndDrag', width - 25, 0.65, -0.1);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test.each([
  ['a slow short drag', 25, -0.15, 0],
  ['a release back toward the current page', 25, 0.65, 0],
  ['a mostly vertical release', 25, -0.65, 0.8],
  ['a tiny movement', 8, -0.8, 0],
] as const)('Android stays on the current page after %s', async (_gesture, x, vx, vy) => {
  jest.replaceProperty(Platform, 'OS', 'android');
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();

  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scrollEndDrag', x, vx, vy);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test('a tab tap interrupts settling and ignores the superseded momentum event', async () => {
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();
  scrollEvent('scrollBeginDrag', 0);
  scrollEvent('scroll', width / 2);
  scrollEvent('scrollEndDrag', width / 2, 1);
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(scrollTo).toHaveBeenLastCalledWith({ x: width * 2, animated: true });
  scrollEvent('momentumScrollEnd', width);
  expect(screen.getByTestId('nav-board')).toBeSelected();
  expect(screen.queryByTestId('contacts-feed')).toBeNull();
});

test('Android reduced motion snaps an RTL flick to its intended tab on release', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.replaceProperty(I18nManager, 'isRTL', true);
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  render(<MobileRoot model={model} />);
  await act(async () => {});
  measureHome();
  const scrollTo = trackScrollTo();
  scrollEvent('scrollBeginDrag', width * 2);
  scrollEvent('scroll', width * 2 - 25);
  expect(pillX()).toBeLessThan(0);
  scrollEvent('scrollEndDrag', width * 2 - 25, 0.65);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: width, animated: false });
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('holding a conversation row opens its action menu on the selected page', async () => {
  const target = { kind: 'agent', id: 'contact' } as const;
  const desktop = { id: 'desktop', name: '桌面', state: 'online', platform: 'darwin', conversations: [], agents: [{
    target, workspaceId: 'contact', workspaceName: '演示', title: '演示', phase: 'idle', updatedAt: 1,
  }] } as const;
  render(<MobileRoot model={{ ...model, devices: [{ ...desktop, agents: [...desktop.agents], conversations: [] }],
    recent: [{ hostId: desktop.id, ...target }] }} />);
  await act(async () => {});
  fireEvent(screen.getByTestId('recent-desktop-contact'), 'longPress');
  expect(screen.getByTestId('recent-close')).toBeOnTheScreen();
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});
