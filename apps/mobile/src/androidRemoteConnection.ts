import { requireOptionalNativeModule } from 'expo';
import { AppRegistry, AppState, PermissionsAndroid, Platform } from 'react-native';
import { t } from './i18n';

export interface AndroidRemoteConnectionStatus {
  available: boolean;
  running: boolean;
  notificationsAllowed?: boolean;
}

export class AndroidRemoteNotificationsError extends Error {}

export interface AndroidRemoteConnectionEvent {
  running: boolean;
  reason?: 'notification' | 'app' | 'system' | 'error';
}

type NativeEvent = AndroidRemoteConnectionEvent & { runId: number };
interface ConnectionModule {
  isRunning(): boolean;
  notificationsAllowed(): boolean | null;
  openNotificationSettings(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  headlessReady(runId: number): Promise<boolean>;
  addListener(event: 'onStatusChanged', listener: (state: NativeEvent) => void): { remove(): void };
}

const MODULE = 'MusterRemoteConnection';
const STATUS_EVENT = 'onStatusChanged';

function nativeConnection(): ConnectionModule | null {
  return Platform.OS === 'android' ? requireOptionalNativeModule<ConnectionModule>(MODULE) : null;
}

export function registerAndroidRemoteHeadlessTask(prepare: () => Promise<boolean>, activate: () => Promise<boolean>): void {
  if (Platform.OS !== 'android') return;
  AppRegistry.registerHeadlessTask(MODULE, () => async data => {
    const module = nativeConnection();
    if (!module || !Number.isSafeInteger(data?.runId) || data.runId < 1) return;
    try {
      if (!await prepare() || !await module.headlessReady(data.runId)) return;
      if (!await activate()) return;
    } catch { return; }
    // After acknowledgement the native service owns this task's lifetime and
    // calls HeadlessJsTaskContext.finishTask when its foreground work ends.
    await new Promise<void>(() => {});
  });
}

export async function getAndroidRemoteConnectionStatus(): Promise<AndroidRemoteConnectionStatus> {
  const module = nativeConnection();
  if (!module) return { available: false, running: false };
  return { available: true, running: module.isRunning(), notificationsAllowed: module.notificationsAllowed() ?? undefined };
}

export async function startAndroidRemoteConnection(): Promise<void> {
  const module = nativeConnection();
  if (!module) throw new Error(t('此安装版本不支持 Android 锁屏连接。'));
  if (AppState.currentState !== 'active') throw new Error(t('请返回 Muster 后启用锁屏连接。'));
  if (Number(Platform.Version) >= 33) {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!await PermissionsAndroid.check(permission) && await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new AndroidRemoteNotificationsError(t('锁屏连接需要显示状态通知。请在系统设置中允许 Muster 发送通知。'));
    }
  }
  try { await module.start(); }
  catch (error) {
    if (module.notificationsAllowed() === false) {
      throw new AndroidRemoteNotificationsError(t('请在系统设置中允许 Muster 远程连接通知。'));
    }
    throw error;
  }
}

export async function openAndroidRemoteNotificationSettings(): Promise<void> {
  const module = nativeConnection();
  if (!module) throw new Error(t('此安装版本不支持 Android 锁屏连接。'));
  try { await module.openNotificationSettings(); }
  catch { throw new Error(t('无法打开通知设置。请在系统设置的应用列表中打开 Muster 的通知设置。')); }
}

export async function stopAndroidRemoteConnection(): Promise<void> {
  await nativeConnection()?.stop();
}

export function subscribeAndroidRemoteConnection(listener: (event: AndroidRemoteConnectionEvent) => void): () => void {
  const subscription = nativeConnection()?.addListener(STATUS_EVENT, ({ running, reason }) => listener({ running, reason }));
  return () => subscription?.remove();
}
