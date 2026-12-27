import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { androidMessage } from '../androidMessages';
import { t } from '../i18n';

export interface AndroidUpdateRelease {
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  hasBlockMap?: boolean;
}

export type AndroidUpdateChannel = 'stable' | 'beta';

export interface AndroidUpdateStatus {
  enabled: boolean;
  versionCode: number;
  versionName: string;
  available: AndroidUpdateRelease | null;
  downloaded: AndroidUpdateRelease | null;
  downloading?: AndroidUpdateProgress | null;
  downloadFailure?: { versionCode: number; message: string } | null;
  channel?: AndroidUpdateChannel;
  canSwitchChannel?: boolean;
  installing?: boolean;
}

export interface AndroidUpdateProgress {
  versionCode: number;
  receivedBytes: number;
  /** Planned transfer size during a delta, full APK size otherwise. */
  sizeBytes: number;
}

export interface AndroidUpdateDownloadEvent {
  versionCode: number;
  state: 'completed' | 'failed';
  message?: string;
}

export type AndroidUpdateInstallResult = 'requested' | 'permission-required';

export interface AndroidUpdateInstallEvent {
  versionCode: number;
  state: 'confirmation-ready' | 'confirmation-opened' | 'cancelled' | 'verification-failed' | 'failed' | 'installed';
}

type UpdateEvents = {
  onDownloadProgress: (event: AndroidUpdateProgress) => void;
  onDownloadStatus: (event: AndroidUpdateDownloadEvent) => void;
  onInstallStatus: (event: AndroidUpdateInstallEvent) => void;
};

interface UpdateModule {
  addListener<K extends keyof UpdateEvents>(event: K, listener: UpdateEvents[K]): { remove(): void };
  getStatus(): Promise<AndroidUpdateStatus>;
  setChannel?(channel: AndroidUpdateChannel): Promise<AndroidUpdateStatus>;
  check(): Promise<AndroidUpdateRelease | null>;
  download(versionCode: number): Promise<AndroidUpdateRelease>;
  install(versionCode: number): Promise<AndroidUpdateInstallResult>;
  openPermissionSettings(): Promise<void>;
}

const disabled: AndroidUpdateStatus = { enabled: false, versionCode: 0, versionName: '', available: null, downloaded: null };

function optionalUpdater(): UpdateModule | null {
  return Platform.OS === 'android' ? requireOptionalNativeModule<UpdateModule>('MusterAndroidUpdater') : null;
}

function updater(): UpdateModule {
  const module = optionalUpdater();
  if (!module) throw new Error(t('此安装渠道不提供应用内更新。'));
  return module;
}

function validVersionCode(versionCode: number): number {
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
    throw new Error(t('更新版本号无效。'));
  }
  return versionCode;
}

async function nativeRequest<T>(request: Promise<T>, fallback: string): Promise<T> {
  try {
    return await request;
  } catch (failure) {
    if (failure instanceof Error && 'code' in failure && failure.code === 'ERR_UPDATE_REJECTED') {
      // Expo attaches a function name before the updater's display message.
      const message = failure.message.split('\n→ Caused by: ').at(-1);
      if (message) throw new Error(androidMessage(message));
    }
    throw new Error(fallback);
  }
}

export async function getAndroidUpdateStatus(): Promise<AndroidUpdateStatus> {
  return optionalUpdater()?.getStatus() ?? disabled;
}

export async function setAndroidUpdateChannel(channel: AndroidUpdateChannel): Promise<AndroidUpdateStatus> {
  const module = updater();
  if (!module.setChannel) throw new Error(t('此安装渠道不提供更新渠道切换。'));
  return nativeRequest(module.setChannel(channel), t('无法切换更新渠道，请稍后再试。'));
}

export async function checkAndroidUpdate(): Promise<AndroidUpdateRelease | null> {
  const module = optionalUpdater();
  return module ? nativeRequest(module.check(), t('无法检查更新，请稍后重试。')) : null;
}

export async function downloadAndroidUpdate(versionCode: number): Promise<AndroidUpdateRelease> {
  return nativeRequest(updater().download(validVersionCode(versionCode)), t('无法下载更新，请稍后重试。'));
}

export async function requestAndroidUpdateInstall(versionCode: number): Promise<AndroidUpdateInstallResult> {
  return nativeRequest(updater().install(validVersionCode(versionCode)), t('无法打开 Android 安装确认，请重试。'));
}

export async function openAndroidUpdatePermissionSettings(): Promise<void> {
  return nativeRequest(updater().openPermissionSettings(), t('无法打开 Android 安装权限设置。'));
}

export function addAndroidUpdateProgressListener(listener: UpdateEvents['onDownloadProgress']): () => void {
  const subscription = optionalUpdater()?.addListener('onDownloadProgress', listener);
  return () => subscription?.remove();
}

export function addAndroidUpdateDownloadListener(listener: UpdateEvents['onDownloadStatus']): () => void {
  const subscription = optionalUpdater()?.addListener('onDownloadStatus', listener);
  return () => subscription?.remove();
}

export function addAndroidUpdateInstallListener(listener: UpdateEvents['onInstallStatus']): () => void {
  const subscription = optionalUpdater()?.addListener('onInstallStatus', listener);
  return () => subscription?.remove();
}
