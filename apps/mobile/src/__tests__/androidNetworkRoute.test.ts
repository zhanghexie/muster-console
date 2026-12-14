const mockRequireNativeModule = jest.fn();
const mockPlatform = { OS: 'android' };
type Event = { available?: unknown; token?: unknown };

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockRequireNativeModule(name),
}));
jest.mock('react-native', () => ({ Platform: mockPlatform }));

const { getMobileNetworkRoute, subscribeMobileNetworkRoute }: typeof import('../networkRoute') = require('../networkRoute');

beforeEach(() => {
  mockPlatform.OS = 'android';
  mockRequireNativeModule.mockReset().mockReturnValue(null);
});

test('distinguishes a reachable route, no system route and an unavailable bridge', () => {
  const read = jest.fn().mockReturnValueOnce('172344384402').mockReturnValueOnce(null).mockImplementationOnce(() => {
    throw new Error('Network state unavailable');
  });
  mockRequireNativeModule.mockReturnValue({ getDefaultNetworkRoute: read });

  expect(getMobileNetworkRoute()).toBe('172344384402');
  expect(getMobileNetworkRoute()).toBeNull();
  expect(getMobileNetworkRoute()).toBeUndefined();
});

test('forwards valid Android route changes and unregisters the native observer', () => {
  const remove = jest.fn();
  const addListener = jest.fn((_event: string, _listener: (event: Event) => void) => ({ remove }));
  mockRequireNativeModule.mockReturnValue({ getDefaultNetworkRoute: jest.fn(), addListener });
  const onChange = jest.fn();
  const dispose = subscribeMobileNetworkRoute(onChange);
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
  expect(getMobileNetworkRoute()).toBeUndefined();
  subscribeMobileNetworkRoute(jest.fn())();
  expect(addListener).not.toHaveBeenCalled();

  mockRequireNativeModule.mockClear();
  mockPlatform.OS = 'ios';
  expect(getMobileNetworkRoute()).toBeUndefined();
  subscribeMobileNetworkRoute(jest.fn())();
  expect(mockRequireNativeModule).toHaveBeenCalledWith('MusterNetworkRoute');
  expect(addListener).not.toHaveBeenCalled();
});

test('iOS distinguishes startup, offline and a changed route without exposing interface details', () => {
  mockPlatform.OS = 'ios';
  const remove = jest.fn();
  const addListener = jest.fn((_event: string, _listener: (event: Event) => void) => ({ remove }));
  const read = jest.fn().mockReturnValueOnce('').mockReturnValueOnce(null).mockReturnValueOnce('3');
  mockRequireNativeModule.mockReturnValue({ getDefaultNetworkRoute: read, addListener });
  expect(getMobileNetworkRoute()).toBeUndefined();
  expect(getMobileNetworkRoute()).toBeNull();
  expect(getMobileNetworkRoute()).toBe('3');
  const changed = jest.fn();
  const dispose = subscribeMobileNetworkRoute(changed);
  addListener.mock.calls[0]![1]({ available: true, token: '4' });
  expect(changed).toHaveBeenCalledWith('4');
  dispose();
  expect(remove).toHaveBeenCalledTimes(1);
});
