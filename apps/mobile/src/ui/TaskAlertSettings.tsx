import { useState, useSyncExternalStore } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import { nativeHandoff } from '../systemHandoff';
import { taskAlerts } from '../taskAlerts';
import { Button, Notice } from './Primitives';
import { useMobileTheme } from './theme';

export function TaskAlertSettings() {
  const { colors } = useMobileTheme();
  const { busy, allowed, enabled, failed } = useSyncExternalStore(taskAlerts.subscribe, taskAlerts.snapshot);
  const [openFailed, setOpenFailed] = useState(false);
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{t('任务提醒')}</Text>
    <Text style={[styles.detail, { color: colors.secondary }]}>{t('收到待审批、待答复和任务结果时提醒。通知不含会话内容。')}</Text>
    <Text style={[styles.detail, { color: colors.muted }]}>{Platform.OS === 'ios'
      ? t('仅在手机同步到新进展时提醒。系统暂停应用时，重新打开后才会同步。')
      : t('仅在手机同步到新进展时提醒。需要后台提醒时，可同时开启锁屏保持连接。')}</Text>
    {nativeHandoff() ? <>
      {failed && <Notice colors={colors} error text={t('无法更新任务提醒，请检查系统通知权限后重试。')} />}
      {allowed === false && <Notice colors={colors} error text={openFailed ? t('无法打开通知设置。') : t('请在系统设置中允许 Muster 发送通知。')} />}
      <Button kind="secondary" colors={colors} testID="task-alert-toggle" busy={busy}
        label={enabled ? t('关闭任务提醒') : t('开启任务提醒')} onPress={() => { void taskAlerts.toggle(); }} />
      {allowed === false && <Button kind="secondary" colors={colors} label={t('打开通知设置')}
        onPress={() => { void Linking.openSettings().catch(() => setOpenFailed(true)); }} />}
    </> : <Notice colors={colors} text={t('请更新 Muster 以使用任务提醒。')} />}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 9 },
  title: { fontSize: 17, fontWeight: '700', lineHeight: 23 },
  detail: { fontSize: 14, lineHeight: 20 },
});
