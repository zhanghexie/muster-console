import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AndroidRemoteNotificationsError, openAndroidRemoteNotificationSettings, startAndroidRemoteConnection,
  stopAndroidRemoteConnection } from '../../androidRemoteConnection';
import {
  addAndroidUpdateInstallListener, checkAndroidUpdate, downloadAndroidUpdate, getAndroidUpdateStatus, requestAndroidUpdateInstall,
} from '../../update/androidUpdate';
import { AndroidRemoteSettings } from '../AndroidRemoteSettings';
import { AndroidUpdatePanel } from '../AndroidUpdatePanel';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../../androidRemoteConnection', () => ({
  AndroidRemoteNotificationsError: class extends Error {},
  openAndroidRemoteNotificationSettings: jest.fn(),
  startAndroidRemoteConnection: jest.fn(), stopAndroidRemoteConnection: jest.fn(),
}));
jest.mock('../../update/androidUpdate', () => ({
  addAndroidUpdateInstallListener: jest.fn(), addAndroidUpdateProgressListener: () => () => {},
  checkAndroidUpdate: jest.fn(), downloadAndroidUpdate: jest.fn(), getAndroidUpdateStatus: jest.fn(),
  requestAndroidUpdateInstall: jest.fn(), openAndroidUpdatePermissionSettings: jest.fn(),
}));

const release = { versionCode: 2, versionName: '0.1.2', sizeBytes: 1048576 };
const installed = { enabled: true, versionCode: 1, versionName: '0.1.1', available: null, downloaded: null };

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(addAndroidUpdateInstallListener).mockReturnValue(() => {});
});

test('Android background connection only starts on explicit action and can be stopped', async () => {
  const mounted = render(<AndroidRemoteSettings status={{ available: true, running: false }} paired />);
  expect(startAndroidRemoteConnection).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('button', { name: '开启锁屏连接' }));
  await waitFor(() => expect(startAndroidRemoteConnection).toHaveBeenCalledTimes(1));
  mounted.rerender(<AndroidRemoteSettings status={{ available: true, running: true }} paired />);
  fireEvent.press(screen.getByRole('button', { name: '停止保持连接' }));
  await waitFor(() => expect(stopAndroidRemoteConnection).toHaveBeenCalledTimes(1));
});

test('offers a route to notification settings when Android denies the lock-screen connection', async () => {
  jest.mocked(startAndroidRemoteConnection).mockRejectedValueOnce(new AndroidRemoteNotificationsError('请允许通知。'));
  jest.mocked(openAndroidRemoteNotificationSettings).mockResolvedValue(undefined);
  const mounted = render(<AndroidRemoteSettings status={{ available: true, running: false, notificationsAllowed: false }} paired />);
  fireEvent.press(screen.getByRole('button', { name: '开启锁屏连接' }));
  await screen.findByText('请允许通知。');
  fireEvent.press(screen.getByRole('button', { name: '打开通知设置' }));
  await waitFor(() => expect(openAndroidRemoteNotificationSettings).toHaveBeenCalledTimes(1));
  expect(startAndroidRemoteConnection).toHaveBeenCalledTimes(1);
  mounted.rerender(<AndroidRemoteSettings status={{ available: true, running: false, notificationsAllowed: true }} paired />);
  expect(screen.queryByRole('button', { name: '打开通知设置' })).toBeNull();
  expect(screen.queryByText('请允许通知。')).toBeNull();
});

test('a running connection can be stopped inside Muster after the system hides its notification', async () => {
  render(<AndroidRemoteSettings status={{ available: true, running: true, notificationsAllowed: false }} paired />);
  expect(screen.getByText('远程连接仍在运行。系统通知已关闭，可以在这里停止。')).toBeTruthy();
  expect(screen.getByRole('button', { name: '打开通知设置' })).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '停止保持连接' }));
  await waitFor(() => expect(stopAndroidRemoteConnection).toHaveBeenCalledTimes(1));
});

test('a successful retry clears the previous Settings launch failure', async () => {
  jest.mocked(openAndroidRemoteNotificationSettings).mockRejectedValueOnce(new Error('系统设置暂时打不开。'))
    .mockResolvedValueOnce(undefined);
  render(<AndroidRemoteSettings status={{ available: true, running: true, notificationsAllowed: false }} paired />);
  fireEvent.press(screen.getByRole('button', { name: '打开通知设置' }));
  await screen.findByText('系统设置暂时打不开。');
  fireEvent.press(screen.getByRole('button', { name: '打开通知设置' }));
  await waitFor(() => expect(screen.queryByText('系统设置暂时打不开。')).toBeNull());
});

test('updates require a separate install action after the verified download', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce(installed)
    .mockResolvedValue({ ...installed, available: release });
  jest.mocked(checkAndroidUpdate).mockResolvedValue(release);
  jest.mocked(downloadAndroidUpdate).mockResolvedValue(release);
  jest.mocked(requestAndroidUpdateInstall).mockResolvedValue('permission-required');
  render(<AndroidUpdatePanel />);
  fireEvent.press(await screen.findByRole('button', { name: '检查更新' }));
  fireEvent.press(await screen.findByRole('button', { name: '下载更新' }));
  expect(requestAndroidUpdateInstall).not.toHaveBeenCalled();
  fireEvent.press(await screen.findByRole('button', { name: '安装更新' }));
  expect(await screen.findByRole('button', { name: '打开安装权限设置' })).toBeTruthy();
  expect(requestAndroidUpdateInstall).toHaveBeenCalledWith(release.versionCode);
});

test('recovers to downloading on the same settings page when the native verifier clears an invalid saved APK', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce({ ...installed, downloaded: release })
    .mockResolvedValue({ ...installed, available: release });
  jest.mocked(requestAndroidUpdateInstall).mockRejectedValue(new Error('安装包校验失败，请重新下载。'));
  render(<AndroidUpdatePanel />);
  fireEvent.press(await screen.findByRole('button', { name: '安装更新' }));
  expect(await screen.findByText('安装包校验失败，请重新下载。')).toBeTruthy();
  expect(await screen.findByRole('button', { name: '下载更新' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '安装更新' })).toBeNull();
});

test('reopened settings can retry a checked release after an interrupted download and failed offline check', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue({ ...installed, available: release });
  jest.mocked(checkAndroidUpdate).mockRejectedValue(new Error('当前网络不可用。'));
  jest.mocked(downloadAndroidUpdate).mockRejectedValueOnce(new Error('更新下载已中断。')).mockResolvedValue(release);
  const first = render(<AndroidUpdatePanel />);
  fireEvent.press(await screen.findByRole('button', { name: '下载更新' }));
  expect(await screen.findByText('更新下载已中断。')).toBeTruthy();
  first.unmount();
  render(<AndroidUpdatePanel />);
  expect(await screen.findByText('新版本 0.1.2 · 1 MB')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '检查更新' }));
  expect(await screen.findByText('当前网络不可用。')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '下载更新' }));
  expect(await screen.findByRole('button', { name: '安装更新' })).toBeTruthy();
  expect(jest.mocked(downloadAndroidUpdate).mock.calls).toEqual([[release.versionCode], [release.versionCode]]);
  expect(requestAndroidUpdateInstall).not.toHaveBeenCalled();
});

test('an older Android installation callback cannot display a notice for the new update', async () => {
  const next = { ...release, versionCode: 3, versionName: '0.1.3' };
  jest.mocked(getAndroidUpdateStatus)
    .mockResolvedValueOnce({ ...installed, available: release, downloaded: release })
    .mockResolvedValue({ ...installed, available: next });
  jest.mocked(checkAndroidUpdate).mockResolvedValue(next);
  render(<AndroidUpdatePanel />);
  await screen.findByRole('button', { name: '安装更新' });
  const [[report]] = jest.mocked(addAndroidUpdateInstallListener).mock.calls;
  fireEvent.press(screen.getByRole('button', { name: '检查更新' }));
  expect(await screen.findByText('新版本 0.1.3 · 1 MB')).toBeTruthy();

  act(() => report({ state: 'cancelled', versionCode: release.versionCode }));
  expect(screen.queryByText('已取消安装，可以稍后继续。')).toBeNull();
  act(() => report({ state: 'failed', versionCode: release.versionCode }));
  expect(screen.queryByText('Android 未能安装更新，请重新检查。')).toBeNull();
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(2);
  act(() => report({ state: 'confirmation-ready', versionCode: next.versionCode }));
  expect(screen.getByText('请点「安装更新」，打开 Android 安装确认。')).toBeTruthy();
});
