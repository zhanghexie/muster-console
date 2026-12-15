import { applyMobileLanguage } from '../../i18n';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { AndroidRemoteNotificationsError, openAndroidRemoteNotificationSettings, startAndroidRemoteConnection,
  stopAndroidRemoteConnection } from '../../androidRemoteConnection';
import {
  addAndroidUpdateDownloadListener, addAndroidUpdateInstallListener, addAndroidUpdateProgressListener, checkAndroidUpdate,
  downloadAndroidUpdate, getAndroidUpdateStatus, requestAndroidUpdateInstall, setAndroidUpdateChannel, type AndroidUpdateStatus,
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
  addAndroidUpdateInstallListener: jest.fn(), addAndroidUpdateProgressListener: jest.fn(), addAndroidUpdateDownloadListener: jest.fn(),
  checkAndroidUpdate: jest.fn(), downloadAndroidUpdate: jest.fn(), getAndroidUpdateStatus: jest.fn(),
  requestAndroidUpdateInstall: jest.fn(), openAndroidUpdatePermissionSettings: jest.fn(), setAndroidUpdateChannel: jest.fn(),
}));

const release = { versionCode: 2, versionName: '0.1.2', sizeBytes: 1048576 };
const installed = { enabled: true, versionCode: 1, versionName: '0.1.1', available: null, downloaded: null };
const verificationFailure = 'Android 无法完成开发者验证，请检查网络。若重试仍失败，请联系发布方。';
const initialAppState = AppState.currentState;

beforeEach(() => {
  jest.resetAllMocks();
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  jest.mocked(addAndroidUpdateInstallListener).mockReturnValue(() => {});
  jest.mocked(addAndroidUpdateProgressListener).mockReturnValue(() => {});
  jest.mocked(addAndroidUpdateDownloadListener).mockReturnValue(() => {});
});

afterEach(() => {
  AppState.currentState = initialAppState;
  jest.restoreAllMocks();
  jest.useRealTimers();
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

test('switching update channels clears the previous offer and keeps the selected channel on reopening Settings', async () => {
  const stable = { ...installed, channel: 'stable', canSwitchChannel: true, available: release, downloaded: release } as const;
  const beta = { ...installed, channel: 'beta', canSwitchChannel: true } as const;
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce(stable).mockResolvedValue(beta);
  let switchToBeta!: (status: AndroidUpdateStatus) => void;
  jest.mocked(setAndroidUpdateChannel).mockImplementation(() => new Promise(resolve => { switchToBeta = resolve; }));
  const first = render(<AndroidUpdatePanel />);
  await screen.findByRole('button', { name: '安装更新' });
  expect(screen.getByRole('radio', { name: '正式版', checked: true })).toBeEnabled();
  fireEvent.press(screen.getByRole('radio', { name: 'Beta' }));
  expect(setAndroidUpdateChannel).toHaveBeenCalledWith('beta');
  expect(screen.getByRole('radio', { name: 'Beta' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '安装更新' })).toBeDisabled();

  await act(async () => switchToBeta(beta));
  expect(screen.getByRole('radio', { name: 'Beta', checked: true })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '安装更新' })).toBeNull();
  const [[progress]] = jest.mocked(addAndroidUpdateProgressListener).mock.calls;
  const [[terminal]] = jest.mocked(addAndroidUpdateDownloadListener).mock.calls;
  const [[installEvent]] = jest.mocked(addAndroidUpdateInstallListener).mock.calls;
  await act(async () => {
    progress({ versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 262_144 });
    terminal({ versionCode: release.versionCode, state: 'failed', message: '旧渠道的失败' });
    installEvent({ versionCode: release.versionCode, state: 'verification-failed' });
  });
  expect(screen.queryByText('正在下载 25%')).toBeNull();
  expect(screen.queryByText('旧渠道的失败')).toBeNull();
  expect(screen.queryByText(verificationFailure)).toBeNull();
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(1);

  first.unmount();
  render(<AndroidUpdatePanel />);
  expect(await screen.findByRole('radio', { name: 'Beta', checked: true })).toBeEnabled();
  expect(screen.getByRole('button', { name: '检查更新' })).toBeEnabled();
});

test('disables update channel selection during a native download', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue({ ...installed, channel: 'stable', canSwitchChannel: true, available: release,
    downloading: { versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 0 } });
  render(<AndroidUpdatePanel />);
  const beta = await screen.findByRole('radio', { name: 'Beta' });
  expect(beta).toBeDisabled();
  fireEvent.press(beta);
  expect(setAndroidUpdateChannel).not.toHaveBeenCalled();
});

test('waits for an Android install session before allowing a channel switch', async () => {
  const beta = { ...installed, channel: 'beta', canSwitchChannel: true, available: release, downloaded: release, installing: true } as const;
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue(beta);
  render(<AndroidUpdatePanel />);
  expect(await screen.findByRole('radio', { name: '正式版' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '安装更新' })).toBeEnabled();
  const [[installEvent]] = jest.mocked(addAndroidUpdateInstallListener).mock.calls;
  act(() => installEvent({ versionCode: release.versionCode, state: 'cancelled' }));
  expect(screen.getByRole('radio', { name: '正式版' })).toBeEnabled();
});

test('a Beta installation can wait in the stable channel for a newer release', async () => {
  const beta = { ...installed, versionName: '0.1.1-beta.1', channel: 'beta', canSwitchChannel: true } as const;
  const stable = { ...beta, channel: 'stable' } as const;
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce(beta).mockResolvedValue(stable);
  jest.mocked(setAndroidUpdateChannel).mockResolvedValue(stable);
  jest.mocked(checkAndroidUpdate).mockResolvedValue(null);
  render(<AndroidUpdatePanel />);
  fireEvent.press(await screen.findByRole('radio', { name: '正式版' }));
  await screen.findByRole('radio', { name: '正式版', checked: true });
  expect(screen.getByText('当前版本 0.1.1-beta.1')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '检查更新' }));
  expect(await screen.findByText('当前渠道暂无可安装的新版本。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '下载更新' })).toBeNull();
});

test('keeps a configured legacy update source usable without a channel picker', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue(installed);
  render(<AndroidUpdatePanel />);
  expect(await screen.findByRole('button', { name: '检查更新' })).toBeEnabled();
  expect(screen.queryByRole('radiogroup', { name: '更新渠道' })).toBeNull();
});

test('a transient first update status failure recovers without leaving Settings', async () => {
  jest.useFakeTimers();
  jest.mocked(getAndroidUpdateStatus).mockRejectedValueOnce(new Error('更新服务尚未启动。'))
    .mockResolvedValue({ ...installed, available: release });
  jest.mocked(checkAndroidUpdate).mockResolvedValue(release);
  render(<AndroidUpdatePanel />);
  await act(async () => { await Promise.resolve(); });
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });

  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(2);
  await act(async () => fireEvent.press(screen.getByRole('button', { name: '检查更新' })));
  expect(checkAndroidUpdate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: '下载更新' })).toBeEnabled();
});

test('update status stops automatic retry and recovers only once on the next foreground transition', async () => {
  jest.useFakeTimers();
  let change!: (state: AppStateStatus) => void;
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, onChange) => {
    change = onChange;
    return { remove };
  });
  let resolveStatus!: (value: AndroidUpdateStatus) => void;
  jest.mocked(getAndroidUpdateStatus).mockRejectedValueOnce(new Error('更新服务尚未启动。'))
    .mockRejectedValueOnce(new Error('更新服务尚未启动。'))
    .mockImplementation(() => new Promise(resolve => { resolveStatus = resolve; }));
  const mounted = render(<AndroidUpdatePanel />);
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(2);

  act(() => {
    change('active');
    change('background');
    change('active');
    change('active');
    change('background');
    change('active');
  });
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(3);
  await act(async () => resolveStatus({ ...installed, enabled: false }));
  expect(screen.queryByRole('button', { name: '检查更新' })).toBeNull();
  act(() => {
    change('background');
    change('active');
  });
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(3);
  mounted.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
});

test('leaving Settings cancels an already scheduled status retry', async () => {
  jest.useFakeTimers();
  const schedule = jest.spyOn(globalThis, 'setTimeout');
  const cancel = jest.spyOn(globalThis, 'clearTimeout');
  jest.mocked(getAndroidUpdateStatus).mockRejectedValueOnce(new Error('更新服务尚未启动。'));
  const mounted = render(<AndroidUpdatePanel />);
  await act(async () => { await Promise.resolve(); });
  const retry = schedule.mock.calls.findIndex(([, delay]) => delay === 500);
  expect(retry).toBeGreaterThanOrEqual(0);
  mounted.unmount();
  expect(cancel).toHaveBeenCalledWith(schedule.mock.results[retry]?.value);
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(1);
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

test('shows the planned delta transfer separately from APK size and switches back on full fallback', async () => {
  const available = { ...release, hasBlockMap: true, sizeBytes: 149 * 1_048_576 };
  const delta = { versionCode: available.versionCode, sizeBytes: 18 * 1_048_576, receivedBytes: 9 * 1_048_576 };
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce({ ...installed, available })
    .mockResolvedValueOnce({ ...installed, available, downloading: delta });
  const first = render(<AndroidUpdatePanel />);
  expect(await screen.findByText('新版本 0.1.2 · 完整包 149 MB')).toBeTruthy();
  expect(screen.getByText('优先增量下载，无法增量更新时会下载完整包。')).toBeTruthy();
  first.unmount();
  render(<AndroidUpdatePanel />);
  expect(await screen.findByText('增量下载 50% · 共 18 MB')).toBeTruthy();
  const [progress] = jest.mocked(addAndroidUpdateProgressListener).mock.calls.at(-1)!;
  act(() => progress({ versionCode: available.versionCode, sizeBytes: available.sizeBytes, receivedBytes: available.sizeBytes / 4 }));
  expect(screen.getByText('正在下载完整包 25%')).toBeTruthy();
  expect(screen.queryByText(/增量下载/)).toBeNull();
  expect(screen.getByRole('button', { name: '下载更新' })).toBeDisabled();
});

test('reopened settings follows active native progress and reconciles completion only once', async () => {
  const nativeProgress = (fraction: number) => ({
    versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: Math.round(release.sizeBytes * fraction),
  });
  jest.mocked(getAndroidUpdateStatus)
    .mockResolvedValueOnce({ ...installed, available: release })
    .mockResolvedValueOnce({ ...installed, available: release, downloading: nativeProgress(0.25) })
    .mockResolvedValue({ ...installed, available: release, downloaded: release });
  let finishOriginal!: (value: typeof release) => void;
  jest.mocked(downloadAndroidUpdate).mockImplementation(() => new Promise(resolve => { finishOriginal = resolve; }));
  const first = render(<AndroidUpdatePanel />);
  fireEvent.press(await screen.findByRole('button', { name: '下载更新' }));
  first.unmount();

  render(<AndroidUpdatePanel />);
  expect(await screen.findByText('正在下载 25%')).toBeTruthy();
  expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下载更新' })).toBeDisabled();
  const [progress] = jest.mocked(addAndroidUpdateProgressListener).mock.calls.at(-1)!;
  const [terminal] = jest.mocked(addAndroidUpdateDownloadListener).mock.calls.at(-1)!;
  act(() => progress({ ...nativeProgress(0.9), versionCode: release.versionCode + 1 }));
  expect(screen.getByText('正在下载 25%')).toBeTruthy();
  act(() => progress(nativeProgress(0.5)));
  expect(screen.getByText('正在下载 50%')).toBeTruthy();

  await act(async () => {
    terminal({ versionCode: release.versionCode, state: 'completed' });
    terminal({ versionCode: release.versionCode, state: 'completed' });
    finishOriginal(release);
  });
  expect(await screen.findByRole('button', { name: '安装更新' })).toBeEnabled();
  expect(screen.getByText('下载和签名校验已完成。')).toBeTruthy();
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(3);
  act(() => progress(nativeProgress(0.75)));
  expect(screen.queryByText('正在下载 75%')).toBeNull();
  expect(requestAndroidUpdateInstall).not.toHaveBeenCalled();
});

test.each([
  ['an outstanding mount snapshot', false],
  ['an outstanding retry snapshot', true],
] as const)('a terminal native event wins over %s', async (_label, retried) => {
  let finishFirst!: (status: AndroidUpdateStatus) => void;
  const getStatus = jest.mocked(getAndroidUpdateStatus);
  if (retried) {
    jest.useFakeTimers();
    getStatus.mockRejectedValueOnce(new Error('更新服务尚未启动。'));
  }
  getStatus.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce({ ...installed, available: release, downloaded: release });
  render(<AndroidUpdatePanel />);
  if (retried) await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
  const [[terminal]] = jest.mocked(addAndroidUpdateDownloadListener).mock.calls;
  await act(async () => terminal({ versionCode: release.versionCode, state: 'completed' }));
  expect(await screen.findByRole('button', { name: '安装更新' })).toBeEnabled();
  await act(async () => finishFirst({ ...installed, available: release,
    downloading: { versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 0 } }));
  expect(screen.getByRole('button', { name: '安装更新' })).toBeEnabled();
  expect(screen.queryByText('正在下载 0%')).toBeNull();
});

test('matching progress can start an external download after the initial snapshot reported idle', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce({ ...installed, available: release });
  render(<AndroidUpdatePanel />);
  expect(await screen.findByRole('button', { name: '下载更新' })).toBeEnabled();
  const [[report]] = jest.mocked(addAndroidUpdateProgressListener).mock.calls;
  act(() => report({ versionCode: release.versionCode + 1, sizeBytes: release.sizeBytes, receivedBytes: 262_144 }));
  expect(screen.getByRole('button', { name: '检查更新' })).toBeEnabled();
  act(() => report({ versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 262_144 }));
  expect(screen.getByText('正在下载 25%')).toBeTruthy();
  expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下载更新' })).toBeDisabled();
});

test.each([
  ['an idle start snapshot', null, '正在下载 25%'],
  ['a native snapshot taken after a full restart', { versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 0 }, '正在下载 0%'],
] as const)('reconciles buffered progress with %s', async (_label, downloading, notice) => {
  let finish!: (status: AndroidUpdateStatus) => void;
  jest.mocked(getAndroidUpdateStatus).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<AndroidUpdatePanel />);
  const [[report]] = jest.mocked(addAndroidUpdateProgressListener).mock.calls;
  act(() => report({ versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: 262_144 }));
  await act(async () => finish({ ...installed, available: release, downloading }));
  expect(screen.getByText(notice)).toBeTruthy();
  expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
});

test.each([
  ['verified installation', { downloaded: release }, '安装更新'],
  ['recorded failure', { downloadFailure: { versionCode: release.versionCode, message: '更新下载已中断。' } }, '重试下载'],
] as const)('matching buffered progress cannot revive a download settled with %s', async (_label, settled, button) => {
  let finish!: (status: AndroidUpdateStatus) => void;
  jest.mocked(getAndroidUpdateStatus).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<AndroidUpdatePanel />);
  const [[report]] = jest.mocked(addAndroidUpdateProgressListener).mock.calls;
  const event = { versionCode: release.versionCode, sizeBytes: release.sizeBytes, receivedBytes: release.sizeBytes };
  act(() => report(event));
  await act(async () => finish({ ...installed, available: release, ...settled }));
  expect(screen.queryByText('正在下载 100%')).toBeNull();
  expect(screen.getByRole('button', { name: button })).toBeEnabled();
  if (button === '安装更新') {
    act(() => report(event));
    expect(screen.queryByText('正在下载 100%')).toBeNull();
    expect(screen.getByRole('button', { name: button })).toBeEnabled();
  }
});

test('a missed download failure is shown for its release and cleared when retry starts', async () => {
  const message = '更新下载已中断，请恢复网络后重试。';
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce({
    ...installed, available: release, downloadFailure: { versionCode: release.versionCode, message },
  });
  let finishRetry!: (value: typeof release) => void;
  jest.mocked(downloadAndroidUpdate).mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
  render(<AndroidUpdatePanel />);
  expect(await screen.findByText(message)).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '重试下载' }));
  expect(screen.queryByText(message)).toBeNull();
  const [[terminal]] = jest.mocked(addAndroidUpdateDownloadListener).mock.calls;
  act(() => terminal({ versionCode: release.versionCode, state: 'failed', message }));
  expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
  expect(screen.queryByText(message)).toBeNull();
  await act(async () => finishRetry(release));
  expect(screen.getByRole('button', { name: '安装更新' })).toBeEnabled();
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(1);
});

test('switching to a newer offer clears the older download failure and retry label', async () => {
  const next = { ...release, versionCode: 3, versionName: '0.1.3' };
  const downloadFailure = { versionCode: release.versionCode, message: '上一次下载失败。' };
  jest.mocked(getAndroidUpdateStatus).mockResolvedValueOnce({ ...installed, available: release, downloadFailure })
    .mockResolvedValueOnce({ ...installed, available: next, downloadFailure });
  jest.mocked(checkAndroidUpdate).mockResolvedValue(next);
  render(<AndroidUpdatePanel />);
  expect(await screen.findByText(downloadFailure.message)).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: '检查更新' }));
  expect(await screen.findByText('新版本 0.1.3 · 1 MB')).toBeTruthy();
  expect(screen.queryByText(downloadFailure.message)).toBeNull();
  expect(screen.getByRole('button', { name: '下载更新' })).toBeEnabled();
});

test('a developer verification failure keeps the verified package ready for another install attempt', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue({ ...installed, available: release, downloaded: release });
  jest.mocked(requestAndroidUpdateInstall).mockResolvedValue('requested');
  render(<AndroidUpdatePanel />);
  const install = await screen.findByRole('button', { name: '安装更新' });
  await act(async () => { fireEvent.press(install); });
  expect(requestAndroidUpdateInstall).toHaveBeenCalledWith(release.versionCode);
  const [[report]] = jest.mocked(addAndroidUpdateInstallListener).mock.calls;
  act(() => report({ state: 'verification-failed', versionCode: release.versionCode }));

  expect(screen.getByText(verificationFailure)).toBeTruthy();
  expect(screen.queryByText('已取消安装，可以稍后继续。')).toBeNull();
  expect(screen.getByRole('button', { name: '安装更新' })).toBeEnabled();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: '安装更新' })); });
  expect(requestAndroidUpdateInstall).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(verificationFailure)).toBeNull();
  expect(downloadAndroidUpdate).not.toHaveBeenCalled();

  act(() => report({ state: 'cancelled', versionCode: release.versionCode }));
  expect(screen.getByText('已取消安装，可以稍后继续。')).toBeTruthy();
  expect(screen.queryByText(verificationFailure)).toBeNull();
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
  act(() => report({ state: 'verification-failed', versionCode: release.versionCode }));
  expect(screen.queryByText(verificationFailure)).toBeNull();
  expect(getAndroidUpdateStatus).toHaveBeenCalledTimes(2);
  act(() => report({ state: 'confirmation-ready', versionCode: next.versionCode }));
  expect(screen.getByText('请点「安装更新」，打开 Android 安装确认。')).toBeTruthy();
});

test('changing languages in settings updates the mounted Android panel without restarting downloads', async () => {
  jest.mocked(getAndroidUpdateStatus).mockResolvedValue({
    ...installed, channel: 'stable', canSwitchChannel: true, available: release,
    downloadFailure: { versionCode: release.versionCode, message: '安装包校验失败，请重新下载。' },
  });
  render(<AndroidUpdatePanel />);
  expect(await screen.findByText('安装包校验失败，请重新下载。')).toBeOnTheScreen();
  try {
    act(() => applyMobileLanguage('en'));
    expect(screen.getByRole('radio', { name: 'Stable' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Retry download' })).toBeEnabled();
    expect(screen.getByText('Package verification failed. Download it again.')).toBeOnTheScreen();
    expect(downloadAndroidUpdate).not.toHaveBeenCalled();
  } finally { act(() => applyMobileLanguage('zh-CN')); }
});
