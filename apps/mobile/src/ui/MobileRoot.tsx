import { StatusBar } from 'expo-status-bar';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Animated, Keyboard, Modal, Platform, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import { t } from '../i18n';
import { MobileLanguageProvider, useMobileLocale } from './language';
import { AndroidPredictiveBack, type AndroidPredictiveBackEvent } from '../androidPredictiveBack';
import type { AndroidRemoteConnectionStatus } from '../androidRemoteConnection';
import { AndroidWindowStyle } from '../androidWindowStyle';
import type { MobileModel, MobileThreadRef } from '../model';
import { AndroidRemoteSettings } from './AndroidRemoteSettings';
import { DeviceScreen, PairScreen } from './Devices';
import type { MobileHandoff } from '../systemHandoff';
import { notificationTarget } from '../taskAlerts';
import { DestinationScreen } from './DestinationScreen';
import { openTarget, pendingOnPhone, recentKey, requestKey, rowKey, usePendingTasks } from './mobileTasks';
import { useTemporaryNotice } from './useTemporaryNotice';
import { Board, Contacts, Recent, TabBar, type BoardFilter, type MobileTab } from './Home';
import { HomeTabStage } from './HomeTabStage';
import { MobileMotionProvider, settlePredictiveDetail, useDetailLoadingIndicator, useMobilePresence, useMobileReducedMotion, useMotionReveal } from './motion';
import { errorText, Notice } from './Primitives';
import { SettingsScreen } from './Settings';
import { AnswerDrafts } from './answerDrafts';
import { ThreadScreen } from './Thread';
import type { ThreadOverlayBack } from './ThreadComposer';
import { layout, MobileThemeProvider, useMobileTheme, type MobileColors } from './theme';

export interface IncomingMobileInvite { url: string; sequence: number }
type DetailRoute = { type: 'pair'; incoming?: IncomingMobileInvite } | { type: 'device'; id: string } |
  { type: 'search'; initial?: { query: string; drafts: boolean } } | { type: 'settings'; focusLockScreen?: boolean };
type DetailContent = { key: string; waitsForViewport?: boolean; render: (visible: boolean, viewportReady: () => void) => ReactNode };

function DetailModal({ detail, close, allowsPredictiveMotion, colors, darkMode }: {
  detail?: DetailContent; close: () => boolean; allowsPredictiveMotion: () => boolean; colors: MobileColors; darkMode: boolean;
}) {
  const { width } = useWindowDimensions();
  const reduced = useMobileReducedMotion();
  const [presented, setPresented] = useState(false);
  const [preparedKey, setPreparedKey] = useState<string>();
  const previous = useRef(detail);
  const touch = useRef<{ x: number; y: number; last: number; time: number; velocity: number } | undefined>(undefined);
  const dragging = useRef(false);
  const returnAnimation = useRef<Animated.CompositeAnimation | undefined>(undefined);
  const open = !!detail;
  const content = detail ?? previous.current;
  const offscreenRight = width;
  const ready = !content?.waitsForViewport || preparedKey === content.key;
  const { mounted, offset } = useMobilePresence(open, {
    kind: 'detail', from: offscreenRight, ready: presented && ready, appear: true,
  });
  const loading = useDetailLoadingIndicator(open && presented && !ready);
  useLayoutEffect(() => {
    if (detail) previous.current = detail;
    else if (!mounted) previous.current = undefined;
    if (!mounted) {
      setPresented(false);
      setPreparedKey(undefined);
    }
  }, [detail, mounted]);
  useLayoutEffect(() => {
    if (!open) return;
    dragging.current = false;
    touch.current = undefined;
    return () => { returnAnimation.current?.stop(); };
  }, [content?.key, open]);
  const replaceStyle = useMotionReveal(content?.key ?? '', 'replace', presented && ready);

  function restoreGesture() {
    if (!dragging.current) return;
    dragging.current = false;
    returnAnimation.current = settlePredictiveDetail(offset);
  }

  function predictiveBack(event: AndroidPredictiveBackEvent) {
    if (!open) return;
    if (event.type === 'invoke') {
      if (close()) dragging.current = false;
      else restoreGesture();
      return;
    }
    if (event.type === 'cancel') { restoreGesture(); return; }
    if (reduced) { dragging.current = false; return; }
    if (event.type === 'start') {
      if (!presented || !ready || !allowsPredictiveMotion()) return;
      returnAnimation.current?.stop();
      dragging.current = true;
    }
    if (dragging.current && Number.isFinite(event.progress)) {
      offset.setValue(offscreenRight * Math.min(1, Math.max(0, event.progress)));
    }
  }
  function startEdge({ nativeEvent: event }: GestureResponderEvent) {
    if (!open || !presented || !ready || event.touches.length !== 1 || !allowsPredictiveMotion()) return;
    touch.current = { x: event.pageX, y: event.pageY, last: event.pageX, time: event.timestamp, velocity: 0 };
  }
  function cancelEdge() {
    touch.current = undefined;
    restoreGesture();
  }
  function moveEdge({ nativeEvent: event }: GestureResponderEvent) {
    const start = touch.current;
    if (!start) return;
    if (event.touches.length !== 1) { cancelEdge(); return; }
    const dx = event.pageX - start.x;
    if (!dragging.current) {
      if (Math.abs(event.pageY - start.y) > Math.max(6, dx / 1.6)) { cancelEdge(); return; }
      if (dx < 6) return;
      returnAnimation.current?.stop();
      dragging.current = true;
    }
    if (event.timestamp > start.time) start.velocity = (event.pageX - start.last) / (event.timestamp - start.time);
    start.last = event.pageX;
    start.time = event.timestamp;
    if (!reduced) offset.setValue(Math.min(width, Math.max(0, dx)));
  }
  function releaseEdge({ nativeEvent: event }: GestureResponderEvent) {
    const start = touch.current;
    touch.current = undefined;
    if (!start || !dragging.current) return;
    const dx = event.pageX - start.x;
    const speed = event.timestamp - start.time < 90 ? start.velocity : 0;
    if (speed > -0.3 && (dx >= width * 0.33 || (dx >= 40 && speed > 0.65)) && allowsPredictiveMotion() && close()) {
      dragging.current = false;
    } else restoreGesture();
  }
  if (!mounted || !content) return null;

  return (
    <Modal visible transparent hardwareAccelerated presentationStyle="overFullScreen" animationType="none" statusBarTranslucent navigationBarTranslucent
      onShow={() => setPresented(true)} onRequestClose={() => { if (open) close(); }}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <StatusBar style={darkMode ? 'light' : 'dark'} />
        <AndroidPredictiveBack enabled={open} onBack={predictiveBack} />
        <AndroidWindowStyle dark={darkMode} />
        {loading ? <View pointerEvents="none" style={styles.detailLoading}>
          <ActivityIndicator accessibilityLabel={t('正在打开会话')} color={colors.accent} />
        </View> : null}
        <Animated.View testID="detail-surface"
          pointerEvents={open && ready ? 'auto' : 'none'} accessibilityElementsHidden={!open || !ready} accessibilityViewIsModal={open && ready}
          importantForAccessibility={open && ready ? 'auto' : 'no-hide-descendants'}
          style={[layout.fill, { opacity: ready ? 1 : 0, backgroundColor: colors.surface, transform: [{ translateX: offset }] }]}>
          <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={layout.fill}>
            <Animated.View key={content.key} style={[layout.screen, replaceStyle]}>
              {content.render(open, () => setPreparedKey(content.key))}
            </Animated.View>
          </SafeAreaView>
          {/* Keep the narrow system edge outside the native list's gesture recognizer. */}
          {Platform.OS === 'ios' && open && ready ? <View testID="detail-back-edge" accessible={false}
            style={styles.backEdge} onStartShouldSetResponder={() => allowsPredictiveMotion()}
            onResponderGrant={startEdge} onResponderMove={moveEdge} onResponderRelease={releaseEdge} onResponderTerminate={cancelEdge} /> : null}
        </Animated.View>
      </SafeAreaProvider>
    </Modal>
  );
}

type MobileRootProps = { model: MobileModel; handoff?: MobileHandoff; incomingInvite?: IncomingMobileInvite; androidConnection?: AndroidRemoteConnectionStatus;
  additionalSettings?: ReactNode };

const initialNavigationHeight = 71;

export function MobileRoot(props: MobileRootProps) {
  return <MobileLanguageProvider>
    <MobileThemeProvider><MobileMotionProvider><MobileNavigation {...props} /></MobileMotionProvider></MobileThemeProvider>
  </MobileLanguageProvider>;
}

function MobileNavigation({ model: source, handoff, incomingInvite, androidConnection, additionalSettings }: MobileRootProps) {
  useMobileLocale();
  const { colors, darkMode } = useMobileTheme();
  const devices = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of source.devices) {
      const key = name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return source.devices.map(device => (counts.get(device.name.toLowerCase()) ?? 0) > 1
      ? { ...device, name: `${device.name} · ${device.id.slice(0, 6).toUpperCase()}` }
      : device);
  }, [source.devices]);
  const model = useMemo(() => ({ ...source, devices }), [source, devices]);
  const [answerDrafts] = useState(() => new AnswerDrafts());
  useLayoutEffect(() => answerDrafts.prune(devices), [answerDrafts, devices]);
  const [tab, selectTab] = useState<MobileTab>('recent');
  const recent = useRef<() => void>(null);
  const contacts = useRef<() => void>(null);
  const board = useRef<() => void>(null);
  const showPending = useRef<() => void>(null);
  const [swipingRow, lockPager] = useState(false);
  const [filter, selectFilter] = useState<BoardFilter>('all');
  const [route, setRoute] = useState<DetailRoute>();
  const [threadOpenSequence, setThreadOpenSequence] = useState(0);
  const [homeBottomClearance, setHomeBottomClearance] = useState(initialNavigationHeight);
  const dismissThreadOverlay = useRef<ThreadOverlayBack | undefined>(undefined);
  const active = model.thread;
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const [shareError, setShareError] = useState('');
  const share = model.ready ? handoff?.share : undefined;
  const pairing = route?.type === 'pair' && (!active || route.incoming || share) ? route : undefined;
  const activeDevice = active && model.devices.find((device) => device.id === active.ref.hostId);
  const initialConversation = active && activeDevice && (active.ref.kind === 'agent' ? activeDevice.agents : activeDevice.conversations)
    .find(({ target }) => target.id === active.ref.id && target.kind === active.ref.kind);
  const draftKey = active ? JSON.stringify([active.ref.hostId, active.ref.kind, active.ref.id,
    activeDevice?.mediaVersion, active.draftDenied === true, !activeDevice || activeDevice.state === 'revoked']) : '';
  const selectedDevice = route?.type === 'device' ? model.devices.find((device) => device.id === route.id) : undefined;
  const paired = model.devices.some(device => device.state !== 'revoked');
  const tasks = usePendingTasks(devices);
  const [pairedNotice, setPairedNotice] = useTemporaryNotice<object>(3600);
  const handled = useRef(new Set<string>());
  const currentTask = active && tasks.actionable.find(item => rowKey(item) === recentKey(active.ref));
  const nextTask = active && tasks.actionable.find(item => rowKey(item) !== recentKey(active.ref) && !handled.current.has(requestKey(item)));

  useEffect(() => {
    if (!incomingInvite) return;
    selectTab('contacts');
    setRoute({ type: 'pair', incoming: incomingInvite });
  }, [incomingInvite, selectTab]);

  function pair() {
    selectTab('contacts');
    setRoute({ type: 'pair' });
  }

  function closeRoute() {
    Keyboard.dismiss();
    setRoute((current) => current === route ? undefined : current);
  }

  function open(ref: MobileThreadRef, fromBoard = false) {
    setThreadOpenSequence(sequence => sequence + 1);
    const opening = fromBoard ? model.openThread(ref, { fromBoard: true }) : model.openThread(ref);
    void opening.catch((error: unknown) => {
      Alert.alert(t('无法打开会话'), errorText(error, t('请确认设备已连接后再试。')));
    });
  }

  const routed = useRef<MobileHandoff['alert']>(undefined);
  useLayoutEffect(() => {
    const alert = handoff?.alert;
    if (!alert || routed.current === alert || !model.ready || pairing || share) return;
    const ref = notificationTarget(devices, alert.token);
    if (!ref && !alert.expired && devices.some(d => d.state !== 'revoked' && !d.syncedAt)) return;
    routed.current = alert;
    handoff.consumeAlert();
    if (!ref) {
      Alert.alert(t('无法打开会话'), t('请检查设备连接。会话可能已移除，或设备已重新配对。'));
      return;
    }
    if (active && recentKey(active.ref) === recentKey(ref)) return;
    Keyboard.dismiss();
    handled.current.clear();
    setRoute(undefined);
    selectTab('board');
    open(ref, true);
  }, [handoff, model.ready, pairing, share, devices, active]);

  function discardShare() {
    if (importingRef.current) return;
    Keyboard.dismiss();
    setShareError('');
    handoff?.consumeShare();
  }

  async function importShare(ref: MobileThreadRef) {
    if (!share || !model.acceptShare || importingRef.current) return;
    importingRef.current = true;
    Keyboard.dismiss();
    setImporting(true);
    setShareError('');
    try {
      await model.acceptShare(ref, share);
      setThreadOpenSequence(sequence => sequence + 1);
      setRoute(undefined);
      handoff?.consumeShare();
    } catch (failure) {
      setShareError(errorText(failure, t('无法加入草稿，请选择可发送消息的工作区。')));
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  }

  function closeDetail() {
    if (!active) { closeRoute(); return; }
    Keyboard.dismiss();
    handled.current.clear();
    model.closeThread();
  }

  function requestDetailClose() {
    if (pairing) { closeRoute(); return true; }
    if (share) { discardShare(); return !importingRef.current; }
    if (active && dismissThreadOverlay.current?.()) return false;
    closeDetail();
    return true;
  }

  let detail: DetailContent | undefined;
  if (pairing) {
    detail = { key: `pair-${pairing.incoming?.sequence ?? 0}`, render: (visible) => <PairScreen colors={colors} pair={model.pair}
      close={closeRoute} onPaired={() => setPairedNotice({})} initialInvite={pairing.incoming?.url} visible={visible} /> };
  } else if (share) {
    detail = { key: 'share-' + share.id, render: () => <DestinationScreen colors={colors} model={model} close={discardShare} pair={pair}
      busy={importing} choose={ref => { void importShare(ref); }}
      share={<View style={[styles.shared, { backgroundColor: colors.page }]}>
        <Text numberOfLines={2} style={[styles.sharedTitle, { color: colors.text }]}>
          {[share.text.trim(), ...share.files.map(file => file.name)].filter(Boolean).join(' · ')}
        </Text>
        <Text style={{ color: colors.secondary }}>{importing ? t('正在加入草稿…') : t('选择工作区后追加到草稿，确认后再发送。')}</Text>
        {shareError && <Notice text={shareError} colors={colors} error />}
      </View>} /> };
  } else if (active) {
    detail = { key: `thread-${draftKey}-${threadOpenSequence}`, waitsForViewport: true, render: (_visible, viewportReady) => <ThreadScreen answerDrafts={answerDrafts} thread={{ ...active, hostName: activeDevice?.name ?? active.hostName }}
      device={activeDevice} colors={colors} model={model} close={closeDetail} dismissOverlay={dismissThreadOverlay}
      initialConversation={initialConversation} initialDraft={model.draftText(active.ref) ?? ''}
      onInitialViewportReady={viewportReady}
      onHandled={() => { if (currentTask) handled.current.add(requestKey(currentTask)); }}
      nextTask={nextTask && { title: nextTask.conversation.title, host: nextTask.device.name, open: () => {
        if (pendingOnPhone(nextTask, Date.now())) { Keyboard.dismiss(); open(openTarget(nextTask), true); }
      } }}
      rememberDraft={(value) => model.rememberDraftText(active.ref, value)} /> };
  } else if (route?.type === 'search') {
    detail = { key: 'search', render: () => <DestinationScreen model={model} colors={colors} close={closeRoute} pair={pair}
      initial={route.initial} choose={(ref, initial) => {
        Keyboard.dismiss();
        setRoute({ type: 'search', initial });
        open(ref, true);
      }} /> };
  } else if (route?.type === 'settings') {
    const lockScreen = androidConnection?.available ? <AndroidRemoteSettings status={androidConnection} paired={paired} /> : null;
    detail = { key: 'settings', render: () => <SettingsScreen colors={colors} close={closeRoute}
      leading={route.focusLockScreen ? lockScreen : null}>
      {route.focusLockScreen ? null : lockScreen}
      {additionalSettings}
    </SettingsScreen> };
  } else if (selectedDevice) {
    detail = { key: `device-${selectedDevice.id}`, render: () => <DeviceScreen colors={colors} model={model} device={selectedDevice} pair={pair} close={closeRoute} /> };
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style={darkMode ? 'light' : 'dark'} />
      <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={[layout.fill, { backgroundColor: colors.surface }]}
        accessibilityElementsHidden={!!detail} importantForAccessibility={detail ? 'no-hide-descendants' : 'auto'}>
        <View style={layout.screen}>
          {pairedNotice && !detail && tab === 'contacts' ? <View style={{ paddingHorizontal: 20 }}>
            <Notice colors={colors} text={t('配对成功。选择工作区开始对话。')} /></View> : null}
          {model.error ? <View style={{ paddingHorizontal: 20 }}><Notice text={model.error} colors={colors} error /></View> : null}
          <HomeTabStage selected={tab} enabled={!detail && !(swipingRow && tab === 'recent')} select={selectTab} reselect={key => ({ recent, contacts, board })[key].current?.()}
            renderNavigation={(position, choose) => <View testID="home-navigation-dock" pointerEvents="box-none" style={styles.navigationDock}
              onLayout={event => setHomeBottomClearance(Math.ceil(event.nativeEvent.layout.height))}>
              <TabBar selected={tab} select={choose} position={position} attention={tasks.count} colors={colors} />
            </View>}
            pages={{
              recent: <Recent backToTop={recent} model={model} colors={colors} open={open} pair={pair} active={tab === 'recent' && !detail} contacts={() => selectTab('contacts')}
                lockPager={lockPager} search={() => setRoute({ type: 'search' })}
                tasks={{ ...tasks, open: () => { showPending.current?.(); selectTab('board'); } }}
                bottomClearance={homeBottomClearance} settings={() => setRoute({ type: 'settings' })} />,
              contacts: <Contacts backToTop={contacts} model={model} colors={colors} open={open} pair={pair} deviceDetails={(id) => setRoute({ type: 'device', id })}
                bottomClearance={homeBottomClearance} lockScreen={paired && androidConnection?.available ? { running: androidConnection.running,
                  open: () => setRoute({ type: 'settings', focusLockScreen: true }) } : undefined} />,
              board: <Board now={tasks.now} backToTop={board} showPending={showPending} model={model} colors={colors} open={ref => open(ref, true)} pair={pair} active={tab === 'board' && !detail} filter={filter} selectFilter={selectFilter}
                bottomClearance={homeBottomClearance} />,
            }} />
        </View>
      </SafeAreaView>
      <DetailModal detail={detail} close={requestDetailClose} allowsPredictiveMotion={() => !importing && (!!pairing || !!share || !dismissThreadOverlay.current?.(false))}
        colors={colors} darkMode={darkMode} />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  shared: { marginTop: 12, marginHorizontal: 15, padding: 14, borderRadius: 15, gap: 8 },
  sharedTitle: { fontWeight: '600', fontSize: 16, lineHeight: 22 },
  backEdge: { position: 'absolute', top: 0, bottom: 0, left: 0, width: 16 },
  navigationDock: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  detailLoading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
