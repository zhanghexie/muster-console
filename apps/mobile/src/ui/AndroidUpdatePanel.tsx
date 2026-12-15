import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { androidMessage } from '../androidMessages';
import { t, type LabelKey } from '../i18n';
import { useMobileLocale } from './language';
import {
  addAndroidUpdateDownloadListener, addAndroidUpdateInstallListener, addAndroidUpdateProgressListener, checkAndroidUpdate, downloadAndroidUpdate,
  getAndroidUpdateStatus, openAndroidUpdatePermissionSettings, requestAndroidUpdateInstall, setAndroidUpdateChannel,
  type AndroidUpdateChannel, type AndroidUpdateDownloadEvent, type AndroidUpdateProgress, type AndroidUpdateRelease, type AndroidUpdateStatus,
} from '../update/androidUpdate';
import { Button, Glyph, Notice, errorText } from './Primitives';
import { useMobileTheme } from './theme';

type UpdateAction = 'check' | 'download' | 'install' | 'channel';
interface DownloadAttempt {
  versionCode: number;
  panelStarted: boolean;
  settled?: boolean;
  reconciling?: boolean;
}

const downloadFailure = '无法下载更新，请检查网络后重试。';
const initialStatusRetryDelayMs = 500;
const channels = [
  { id: 'stable', label: '正式版' },
  { id: 'beta', label: 'Beta' },
] as const satisfies readonly { id: AndroidUpdateChannel; label: string }[];

function downloadProgressText(release?: AndroidUpdateRelease | null, progress?: AndroidUpdateProgress) {
  if (!release || !progress || progress.versionCode !== release.versionCode || progress.sizeBytes <= 0) return;
  const percent = Math.min(100, Math.max(0, Math.floor(progress.receivedBytes * 100 / progress.sizeBytes)));
  if (progress.sizeBytes < release.sizeBytes) {
    return t('增量下载 {{percent}}% · 共 {{size}} MB', { percent, size: Math.ceil(progress.sizeBytes / 1_048_576) });
  }
  if (release.hasBlockMap && progress.receivedBytes > 0) return t('正在下载完整包 {{percent}}%', { percent });
  return t('正在下载 {{percent}}%', { percent });
}

export function AndroidUpdatePanel() {
  useMobileLocale();
  const { colors } = useMobileTheme();
  const [status, setStatus] = useState<AndroidUpdateStatus>();
  const [message, setMessage] = useState<LabelKey>();
  const [error, setError] = useState('');
  const [installNotice, setInstallNotice] = useState<{ versionCode: number; text: LabelKey; error?: boolean; pending?: boolean }>();
  const [downloadNotice, setDownloadNotice] = useState<AndroidUpdateDownloadEvent>();
  const [progress, setProgress] = useState<AndroidUpdateProgress>();
  const [reconciling, setReconciling] = useState(false);
  const [action, setAction] = useState<UpdateAction>();
  const [permission, setPermission] = useState(false);
  const release = status?.available ?? status?.downloaded;
  const mounted = useRef(false);
  const currentAction = useRef<UpdateAction | undefined>(undefined);
  const currentStatus = useRef<AndroidUpdateStatus | undefined>(undefined);
  const statusRevision = useRef(0);
  const statusRequest = useRef<number | undefined>(undefined);
  const scheduleInitialStatusRetry = useRef<(() => void) | undefined>(undefined);
  const download = useRef<DownloadAttempt | undefined>(undefined);
  const earlyProgress = useRef<AndroidUpdateProgress | undefined>(undefined);

  function visibleVersion(): number | undefined {
    return (currentStatus.current?.available ?? currentStatus.current?.downloaded)?.versionCode;
  }

  function applyStatus(value: AndroidUpdateStatus) {
    currentStatus.current = value;
    setStatus(value);
    const active = download.current;
    const buffered = earlyProgress.current;
    const bufferedActive = !active && buffered && buffered.versionCode === visibleVersion() &&
      buffered.versionCode !== value.downloaded?.versionCode && buffered.versionCode !== value.downloadFailure?.versionCode;
    const snapshot = value.downloading ?? (bufferedActive ? buffered : undefined);
    if (snapshot) {
      if (!active || active.settled || active.versionCode !== snapshot.versionCode) {
        download.current = { versionCode: snapshot.versionCode, panelStarted: false };
        setProgress(snapshot);
        setReconciling(false);
      }
    }
    earlyProgress.current = undefined;
  }

  async function refreshStatus() {
    const revision = ++statusRevision.current;
    statusRequest.current = revision;
    try {
      const value = await getAndroidUpdateStatus();
      if (mounted.current && revision === statusRevision.current) applyStatus(value);
    } catch (failure) {
      if (mounted.current && revision === statusRevision.current && !currentStatus.current) {
        scheduleInitialStatusRetry.current?.();
      }
      throw failure;
    } finally {
      if (statusRequest.current === revision) statusRequest.current = undefined;
    }
  }

  async function settleDownload(attempt: DownloadAttempt, event: AndroidUpdateDownloadEvent, verified?: AndroidUpdateRelease) {
    if (!mounted.current || download.current !== attempt || attempt.settled) return;
    attempt.settled = true;
    setProgress(undefined);
    setDownloadNotice(event);
    const current = currentStatus.current;
    if (verified && current) {
      statusRevision.current++;
      applyStatus({ ...current, available: current.available ?? verified, downloaded: verified, downloading: null, downloadFailure: null });
      return;
    }
    attempt.reconciling = true;
    setReconciling(true);
    try {
      await refreshStatus();
    } catch { /* The last verified offer still supports a retry. */ }
    finally {
      if (mounted.current && download.current === attempt) {
        attempt.reconciling = false;
        setReconciling(false);
      }
    }
  }

  useEffect(() => {
    mounted.current = true;
    let foreground = AppState.currentState === null || AppState.currentState === 'active';
    let initialRetryScheduled = false;
    let initialRetry: ReturnType<typeof setTimeout> | undefined;
    function readInitialStatus() {
      if (mounted.current && foreground && !currentStatus.current && statusRequest.current === undefined) {
        void refreshStatus().catch(() => {});
      }
    }
    function cancelInitialRetry() {
      if (initialRetry !== undefined) clearTimeout(initialRetry);
      initialRetry = undefined;
    }
    scheduleInitialStatusRetry.current = () => {
      if (initialRetryScheduled || !foreground) return;
      initialRetryScheduled = true;
      initialRetry = setTimeout(() => {
        initialRetry = undefined;
        readInitialStatus();
      }, initialStatusRetryDelayMs);
    };
    const appState = AppState.addEventListener('change', state => {
      const wasForeground = foreground;
      foreground = state === 'active';
      if (!foreground) cancelInitialRetry();
      else if (!wasForeground) readInitialStatus();
    });
    const removeProgress = addAndroidUpdateProgressListener(event => {
      if (!mounted.current || currentAction.current === 'channel' || event.sizeBytes <= 0) return;
      const active = download.current;
      if (!active && !currentStatus.current) {
        earlyProgress.current = event;
      } else if (!active && event.versionCode === visibleVersion() && event.versionCode !== currentStatus.current?.downloaded?.versionCode) {
        download.current = { versionCode: event.versionCode, panelStarted: false };
        setProgress(event);
      } else if (active?.versionCode === event.versionCode && !active.settled) {
        setProgress(event);
      }
    });
    const removeDownload = addAndroidUpdateDownloadListener(event => {
      if (!mounted.current || currentAction.current === 'channel') return;
      const active = download.current;
      const version = visibleVersion();
      // A download started here uses its own promise, which also identifies a
      // same-version retry if a native callback from the previous try is late.
      if (active?.panelStarted || (active && active.versionCode !== event.versionCode) ||
          (!active && currentStatus.current && version !== event.versionCode)) return;
      const attempt = active ?? { versionCode: event.versionCode, panelStarted: false };
      download.current = attempt;
      void settleDownload(attempt, event);
    });
    const removeInstall = addAndroidUpdateInstallListener(({ state, versionCode }) => {
      if (!mounted.current || currentAction.current === 'channel' || versionCode !== visibleVersion()) return;
      if (state === 'confirmation-ready') setInstallNotice({ versionCode, text: '请点「安装更新」，打开 Android 安装确认。', pending: true });
      if (state === 'confirmation-opened') setInstallNotice({ versionCode, text: '请在 Android 安装界面确认。', pending: true });
      if (state === 'cancelled') setInstallNotice({ versionCode, text: '已取消安装，可以稍后继续。', pending: false });
      if (state === 'verification-failed') {
        setInstallNotice({ versionCode, text: 'Android 无法完成开发者验证，请检查网络。若重试仍失败，请联系发布方。', error: true, pending: false });
      }
      if (state === 'failed') {
        setInstallNotice({ versionCode, text: 'Android 未能安装更新，请重新检查。', error: true, pending: false });
        void refreshStatus().catch(() => {});
      }
    });
    readInitialStatus();
    return () => {
      mounted.current = false;
      statusRevision.current++;
      statusRequest.current = undefined;
      scheduleInitialStatusRetry.current = undefined;
      cancelInitialRetry();
      appState.remove();
      removeProgress();
      removeDownload();
      removeInstall();
    };
  }, []);

  if (!status?.enabled) return null;

  async function run(next: UpdateAction, channel?: AndroidUpdateChannel) {
    const active = download.current;
    if (!mounted.current || currentAction.current || (active && (!active.settled || active.reconciling))) return;
    if (next === 'channel' && (!channel || !status?.canSwitchChannel || channel === status.channel || channelBusy)) return;
    currentAction.current = next;
    setAction(next);
    setMessage(undefined);
    setError('');
    setInstallNotice(undefined);
    setPermission(false);
    try {
      if (next === 'channel' && channel) {
        statusRevision.current++;
        const updated = await setAndroidUpdateChannel(channel);
        if (!mounted.current) return;
        download.current = undefined;
        earlyProgress.current = undefined;
        setDownloadNotice(undefined);
        setProgress(undefined);
        applyStatus(updated);
      } else if (next === 'check') {
        const found = await checkAndroidUpdate();
        if (!mounted.current) return;
        await refreshStatus();
        if (!found && mounted.current) {
          setMessage(currentStatus.current?.canSwitchChannel ? '当前渠道暂无可安装的新版本。' : '当前已是最新版本。');
        }
      } else if (next === 'download' && release) {
        const attempt = { versionCode: release.versionCode, panelStarted: true };
        download.current = attempt;
        setDownloadNotice(undefined);
        setProgress({ versionCode: release.versionCode, receivedBytes: 0, sizeBytes: release.sizeBytes });
        try {
          const downloaded = await downloadAndroidUpdate(release.versionCode);
          await settleDownload(attempt, { versionCode: release.versionCode, state: 'completed' }, downloaded);
        } catch (failure) {
          await settleDownload(attempt, { versionCode: release.versionCode, state: 'failed', message: errorText(failure, t(downloadFailure)) });
        }
      } else if (next === 'install' && release) {
        const result = await requestAndroidUpdateInstall(release.versionCode);
        if (mounted.current && result === 'permission-required') {
          setPermission(true);
          setMessage('请允许 Muster 安装更新，返回后再点「安装更新」。');
        }
      }
    } catch (failure) {
      if (!mounted.current) return;
      setError(errorText(failure, t('更新未完成，请稍后再试。')));
      if (next === 'install' || next === 'channel') await refreshStatus().catch(() => {});
    } finally {
      currentAction.current = undefined;
      if (mounted.current) setAction(undefined);
    }
  }

  const downloaded = !!release && status.downloaded?.versionCode === release.versionCode;
  const currentNotice = installNotice?.versionCode === release?.versionCode ? installNotice : undefined;
  const matchingDownload = downloadNotice?.versionCode === release?.versionCode ? downloadNotice : undefined;
  const downloading = !!progress || reconciling;
  const busy = !!action || downloading;
  const channelBusy = busy || (currentNotice?.pending ?? status.installing ?? false);
  const matchingFailure = status.downloadFailure?.versionCode === release?.versionCode ? status.downloadFailure?.message : undefined;
  const failedDownload = !downloading && !downloaded && (matchingDownload?.state === 'failed'
    ? matchingDownload.message || t(downloadFailure) : matchingFailure);
  const completedDownload = matchingDownload?.state === 'completed' && downloaded ? t('下载和签名校验已完成。') : undefined;
  const feedback = error || (currentNotice && t(currentNotice.text)) || (failedDownload && androidMessage(failedDownload)) ||
    completedDownload || (message && t(message));
  const progressText = downloadProgressText(release, progress);
  return (
    <View style={[styles.section, { borderColor: colors.line }]}>
      <Text style={[styles.title, { color: colors.text }]}>{t('应用更新')}</Text>
      <Text style={[styles.detail, { color: colors.secondary }]}>{t('当前版本 {{version}}', { version: status.versionName })}</Text>
      {status.canSwitchChannel && status.channel ? <>
        <Text style={[styles.channelLabel, { color: colors.text }]}>{t('更新渠道')}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('更新渠道')} style={[styles.channelGroup, { borderColor: colors.line }]}>
          {channels.map(({ id, label }) => {
            const selected = status.channel === id;
            return <Pressable key={id} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: channelBusy }}
              disabled={channelBusy} onPress={() => void run('channel', id)}
              style={({ pressed }) => [styles.channelOption, { backgroundColor: selected ? colors.raised : pressed ? colors.pressed : colors.page }]}>
              <Text style={[styles.channelLabel, { color: channelBusy ? colors.disabled : colors.text }]}>{id === 'beta' ? label : t(label)}</Text>
              {selected ? <Glyph name="checkmark-circle" size={18} color={colors.accent} /> : null}
            </Pressable>;
          })}
        </View>
        <Text style={[styles.detail, { color: colors.secondary }]}>{t('只会安装比当前版本更新的版本。')}</Text>
      </> : null}
      {release ? <Text style={[styles.detail, { color: colors.secondary }]}>
        {t('新版本 {{version}}', { version: release.versionName })} · {release.hasBlockMap
          ? t('完整包 {{size}} MB', { size: Math.ceil(release.sizeBytes / 1_048_576) })
          : `${Math.ceil(release.sizeBytes / 1_048_576)} MB`}
      </Text> : null}
      {release?.hasBlockMap && !downloaded && !downloading ? <Text style={[styles.detail, { color: colors.secondary }]}>
        {t('优先增量下载，无法增量更新时会下载完整包。')}
      </Text> : null}
      {progressText ? <Notice text={progressText} colors={colors} /> : null}
      {feedback ? <Notice text={feedback} colors={colors} error={!!error || currentNotice?.error || !!failedDownload} /> : null}
      <View style={styles.actions}>
        <Button colors={colors} kind="secondary" label={t('检查更新')} disabled={busy} busy={action === 'check'} onPress={() => void run('check')} />
        {release ? <Button colors={colors} label={downloaded ? t('安装更新') : failedDownload ? t('重试下载') : t('下载更新')}
          disabled={busy} busy={downloading || action === 'download' || action === 'install'}
          onPress={() => void run(downloaded ? 'install' : 'download')} /> : null}
        {permission ? <Button colors={colors} kind="secondary" label={t('打开安装权限设置')}
          disabled={busy} onPress={() => { void openAndroidUpdatePermissionSettings().catch(failure => {
            if (mounted.current) setError(errorText(failure, t('无法打开 Android 设置。')));
          }); }} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingVertical: 18, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: '700' },
  detail: { fontSize: 14, lineHeight: 21 },
  channelLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  channelGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, padding: 4, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  channelOption: { flexGrow: 1, flexBasis: 90, minHeight: 44, borderRadius: 10, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
});
