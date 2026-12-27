import { act, render } from '@testing-library/react-native';
import { AppRegistry, AppState, Linking, Platform } from 'react-native';
import type { MobileDevice, MobileModel } from '../model';

const mockSnapshots = new Set<() => void>();
const mockStart = jest.fn<Promise<void>, []>();
const mockForeground = jest.fn();
const mockKeepConnected = jest.fn();
const mockNetwork = jest.fn();
const mockReadRoute = jest.fn<string | null, []>();
const mockRoute = jest.fn<() => void, [listener: (route: string | null) => void]>();
const mockNativeModule = jest.fn();
let mockModel: Pick<MobileModel, 'ready' | 'devices'> = { ready: false, devices: [] };

jest.mock('../controller', () => ({ MobileController: class {
  readonly start = mockStart;
  readonly setForeground = mockForeground;
  readonly setKeepConnected = mockKeepConnected;
  readonly updateNetworkRoute = mockNetwork;
  readonly getSnapshot = () => mockModel;
  readonly subscribe = (listener: () => void) => {
    mockSnapshots.add(listener);
    return () => { mockSnapshots.delete(listener); };
  };
} }));
jest.mock('../networkRoute', () => ({ getMobileNetworkRoute: mockReadRoute, subscribeMobileNetworkRoute: mockRoute }));
jest.mock('expo', () => ({ requireOptionalNativeModule: (...args: unknown[]) => mockNativeModule(...args) }));
jest.mock('../ui/MobileRoot', () => ({ MobileRoot: () => null }));
jest.mock('../attachments', () => ({ draftFiles: jest.fn() }));
jest.mock('../ui/TaskAlertSettings', () => ({ TaskAlertSettings: () => null }));
jest.mock('../ui/AndroidUpdatePanel', () => ({ AndroidUpdatePanel: () => null }));

test('a cold headless task shares the restored controller with the UI and honors native stop and revocation', async () => {
  const state = AppState as { currentState: typeof AppState.currentState | null };
  const originalState = state.currentState;
  state.currentState = null;
  jest.replaceProperty(Platform, 'OS', 'android');
  const register = jest.spyOn(AppRegistry, 'registerHeadlessTask').mockImplementation(() => {});
  const removeAppState = jest.fn();
  const appState = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: removeAppState });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  mockReadRoute.mockReturnValue('wifi');
  const removeRoute = jest.fn();
  mockRoute.mockReturnValue(removeRoute);
  const removeRemote = jest.fn();
  let nativeRunning = false;
  let report!: (event: { running: boolean; runId: number }) => void;
  const listen = jest.fn((_event: string, callback: typeof report) => {
    report = callback;
    return { remove: removeRemote };
  });
  const headlessReady = jest.fn(async () => { nativeRunning = true; return true; });
  const stop = jest.fn(async () => {
    nativeRunning = false;
    report({ running: false, runId: 20 });
  });
  const isRunning = jest.fn(() => nativeRunning);
  const notificationsAllowed = jest.fn(() => true);
  mockNativeModule.mockImplementation(name => name === 'MusterRemoteConnection'
    ? { headlessReady, stop, addListener: listen, isRunning, notificationsAllowed } : null);

  let restore!: () => void;
  mockStart.mockReturnValue(new Promise<void>(resolve => { restore = resolve; }));
  try {
    const App = require('../../App').default;
    expect(register).toHaveBeenCalledTimes(1);
    const [name, getTask] = register.mock.calls[0]!;
    expect(name).toBe('MusterRemoteConnection');
    const complete = jest.fn();
    void getTask()({ runId: 20 }).then(complete);
    await Promise.resolve();
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(headlessReady).not.toHaveBeenCalled();
    expect(mockKeepConnected).not.toHaveBeenCalled();

    const first = { id: 'a'.repeat(32), state: 'offline' } as MobileDevice;
    mockModel = { ready: true, devices: [first] };
    await act(async () => restore());
    expect(headlessReady).toHaveBeenCalledWith(20);
    expect(mockKeepConnected).toHaveBeenCalledWith(true, true);
    expect(mockForeground).not.toHaveBeenCalledWith(true);
    expect(complete).not.toHaveBeenCalled();

    state.currentState = 'active';
    const app = render(<App />);
    await act(async () => {});
    expect(mockForeground).toHaveBeenLastCalledWith(true);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockRoute).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(appState).toHaveBeenCalledTimes(1);
    app.unmount();
    expect(mockForeground).toHaveBeenLastCalledWith(false);
    expect(removeRoute).not.toHaveBeenCalled();
    expect(removeRemote).not.toHaveBeenCalled();

    mockReadRoute.mockReturnValue('cellular');
    const [[routeChanged]] = mockRoute.mock.calls;
    routeChanged('cellular');
    expect(mockNetwork).toHaveBeenLastCalledWith('cellular');
    mockModel = { ready: true, devices: [{ ...first, state: 'revoked' }] };
    await act(async () => { for (const listener of mockSnapshots) listener(); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mockKeepConnected).toHaveBeenLastCalledWith(false);
    expect(removeRoute).toHaveBeenCalledTimes(1);
    expect(removeRemote).toHaveBeenCalledTimes(1);
    expect(removeAppState).toHaveBeenCalledTimes(1);

    mockModel = { ready: true, devices: [first] };
    const priorLeaseCalls = mockKeepConnected.mock.calls.length;
    // Android accepted the new run but processed Stop before the result reached JS.
    headlessReady.mockResolvedValueOnce(true);
    const releaseStopped = jest.fn();
    await act(async () => { void getTask()({ runId: 21 }).then(releaseStopped); });
    expect(headlessReady).toHaveBeenLastCalledWith(21);
    expect(releaseStopped).toHaveBeenCalledTimes(1);
    expect(mockKeepConnected.mock.calls.slice(priorLeaseCalls)).toEqual([[false]]);
    expect(removeRemote).toHaveBeenCalledTimes(2);
    expect(mockStart).toHaveBeenCalledTimes(1);

    const releaseUnreadableStatus = jest.fn();
    isRunning.mockImplementationOnce(() => { throw new Error('native status unreadable'); });
    await act(async () => { void getTask()({ runId: 22 }).then(releaseUnreadableStatus); });
    expect(headlessReady).toHaveBeenLastCalledWith(22);
    expect(releaseUnreadableStatus).toHaveBeenCalledTimes(1);
    expect(mockKeepConnected.mock.calls.slice(priorLeaseCalls)).toEqual([[false]]);
    expect(removeRemote).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenCalledTimes(1);

    const releaseSupersededStatus = jest.fn();
    notificationsAllowed.mockImplementationOnce(() => {
      nativeRunning = false;
      report({ running: false, runId: 23 });
      return true;
    });
    await act(async () => { void getTask()({ runId: 23 }).then(releaseSupersededStatus); });
    expect(releaseSupersededStatus).toHaveBeenCalledTimes(1);
    expect(mockKeepConnected.mock.calls.slice(priorLeaseCalls)).toEqual([[false], [false]]);

    mockModel = { ready: true, devices: [{ ...first, state: 'revoked' }] };
    await expect(getTask()({ runId: 24 })).resolves.toBeUndefined();
    expect(headlessReady).toHaveBeenLastCalledWith(23);
    expect(listen).toHaveBeenCalledTimes(4);
  } finally {
    state.currentState = originalState;
    jest.restoreAllMocks();
  }
});
