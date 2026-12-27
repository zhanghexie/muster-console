import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Alert, Linking, PermissionsAndroid, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useSystemHandoff } from '../../systemHandoff';
import { taskAlerts } from '../../taskAlerts';
import { TaskAlertSettings } from '../TaskAlertSettings';

const mockEvents = new Set<() => void>();
const mockAPI = {
  addListener: (_name: string, fn: () => void) => { mockEvents.add(fn); return { remove: () => mockEvents.delete(fn) }; },
  allowAlerts: jest.fn(), alertsAllowed: jest.fn(), postAlert: jest.fn(), clearAlert: jest.fn(), clearAlerts: jest.fn(),
  takeShare: jest.fn(), discardShare: jest.fn(async () => {}), takeAlert: jest.fn(),
};
const mockDraftFiles = jest.fn(() => []);
jest.mock('expo', () => ({ requireOptionalNativeModule: (name: string) => name === 'MusterHandoff' ? mockAPI : null }));
jest.mock('expo-secure-store', () => ({
  getItem: jest.fn(), getItemAsync: jest.fn(), setItemAsync: jest.fn(), setItem: jest.fn(),
}));
jest.mock('../../attachments', () => ({ draftFiles: () => mockDraftFiles() }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);

const platform = Platform.OS;
const systemVersion = Platform.Version;
const wake = () => mockEvents.forEach(fn => fn());

afterEach(() => {
  Platform.OS = platform;
  Object.defineProperty(Platform, 'Version', { configurable: true, value: systemVersion });
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('a cold tap and a share survive repeated native wake events, then clean up only the accepted draft', async () => {
  const token = 'e'.repeat(64);
  mockAPI.takeAlert.mockResolvedValueOnce(token);
  const first = { id: 'first', text: '待分享', files: [] };
  const second = { id: 'second', text: '下一次分享', files: [] };
  mockAPI.takeShare.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const { result, unmount } = renderHook(() => useSystemHandoff());
  await waitFor(() => expect(result.current.share).toEqual(first));
  expect(result.current.alert).toEqual({ token, expired: false });
  await act(async () => { wake(); wake(); });
  expect(mockAPI.takeShare).toHaveBeenCalledTimes(1);
  await act(async () => { result.current.consumeAlert(); result.current.consumeShare(); });
  expect(result.current.alert).toBeUndefined();
  expect(result.current.share).toEqual(second);
  expect(mockAPI.discardShare).toHaveBeenCalledWith('first');
  await act(async () => result.current.consumeShare());
  expect(mockAPI.discardShare).toHaveBeenLastCalledWith('second');
  unmount();
  expect(mockEvents.size).toBe(0);
});

test('a failed notification read still imports a pending share and describes the right recovery', async () => {
  mockAPI.takeAlert.mockRejectedValueOnce(new Error('lost tap'));
  mockAPI.takeShare.mockResolvedValueOnce({ id: 'independent', text: '待处理', files: [] });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { result } = renderHook(() => useSystemHandoff());
  await waitFor(() => expect(alert).toHaveBeenCalledWith('任务提醒', expect.stringContaining('看板')));
  expect(result.current.share?.text).toBe('待处理');
  await act(async () => result.current.consumeShare());
});

test('a malformed tap and a missing local file cannot open a conversation or populate a partial share', async () => {
  mockAPI.takeAlert.mockResolvedValueOnce('muster-mobile://pair/not-a-token');
  mockAPI.takeShare.mockResolvedValueOnce({ id: 'gone', text: '部分文字', files: [{}] });
  mockDraftFiles.mockImplementationOnce(() => { throw new Error('missing'); });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { result } = renderHook(() => useSystemHandoff());
  await waitFor(() => expect(alert).toHaveBeenCalledWith('无法接收分享', expect.any(String)));
  expect(mockAPI.discardShare).toHaveBeenCalledWith('gone');
  expect(result.current.share).toBeUndefined();
  expect(result.current.alert).toBeUndefined();
});

test('iOS permission denial offers Settings and turning notifications off clears delivered task alerts', async () => {
  Platform.OS = 'ios';
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
  mockAPI.allowAlerts.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<TaskAlertSettings />);
  expect(mockAPI.allowAlerts).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByTestId('task-alert-toggle')));
  expect(screen.getByText('请在系统设置中允许 Muster 发送通知。')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('打开通知设置'));
  expect(settings).toHaveBeenCalledTimes(1);
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByTestId('task-alert-toggle')));
  expect(screen.getByText('关闭任务提醒')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('task-alert-toggle')));
  expect(mockAPI.clearAlerts).toHaveBeenCalledTimes(1);
  expect(SecureStore.setItemAsync).toHaveBeenLastCalledWith(expect.any(String), 'off');
});

test('Android 13+ asks for notification access before enabling the localized channel', async () => {
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { configurable: true, value: 35 });
  await taskAlerts.refresh();
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
  const request = jest.spyOn(PermissionsAndroid, 'request')
    .mockResolvedValueOnce(PermissionsAndroid.RESULTS.DENIED).mockResolvedValueOnce(PermissionsAndroid.RESULTS.GRANTED);
  mockAPI.allowAlerts.mockResolvedValueOnce(true);
  render(<TaskAlertSettings />);
  await act(async () => fireEvent.press(screen.getByTestId('task-alert-toggle')));
  expect(request).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  expect(mockAPI.allowAlerts).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByTestId('task-alert-toggle')));
  expect(mockAPI.allowAlerts).toHaveBeenCalledWith('任务提醒');
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith(expect.any(String), 'on');
  await act(async () => taskAlerts.toggle());
});
