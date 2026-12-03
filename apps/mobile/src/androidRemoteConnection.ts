import { requireOptionalNativeModule } from 'expo';
import { AppRegistry, AppState, PermissionsAndroid, Platform } from 'react-native';

export interface AndroidRemoteConnectionStatus {
  available: boolean;
  running: boolean;
}

export interface AndroidRemoteConnectionEvent {
  running: boolean;
  reason?: 'notification' | 'app' | 'system' | 'error';
}

type NativeEvent = AndroidRemoteConnectionEvent & { runId: number };
interface ConnectionModule {
  isRunning(): boolean;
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

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(MODULE, () => data => new Promise<void>(resolve => {
    const module = nativeConnection();
    if (!module || !Number.isSafeInteger(data?.runId)) { resolve(); return; }
    // After acknowledgement the native service owns this task's lifetime and
    // calls HeadlessJsTaskContext.finishTask when its foreground work ends.
    void module.headlessReady(data.runId).then(accepted => { if (!accepted) resolve(); }, resolve);
  }));
}

export async function getAndroidRemoteConnectionStatus(): Promise<AndroidRemoteConnectionStatus> {
  const module = nativeConnection();
  return { available: !!module, running: module?.isRunning() ?? false };
}

export async function startAndroidRemoteConnection(): Promise<void> {
  const module = nativeConnection();
  if (!module) throw new Error('此安装版本不支持 Android 锁屏连接。');
  if (AppState.currentState !== 'active') throw new Error('请返回 Muster 后启用锁屏连接。');
  if (Number(Platform.Version) >= 33) {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!await PermissionsAndroid.check(permission) && await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error('锁屏连接需要显示状态通知。请在系统设置中允许 Muster 发送通知。');
    }
  }
  await module.start();
}

export async function stopAndroidRemoteConnection(): Promise<void> {
  await nativeConnection()?.stop();
}

export function subscribeAndroidRemoteConnection(listener: (event: AndroidRemoteConnectionEvent) => void): () => void {
  const subscription = nativeConnection()?.addListener(STATUS_EVENT, ({ running, reason }) => listener({ running, reason }));
  return () => subscription?.remove();
}
