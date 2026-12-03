import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  addAndroidUpdateInstallListener, addAndroidUpdateProgressListener, checkAndroidUpdate, downloadAndroidUpdate,
  getAndroidUpdateStatus, openAndroidUpdatePermissionSettings, requestAndroidUpdateInstall,
  type AndroidUpdateStatus,
} from '../update/androidUpdate';
import { Button, Notice, errorText } from './Primitives';
import { useMobileTheme } from './theme';

export function AndroidUpdatePanel() {
  const { colors } = useMobileTheme();
  const [status, setStatus] = useState<AndroidUpdateStatus>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [installNotice, setInstallNotice] = useState<{ versionCode: number; text: string; error?: boolean }>();
  const [progress, setProgress] = useState<number>();
  const [action, setAction] = useState<'check' | 'download' | 'install'>();
  const [permission, setPermission] = useState(false);
  const release = status?.available ?? status?.downloaded;
  const visibleVersion = useRef<number | undefined>(undefined);
  useLayoutEffect(() => { visibleVersion.current = release?.versionCode; }, [release?.versionCode]);

  useEffect(() => {
    let active = true;
    void getAndroidUpdateStatus().then(value => {
      if (!active) return;
      setStatus(value);
    }).catch(() => {});
    const removeProgress = addAndroidUpdateProgressListener(event => {
      if (active && event.versionCode === visibleVersion.current && event.sizeBytes > 0) {
        setProgress(Math.min(100, Math.floor(event.receivedBytes * 100 / event.sizeBytes)));
      }
    });
    const removeInstall = addAndroidUpdateInstallListener(({ state, versionCode }) => {
      if (!active || versionCode !== visibleVersion.current) return;
      if (state === 'confirmation-ready') setInstallNotice({ versionCode, text: '请点「安装更新」，打开 Android 安装确认。' });
      if (state === 'confirmation-opened') setInstallNotice({ versionCode, text: '请在 Android 安装界面确认。' });
      if (state === 'cancelled') setInstallNotice({ versionCode, text: '已取消安装，可以稍后继续。' });
      if (state === 'failed') {
        setInstallNotice({ versionCode, text: 'Android 未能安装更新，请重新检查。', error: true });
        void getAndroidUpdateStatus().then(value => {
          if (active && versionCode === visibleVersion.current) setStatus(value);
        }).catch(() => {});
      }
    });
    return () => { active = false; removeProgress(); removeInstall(); };
  }, []);

  if (!status?.enabled) return null;

  async function run(next: typeof action) {
    if (!next || action) return;
    setAction(next);
    setMessage('');
    setError('');
    setInstallNotice(undefined);
    setPermission(false);
    try {
      if (next === 'check') {
        const found = await checkAndroidUpdate();
        setStatus(await getAndroidUpdateStatus());
        if (!found) setMessage('当前已是最新版本。');
      } else if (next === 'download' && release) {
        setProgress(0);
        const downloaded = await downloadAndroidUpdate(release.versionCode);
        setStatus(current => current && { ...current, available: downloaded, downloaded });
        setMessage('下载和签名校验已完成。');
      } else if (next === 'install' && release) {
        const result = await requestAndroidUpdateInstall(release.versionCode);
        if (result === 'permission-required') {
          setPermission(true);
          setMessage('请允许 Muster 安装更新，返回后再点「安装更新」。');
        }
      }
    } catch (failure) {
      setError(errorText(failure, '更新未完成，请稍后再试。'));
      if (next === 'install') await getAndroidUpdateStatus().then(setStatus).catch(() => {});
    } finally {
      setAction(undefined);
      setProgress(undefined);
    }
  }

  const downloaded = !!release && status.downloaded?.versionCode === release.versionCode;
  const currentNotice = installNotice?.versionCode === release?.versionCode ? installNotice : undefined;
  const feedback = error || currentNotice?.text || message;
  return (
    <View style={[styles.section, { borderColor: colors.line }]}>
      <Text style={[styles.title, { color: colors.text }]}>应用更新</Text>
      <Text style={[styles.detail, { color: colors.secondary }]}>当前版本 {status.versionName}</Text>
      {release ? <Text style={[styles.detail, { color: colors.secondary }]}>
        新版本 {release.versionName} · {Math.ceil(release.sizeBytes / 1_048_576)} MB
      </Text> : null}
      {action === 'download' && progress !== undefined ? <Notice text={`正在下载 ${progress}%`} colors={colors} /> : null}
      {feedback ? <Notice text={feedback} colors={colors} error={!!error || currentNotice?.error} /> : null}
      <View style={styles.actions}>
        <Button colors={colors} kind="secondary" label="检查更新" disabled={!!action} busy={action === 'check'} onPress={() => void run('check')} />
        {release ? <Button colors={colors} label={downloaded ? '安装更新' : '下载更新'} disabled={!!action} busy={action === 'download' || action === 'install'}
          onPress={() => void run(downloaded ? 'install' : 'download')} /> : null}
        {permission ? <Button colors={colors} kind="secondary" label="打开安装权限设置"
          onPress={() => { void openAndroidUpdatePermissionSettings().catch(failure => setError(errorText(failure, '无法打开 Android 设置。'))); }} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingVertical: 18, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: '700' },
  detail: { fontSize: 14, lineHeight: 21 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
});
