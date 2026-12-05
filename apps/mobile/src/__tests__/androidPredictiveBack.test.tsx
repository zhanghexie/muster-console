const mockPlatform = { OS: 'android', Version: 34 };
const mockOptionalModule = jest.fn();
const mockNativeView = jest.fn(() => null);
const mockRequireView = jest.fn();

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockOptionalModule(name),
  requireNativeView: (name: string) => mockRequireView(name),
}));
jest.mock('react-native', () => ({
  Platform: mockPlatform,
  StyleSheet: { create: (styles: unknown) => styles },
}));

function loadBridge(): typeof import('../androidPredictiveBack') {
  let bridge!: typeof import('../androidPredictiveBack');
  jest.isolateModules(() => { bridge = require('../androidPredictiveBack'); });
  return bridge;
}

beforeEach(() => {
  mockPlatform.OS = 'android';
  mockPlatform.Version = 34;
  mockOptionalModule.mockReset().mockReturnValue({});
  mockRequireView.mockReset().mockReturnValue(mockNativeView);
});

test('forwards native gesture lifecycle without introducing an interactive or accessible view', () => {
  const { AndroidPredictiveBack, isAndroidPredictiveBackAvailable } = loadBridge();
  const onBack = jest.fn();
  const view = AndroidPredictiveBack({ enabled: true, onBack });
  expect(isAndroidPredictiveBackAvailable()).toBe(true);
  expect(view?.type).toBe(mockNativeView);
  expect(view?.props).toMatchObject({
    enabled: true, pointerEvents: 'none', collapsable: false, importantForAccessibility: 'no-hide-descendants',
  });
  const nativeEvents = [{ type: 'start', edge: 'right', progress: 0 }, { type: 'progress', edge: 'right', progress: 0.6 },
    { type: 'cancel' }, { type: 'invoke' }];
  for (const nativeEvent of nativeEvents) view?.props.onPredictiveBack({ nativeEvent });
  expect(onBack.mock.calls).toEqual(nativeEvents.map(event => [event]));
  expect(AndroidPredictiveBack({ enabled: false, onBack })?.props.enabled).toBe(false);
});

test.each([{ OS: 'android', Version: 33 }, { OS: 'ios', Version: 34 }])('keeps the legacy return path for $OS $Version', (platform) => {
  Object.assign(mockPlatform, platform);
  const { AndroidPredictiveBack, isAndroidPredictiveBackAvailable } = loadBridge();
  expect(isAndroidPredictiveBackAvailable()).toBe(false);
  expect(AndroidPredictiveBack({ enabled: true, onBack: jest.fn() })).toBeNull();
  expect(mockOptionalModule).not.toHaveBeenCalled();
  expect(mockRequireView).not.toHaveBeenCalled();
});

test('falls back when the native module or its view is unavailable', () => {
  mockOptionalModule.mockReturnValueOnce(null);
  expect(loadBridge().isAndroidPredictiveBackAvailable()).toBe(false);
  expect(mockRequireView).not.toHaveBeenCalled();
  mockRequireView.mockImplementationOnce(() => { throw new Error('Missing view'); });
  const { AndroidPredictiveBack, isAndroidPredictiveBackAvailable } = loadBridge();
  expect(isAndroidPredictiveBackAvailable()).toBe(false);
  expect(AndroidPredictiveBack({ enabled: true, onBack: jest.fn() })).toBeNull();
});
