import { Platform } from 'react-native';
import { applyMobileLanguage } from '../i18n';
import {
  addAndroidUpdateDownloadListener,
  addAndroidUpdateInstallListener,
  addAndroidUpdateProgressListener,
  checkAndroidUpdate,
  downloadAndroidUpdate,
  getAndroidUpdateStatus,
  requestAndroidUpdateInstall,
  setAndroidUpdateChannel,
} from './androidUpdate';

const mockRequire = jest.fn();
jest.mock('expo', () => ({ requireOptionalNativeModule: (...args: unknown[]) => mockRequire(...args) }));

afterEach(() => {
  jest.restoreAllMocks();
  mockRequire.mockReset();
});

test('keeps the updater disabled without an Android distribution module', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  expect(await getAndroidUpdateStatus()).toMatchObject({ enabled: false, downloaded: null });
  expect(await checkAndroidUpdate()).toBeNull();
  expect(mockRequire).not.toHaveBeenCalled();
  jest.replaceProperty(Platform, 'OS', 'android');
  mockRequire.mockReturnValue(null);
  expect(await getAndroidUpdateStatus()).toMatchObject({ enabled: false });
});

test('installs only the offered version through the permission-aware native bridge', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const available = { versionCode: 22, versionName: '0.2.2', sizeBytes: 24_000_000 };
  const module = { check: jest.fn(async () => available), download: jest.fn(async () => available), install: jest.fn(async () => 'permission-required') };
  mockRequire.mockReturnValue(module);
  expect(await checkAndroidUpdate()).toEqual(available);
  expect(await downloadAndroidUpdate(22)).toEqual(available);
  expect(await requestAndroidUpdateInstall(22)).toBe('permission-required');
  await expect(requestAndroidUpdateInstall(-1)).rejects.toThrow('更新版本号无效');
  expect(module.install).toHaveBeenCalledTimes(1);
  expect(module.install).toHaveBeenCalledWith(22);
});

test('uses the selected update channel snapshot from native and reports rejected changes', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const status = { enabled: true, versionCode: 1, versionName: '0.1.0', available: null, downloaded: null, channel: 'beta', canSwitchChannel: true };
  const setChannel = jest.fn().mockResolvedValueOnce(status).mockRejectedValueOnce(Object.assign(new Error(
    "Call to function 'MusterAndroidUpdater.setChannel' has been rejected.\n→ Caused by: 更新进行中，请稍后切换。",
  ), { code: 'ERR_UPDATE_REJECTED' }));
  mockRequire.mockReturnValue({ setChannel });
  expect(await setAndroidUpdateChannel('beta')).toEqual(status);
  expect(setChannel).toHaveBeenCalledWith('beta');
  await expect(setAndroidUpdateChannel('stable')).rejects.toMatchObject({ message: '更新进行中，请稍后切换。' });
  mockRequire.mockReturnValue({});
  await expect(setAndroidUpdateChannel('stable')).rejects.toThrow('此安装渠道不提供更新渠道切换。');
});

test('shows a single localized rejection and keeps unexpected native diagnostics out of the UI', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const diagnostic = "Call to function 'MusterAndroidUpdater.download' has been rejected.";
  const rejected = Object.assign(new Error(`${diagnostic}\n→ Caused by: 安装包校验失败，请重新下载。`), {
    code: 'ERR_UPDATE_REJECTED',
  });
  const download = jest.fn()
    .mockRejectedValueOnce(rejected)
    .mockRejectedValueOnce(new Error(diagnostic));
  mockRequire.mockReturnValue({ download });

  await expect(downloadAndroidUpdate(22)).rejects.toMatchObject({ message: '安装包校验失败，请重新下载。' });
  await expect(downloadAndroidUpdate(22)).rejects.toMatchObject({ message: '无法下载更新，请稍后重试。' });
});

test('removes native progress, terminal download and installer listeners when the UI unsubscribes', () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const remove = jest.fn();
  const addListener = jest.fn(() => ({ remove }));
  mockRequire.mockReturnValue({ addListener });
  const onProgress = jest.fn();
  const onInstall = jest.fn();
  const onDownload = jest.fn();
  addAndroidUpdateProgressListener(onProgress)();
  addAndroidUpdateDownloadListener(onDownload)();
  addAndroidUpdateInstallListener(onInstall)();
  expect(addListener.mock.calls).toEqual([['onDownloadProgress', onProgress], ['onDownloadStatus', onDownload], ['onInstallStatus', onInstall]]);
  expect(remove).toHaveBeenCalledTimes(3);
});

test('English Android update errors preserve unrelated bridge diagnostics as a safe fallback', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const download = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error('Update rejected\n→ Caused by: 安装包校验失败，请重新下载。'), {
      code: 'ERR_UPDATE_REJECTED',
    }))
    .mockRejectedValueOnce(new Error('Internal platform details'));
  mockRequire.mockReturnValue({ download });
  applyMobileLanguage('en');
  try {
    await expect(downloadAndroidUpdate(22)).rejects.toThrow('Package verification failed. Download it again.');
    await expect(downloadAndroidUpdate(22)).rejects.toThrow('Couldn’t download the update. Try again later.');
  } finally { applyMobileLanguage('zh-CN'); }
});
