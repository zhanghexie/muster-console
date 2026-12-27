import { CameraView, useCameraPermissions } from 'expo-camera';
import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Keyboard, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '../i18n';
import type { MobileConnectionError } from '../connection';
import type { MobileDevice, MobileModel } from '../model';
import { Button, DetailHeader, Glyph, Identity, Notice, Pill, connectionPresentation, errorText, platforms } from './Primitives';
import { feedback } from './haptics';
import { inputColors, layout, type MobileColors } from './theme';

function ConnectionDetails({ stats, colors, online = false }: {
  stats: NonNullable<MobileDevice['diagnostics']>; colors: MobileColors; online?: boolean;
}) {
  return (
    <View testID="connection-diagnostics">
      <Text style={[styles.caption, { color: colors.secondary }]}>
        {[stats.route && (stats.route === 'Cloudflare' ? stats.route : t(stats.route)), stats.path && t(stats.path),
          !online && t(stats.stage), t('共 {{ms}} ms', { ms: stats.totalMs })].filter(Boolean).join(' · ')}
      </Text>
      <Text style={[styles.caption, { color: colors.muted }]}>
        {t('收集候选 {{gather}} ms · 信令 {{signal}} ms · 握手 {{transport}} ms', {
          gather: stats.gatherMs, signal: stats.signalMs, transport: stats.transportMs,
        })}
      </Text>
      <Text style={[styles.caption, { color: colors.muted }]}>
        {[t('尝试 {{n}} 次', { n: stats.attempts }), stats.fallback && t('直连未通，尝试中继'),
          stats.mapped && t('已发现公网映射')].filter(Boolean).join(' · ')}
      </Text>
    </View>
  );
}

export function PairScreen({ colors, close, pair, onPaired, initialInvite, visible = true }: {
  colors: MobileColors; close: () => void; pair: MobileModel['pair']; onPaired?: () => void; initialInvite?: string; visible?: boolean;
}) {
  const { top } = useSafeAreaInsets();
  const [invite, setInvite] = useState(initialInvite ?? '');
  const [scanned, setScanned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stats, setStats] = useState<MobileDevice['diagnostics']>();
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const running = useRef(false);
  const scanLock = useRef(false);
  const active = useRef(visible);

  useLayoutEffect(() => {
    active.current = visible;
    if (visible) setBusy(running.current);
    return () => { active.current = false; };
  }, [visible]);

  function dismiss() {
    active.current = false;
    close();
  }

  async function submit(source: string, fromCamera = false) {
    const link = source.trim();
    if (!active.current || running.current || !link) return;
    running.current = true;
    setScanned(fromCamera);
    setBusy(true);
    setError('');
    setStats(undefined);
    Keyboard.dismiss();
    try {
      await pair(link);
      if (active.current) { feedback('success'); onPaired?.(); dismiss(); }
    } catch (failure) {
      if (active.current) {
        if (failure instanceof Error && failure.name === 'MobileConnectionError') {
          setStats((failure as MobileConnectionError).diagnostics);
        }
        setError(errorText(failure, t('配对失败。请确认桌面仍在运行，并重新生成配对链接。')));
        setScanning(false);
      }
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function startScan() {
    setError('');
    setStats(undefined);
    Keyboard.dismiss();
    try {
      const result = permission?.granted ? permission : await requestPermission();
      if (!active.current) return;
      if (!result.granted) {
        setError(t('相机权限未开启。可以在系统设置授权，或在下方粘贴配对链接。'));
        return;
      }
      scanLock.current = false;
      setScanning(true);
    } catch (failure) {
      if (active.current) setError(errorText(failure, t('无法使用相机。请粘贴配对链接。')));
    }
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'android' ? top : 0} style={layout.fill}>
      <DetailHeader title={t('添加设备')} colors={colors} close={dismiss} />
      <ScrollView overScrollMode="never" bounces={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.content}>
        <View style={styles.intro}>
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{t('连接你的电脑')}</Text>
          <Text style={[styles.detail, { color: colors.muted }]}>{t('在桌面 Muster 的「设置 → 远程访问」生成手机配对码。')}</Text>
        </View>
        {error ? <Notice text={error} colors={colors} error /> : null}
        {stats && <ConnectionDetails colors={colors} stats={stats} />}
        {busy ? <View style={[styles.card, { backgroundColor: colors.page, borderColor: colors.line }]} testID="pair-progress">
          <View style={layout.row}>
            <Glyph name="checkmark-circle-outline" color={colors.accent} size={20} />
            <Text style={[styles.label, { color: colors.text }]}>{scanned ? t('已扫描二维码') : t('已读取配对链接')}</Text>
          </View>
          <Text accessibilityLiveRegion="polite" style={[styles.label, { color: colors.text }]}>{t('正在等待电脑确认')}</Text>
          <Text style={[styles.detail, { color: colors.muted }]}>{t('请在电脑上检查配对请求，并保持两端联网。')}</Text>
        </View> : scanning ? (
          <View style={[styles.scanCard, { borderColor: colors.line, backgroundColor: colors.page }]}>
            <View style={styles.camera}>
              {visible ? <CameraView facing="back" style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onMountError={() => {
                  if (!active.current) return;
                  setScanning(false);
                  setError(t('未能启动相机。可以粘贴配对链接。'));
                }}
                onBarcodeScanned={({ data }) => {
                  if (!active.current || scanLock.current) return;
                  scanLock.current = true;
                  setScanning(false);
                  void submit(data, true);
                }} /> : null}
              <View pointerEvents="none" style={styles.cameraFrame}>
                <View style={[styles.corner, styles.topLeft]} /><View style={[styles.corner, styles.topRight]} />
                <View style={[styles.corner, styles.bottomLeft]} /><View style={[styles.corner, styles.bottomRight]} />
              </View>
            </View>
            <Button label={t('关闭相机')} kind="secondary" onPress={() => setScanning(false)} colors={colors} />
          </View>
        ) : (
          <View style={[styles.card, { borderColor: colors.line, backgroundColor: colors.page }]}>
            <View style={styles.scanIntro}>
              <View style={[styles.scanIcon, { backgroundColor: colors.tint }]}><Glyph name="scan-outline" size={25} color={colors.accent} /></View>
              <View style={styles.grow}>
                <Text style={[styles.label, { color: colors.text }]}>{t('扫描二维码')}</Text>
                <Text style={[styles.caption, { color: colors.muted }]}>{t('把摄像头对准桌面上的配对码。')}</Text>
              </View>
            </View>
            <Button colors={colors} kind="secondary" label={permission?.canAskAgain === false && !permission.granted ? t('打开相机设置') : t('打开相机')} icon="camera-outline" disabled={busy}
              testID="pair-camera" onPress={() => {
                if (permission?.canAskAgain === false && !permission.granted) {
                  void Linking.openSettings().catch(() => setError(t('无法打开系统设置。请在设置中开启相机权限。')));
                } else void startScan();
              }} />
          </View>
        )}
        {!busy && <View style={[styles.card, { borderColor: colors.line, backgroundColor: colors.page }]}>
          <Text style={[styles.label, { color: colors.text }]}>{t('配对链接')}</Text>
          <TextInput testID="pair-paste-input" accessibilityLabel={t('配对链接')} value={invite} onChangeText={setInvite}
            {...inputColors(colors)}
            editable={!busy} multiline autoCapitalize="none" autoCorrect={false} spellCheck={false}
            textContentType="none" autoComplete="off" placeholder={t('粘贴桌面生成的链接')} placeholderTextColor={colors.muted}
            style={[styles.input, { color: colors.text, borderColor: colors.line, backgroundColor: colors.surface }]} />
          <Button testID="pair-submit" label={t('连接设备')} icon="link-outline" colors={colors}
            onPress={() => { void submit(invite); }} disabled={!invite.trim()} />
        </View>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function DeviceScreen({ colors, close, device, model, pair }: { colors: MobileColors; close: () => void; device: MobileDevice; model: MobileModel; pair: () => void }) {
  const [pending, setPending] = useState<'retry' | 'remove' | undefined>();
  const [error, setError] = useState('');
  const active = useRef(true);
  const running = useRef(false);
  const status = connectionPresentation[device.state];

  function dismiss() {
    active.current = false;
    close();
  }

  async function perform(action: 'retry' | 'remove') {
    if (running.current) return;
    running.current = true;
    setPending(action);
    setError('');
    try {
      if (action === 'retry') await model.retryHost(device.id);
      else {
        await model.removeHost(device.id);
        if (active.current) dismiss();
      }
    } catch (failure) {
      if (active.current) setError(errorText(failure, action === 'retry' ? t('连接失败，请稍后再试。') : t('移除设备失败，请稍后再试。')));
    } finally {
      running.current = false;
      if (active.current) setPending(undefined);
    }
  }

  const stats = device.diagnostics;
  return (
    <View style={layout.fill}>
      <DetailHeader title={t('设备详情')} colors={colors} close={dismiss} />
      <ScrollView overScrollMode="never" bounces={false} contentContainerStyle={styles.content}>
        <View style={[styles.card, { borderColor: colors.line, backgroundColor: colors.page }]}>
          <View style={styles.scanIntro}>
            <Identity title={device.name} kind="device" colors={colors} />
            <View style={styles.grow}>
              <Text accessibilityRole="header" style={[styles.deviceName, { color: colors.text }]}>{device.name}</Text>
              <Text style={[styles.caption, { color: colors.muted }]}>{platforms[device.platform]}</Text>
            </View>
            <Pill label={t(status.label)} tone={status.tone} colors={colors} />
          </View>
          <View style={styles.counts}>
            <Text style={[styles.caption, { color: colors.secondary }]}>{t('{{n}} 位调度 Agent', { n: device.agents.length })}</Text>
            <Text style={[styles.caption, { color: colors.secondary }]}>{t('{{n}} 个 Worker 会话', { n: device.conversations.length })}</Text>
          </View>
          {stats && <ConnectionDetails colors={colors} stats={stats} online={device.state === 'online'} />}
        </View>
        {error || device.error ? <Notice text={error || device.error || ''} colors={colors} error /> : null}
        {device.state === 'revoked' ? (
          <Button label={t('重新配对')} icon="scan-outline" colors={colors} onPress={pair} />
        ) : (
          <Button testID="retry-device" label={pending === 'retry' ? t('正在连接…') : t('重新连接')} kind="secondary" icon="refresh-outline" colors={colors}
            disabled={device.state === 'connecting' || pending === 'remove'} busy={pending === 'retry'} onPress={() => { void perform('retry'); }} />
        )}
        <Button testID="remove-device" label={pending === 'remove' ? t('正在移除…') : t('移除设备')} kind="danger" icon="trash-outline" colors={colors}
          disabled={pending === 'retry'} busy={pending === 'remove'} onPress={() => {
            Alert.alert(t('移除设备'), t('从此手机移除「{{name}}」。再次连接时需要重新配对。', { name: device.name }), [
              { text: t('取消'), style: 'cancel' },
              { text: t('移除'), style: 'destructive', onPress: () => { void perform('remove'); } },
            ]);
          }} />
      </ScrollView>
    </View>
  );
}

const radius = 20;
const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  intro: { gap: 8, paddingTop: 2, marginBottom: 3 },
  heading: { fontSize: 28, lineHeight: 35, fontWeight: '700', letterSpacing: -0.7 },
  detail: { fontSize: 15, lineHeight: 23 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius, padding: 15, gap: 13 },
  scanCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius, padding: 12, gap: 10 },
  scanIntro: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  scanIcon: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1, minWidth: 0, gap: 4 },
  label: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 19 },
  deviceName: { fontSize: 21, lineHeight: 27, fontWeight: '700' },
  counts: { flexDirection: 'row', gap: 14, flexWrap: 'wrap', paddingTop: 2 },
  input: { minHeight: 92, borderWidth: StyleSheet.hairlineWidth, borderRadius: 13, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 10, fontSize: 16, lineHeight: 23, textAlignVertical: 'top' },
  camera: { height: 265, borderRadius: 13, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#101010' },
  cameraFrame: { width: 182, height: 182 },
  corner: { position: 'absolute', width: 24, height: 24, borderColor: '#FFFFFF' },
  topLeft: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2, borderTopLeftRadius: 10 },
  topRight: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2, borderTopRightRadius: 10 },
  bottomLeft: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2, borderBottomLeftRadius: 10 },
  bottomRight: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2, borderBottomRightRadius: 10 },
});
