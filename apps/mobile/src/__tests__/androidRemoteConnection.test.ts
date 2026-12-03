const mockRequireNativeModule = jest.fn();
const mockRegisterHeadlessTask = jest.fn();
const mockCheckPermission = jest.fn();
const mockRequestPermission = jest.fn();
const mockPlatform = { OS: 'android', Version: 36 };
const mockAppState = { currentState: 'active' };
const notificationPermission = 'android.permission.POST_NOTIFICATIONS';

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockRequireNativeModule(name),
}));
jest.mock('react-native', () => ({
  AppRegistry: { registerHeadlessTask: (...args: unknown[]) => mockRegisterHeadlessTask(...args) },
  AppState: mockAppState,
  PermissionsAndroid: {
    check: (permission: string) => mockCheckPermission(permission),
    request: (permission: string) => mockRequestPermission(permission),
    PERMISSIONS: { POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS' },
    RESULTS: { GRANTED: 'granted' },
  },
  Platform: mockPlatform,
  TurboModuleRegistry: { get: () => null },
}));

type Bridge = typeof import('../androidRemoteConnection');
type NativeListener = (event: { running: boolean; runId: number; reason?: string }) => void;

function loadBridge(): Bridge {
  let bridge!: Bridge;
  jest.isolateModules(() => { bridge = require('../androidRemoteConnection') as Bridge; });
  return bridge;
}

function mockModule() {
  const remove = jest.fn();
  const module = {
    isRunning: jest.fn(() => false),
    notificationsAllowed: jest.fn(() => true),
    openNotificationSettings: jest.fn<Promise<void>, []>(async () => undefined),
    start: jest.fn<Promise<void>, []>(async () => undefined),
    stop: jest.fn(async () => undefined),
    headlessReady: jest.fn(async (_id: number) => true),
    addListener: jest.fn((_name: string, _listener: NativeListener) => ({ remove })),
  };
  mockRequireNativeModule.mockReturnValue(module);
  return { module, remove };
}

beforeEach(() => {
  mockPlatform.OS = 'android';
  mockPlatform.Version = 36;
  mockAppState.currentState = 'active';
  mockRequireNativeModule.mockReset().mockReturnValue(null);
  mockRegisterHeadlessTask.mockReset();
  mockCheckPermission.mockReset().mockResolvedValue(true);
  mockRequestPermission.mockReset().mockResolvedValue('granted');
});

test('starts only after a visible Android app has permission to post the stop notification', async () => {
  const { module } = mockModule();
  mockCheckPermission.mockResolvedValue(false);
  mockRequestPermission.mockResolvedValueOnce('denied');
  const { AndroidRemoteNotificationsError, startAndroidRemoteConnection } = loadBridge();

  mockAppState.currentState = 'background';
  await expect(startAndroidRemoteConnection()).rejects.toThrow('请返回 Muster');
  expect(mockCheckPermission).not.toHaveBeenCalled();

  mockAppState.currentState = 'active';
  await expect(startAndroidRemoteConnection()).rejects.toBeInstanceOf(AndroidRemoteNotificationsError);
  expect(mockRequestPermission).toHaveBeenCalledWith(notificationPermission);
  expect(module.start).not.toHaveBeenCalled();

  await startAndroidRemoteConnection();
  expect(mockCheckPermission).toHaveBeenCalledWith(notificationPermission);
  expect(module.start).toHaveBeenCalledTimes(1);
});

test('reports blocked notification channels as recoverable and keeps the service off', async () => {
  const { module } = mockModule();
  mockPlatform.Version = 32;
  module.notificationsAllowed.mockReturnValue(false);
  module.start.mockRejectedValueOnce(new Error('请在系统设置中允许 Muster 远程连接通知。'));
  const { AndroidRemoteNotificationsError, getAndroidRemoteConnectionStatus, startAndroidRemoteConnection } = loadBridge();

  await expect(startAndroidRemoteConnection()).rejects.toBeInstanceOf(AndroidRemoteNotificationsError);
  expect(mockCheckPermission).not.toHaveBeenCalled();
  expect(mockRequestPermission).not.toHaveBeenCalled();
  expect(await getAndroidRemoteConnectionStatus()).toEqual({ available: true, running: false, notificationsAllowed: false });
});

test('opens notification settings without restarting the service and makes a system failure actionable', async () => {
  const { module } = mockModule();
  const { openAndroidRemoteNotificationSettings } = loadBridge();

  await openAndroidRemoteNotificationSettings();
  expect(module.openNotificationSettings).toHaveBeenCalledTimes(1);
  expect(module.start).not.toHaveBeenCalled();
  module.openNotificationSettings.mockRejectedValueOnce(new Error('no activity'));
  await expect(openAndroidRemoteNotificationSettings()).rejects.toThrow('应用列表中打开 Muster 的通知设置');
});

test.each(['ios', 'android'])('handles an unavailable native bridge on %s', async (os) => {
  mockPlatform.OS = os;
  const bridge = loadBridge();
  bridge.registerAndroidRemoteHeadlessTask(jest.fn(), jest.fn());
  expect(await bridge.getAndroidRemoteConnectionStatus()).toEqual({ available: false, running: false });
  await expect(bridge.startAndroidRemoteConnection()).rejects.toThrow('此安装版本不支持');
  await expect(bridge.stopAndroidRemoteConnection()).resolves.toBeUndefined();
  bridge.subscribeAndroidRemoteConnection(jest.fn())();
  if (os === 'ios') {
    expect(mockRegisterHeadlessTask).not.toHaveBeenCalled();
    expect(mockRequireNativeModule).not.toHaveBeenCalled();
  }
});

test('reports the actual service status and tears down the native notification listener', async () => {
  const { module, remove } = mockModule();
  module.isRunning.mockReturnValueOnce(true);
  const bridge = loadBridge();
  const onStatus = jest.fn();
  const unsubscribe = bridge.subscribeAndroidRemoteConnection(onStatus);
  const [event, listen] = module.addListener.mock.calls[0]!;

  expect(event).toBe('onStatusChanged');
  expect(await bridge.getAndroidRemoteConnectionStatus()).toEqual({ available: true, running: true, notificationsAllowed: true });
  listen({ running: false, runId: 2, reason: 'notification' });
  expect(onStatus).toHaveBeenCalledWith({ running: false, reason: 'notification' });
  unsubscribe();
  await bridge.stopAndroidRemoteConnection();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(module.stop).toHaveBeenCalledTimes(1);
});

test('leaves an acknowledged native lease active and releases unrecognized tasks', async () => {
  const { module } = mockModule();
  module.headlessReady.mockResolvedValueOnce(false);
  const bridge = loadBridge();
  const prepare = jest.fn(async () => true);
  const activate = jest.fn(async () => true);
  expect(mockRegisterHeadlessTask).not.toHaveBeenCalled();
  bridge.registerAndroidRemoteHeadlessTask(prepare, activate);
  const [taskName, getTask] = mockRegisterHeadlessTask.mock.calls[0]!;
  const task: (data: { runId: unknown }) => Promise<void> = getTask();
  const released = jest.fn();

  expect(taskName).toBe('MusterRemoteConnection');
  await expect(task({ runId: 'invalid' })).resolves.toBeUndefined();
  expect(prepare).not.toHaveBeenCalled();
  expect(module.headlessReady).not.toHaveBeenCalled();
  await expect(task({ runId: 1 })).resolves.toBeUndefined();
  expect(activate).not.toHaveBeenCalled();
  void task({ runId: 3 }).then(released);
  await Promise.resolve();
  await Promise.resolve();
  expect(module.headlessReady.mock.calls).toEqual([[1], [3]]);
  expect(activate).toHaveBeenCalledTimes(1);
  expect(released).not.toHaveBeenCalled();
});

test('does not acknowledge or stop another run when startup finds no readable grant', async () => {
  const { module } = mockModule();
  const prepare = jest.fn<Promise<boolean>, []>().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('unreadable'));
  const activate = jest.fn();
  loadBridge().registerAndroidRemoteHeadlessTask(prepare, activate);
  const [, getTask] = mockRegisterHeadlessTask.mock.calls[0]!;
  const task = getTask();
  await expect(task({ runId: 4 })).resolves.toBeUndefined();
  await expect(task({ runId: 5 })).resolves.toBeUndefined();
  expect(module.headlessReady).not.toHaveBeenCalled();
  expect(module.stop).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
});
