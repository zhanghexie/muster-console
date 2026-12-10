const mockRequireNativeModule = jest.fn();
const mockPlatform = { OS: 'android' };
type Event = { available?: unknown; token?: unknown };

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockRequireNativeModule(name),
}));
jest.mock('react-native', () => ({ Platform: mockPlatform }));

const { getAndroidNetworkRoute, subscribeAndroidNetworkRoute }: typeof import('../androidNetworkRoute') = require('../androidNetworkRoute');

beforeEach(() => {
  mockPlatform.OS = 'android';
  mockRequireNativeModule.mockReset().mockReturnValue(null);
});

test('distinguishes a reachable route, no system route and an unavailable bridge', () => {
  const read = jest.fn().mockReturnValueOnce('172344384402').mockReturnValueOnce(null).mockImplementationOnce(() => {
    throw new Error('Network state unavailable');
  });
  mockRequireNativeModule.mockReturnValue({ getDefaultNetworkRoute: read });

  expect(getAndroidNetworkRoute()).toBe('172344384402');
  expect(getAndroidNetworkRoute()).toBeNull();
  expect(getAndroidNetworkRoute()).toBeUndefined();
});

test('forwards valid Android route changes and unregisters the native observer', () => {
  const remove = jest.fn();
  const addListener = jest.fn((_event: string, _listener: (event: Event) => void) => ({ remove }));
  mockRequireNativeModule.mockReturnValue({ getDefaultNetworkRoute: jest.fn(), addListener });
  const onChange = jest.fn();
  const dispose = subscribeAndroidNetworkRoute(onChange);
  const [name, callback] = addListener.mock.calls[0]!;
  expect(name).toBe('onNetworkRouteChanged');

  callback({ available: true });
  callback({ available: 'false', token: '200' });
  callback({ available: true, token: '300' });
  callback({ available: false, token: '' });
  expect(onChange.mock.calls).toEqual([['300'], [null]]);

  dispose();
  expect(remove).toHaveBeenCalledTimes(1);
});

test('older Android builds and iOS keep the regular WebRTC fallback', () => {
  const addListener = jest.fn();
  mockRequireNativeModule.mockReturnValue({ addListener });
  expect(getAndroidNetworkRoute()).toBeUndefined();
  subscribeAndroidNetworkRoute(jest.fn())();
  expect(addListener).not.toHaveBeenCalled();

  mockRequireNativeModule.mockClear();
  mockPlatform.OS = 'ios';
  expect(getAndroidNetworkRoute()).toBeUndefined();
  subscribeAndroidNetworkRoute(jest.fn())();
  expect(mockRequireNativeModule).not.toHaveBeenCalled();
});
