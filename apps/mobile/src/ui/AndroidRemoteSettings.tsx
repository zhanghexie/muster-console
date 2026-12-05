import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AndroidRemoteNotificationsError, openAndroidRemoteNotificationSettings, startAndroidRemoteConnection,
  stopAndroidRemoteConnection, type AndroidRemoteConnectionStatus } from '../androidRemoteConnection';
import { Button, Notice, errorText } from './Primitives';
import { useMobileTheme } from './theme';

export function AndroidRemoteSettings({ status, paired }: { status: AndroidRemoteConnectionStatus; paired: boolean }) {
  const { colors } = useMobileTheme();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notificationError, setNotificationError] = useState('');

  if (!status.available) return null;
  const notificationsOff = status.notificationsAllowed === false;
  const visibleNotificationError = status.notificationsAllowed === true ? '' : notificationError;
  const showNotificationSettings = Boolean(visibleNotificationError) || (status.running && notificationsOff);

  async function toggle() {
    if (pending) return;
    setPending(true);
    setError('');
    setNotificationError('');
    try {
      if (status.running) await stopAndroidRemoteConnection();
      else await startAndroidRemoteConnection();
    } catch (failure) {
      if (failure instanceof AndroidRemoteNotificationsError) setNotificationError(failure.message);
      else setError(errorText(failure, '无法更改锁屏连接状态。'));
    } finally {
      setPending(false);
    }
  }

  async function openNotificationSettings() {
    setError('');
    try { await openAndroidRemoteNotificationSettings(); }
    catch (failure) { setError(errorText(failure, '无法打开通知设置。')); }
  }

  const message = error || visibleNotificationError;
  const runningDetail = notificationsOff ? '远程连接仍在运行。系统通知已关闭，可以在这里停止。' : '正在保持远程连接，可以在这里停止。';

  return (
    <View style={[styles.section, { borderColor: colors.line }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>锁屏保持连接</Text>
      <Text style={[styles.detail, { color: colors.secondary }]}>{status.running
        ? runningDetail
        : paired ? '开启后，锁屏期间继续尝试连接已配对的电脑。Android 会显示常驻通知。' : '配对一台电脑后即可开启。'}</Text>
      {message ? <Notice colors={colors} error text={message} /> : null}
      <View style={styles.action}>
        <Button colors={colors} kind="secondary" label={status.running ? '停止保持连接' : '开启锁屏连接'}
          disabled={pending || (!status.running && !paired)} busy={pending} onPress={() => void toggle()} />
      </View>
      {showNotificationSettings ? <View style={styles.action}>
        <Button colors={colors} kind="secondary" label="打开通知设置" disabled={pending}
          onPress={() => void openNotificationSettings()} />
      </View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingVertical: 18, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: '700' },
  detail: { fontSize: 14, lineHeight: 21 },
  action: { alignSelf: 'flex-start', paddingTop: 4 },
});
