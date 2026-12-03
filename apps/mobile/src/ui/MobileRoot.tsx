import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Animated, I18nManager, Keyboard, Modal, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import { AndroidPredictiveBack, type AndroidPredictiveBackEvent } from '../androidPredictiveBack';
import type { AndroidRemoteConnectionStatus } from '../androidRemoteConnection';
import { AndroidWindowStyle } from '../androidWindowStyle';
import type { MobileModel, MobileThreadRef } from '../model';
import { AndroidRemoteSettings } from './AndroidRemoteSettings';
import { DeviceScreen, PairScreen } from './Devices';
import { Board, Contacts, Recent, TabBar, tabOrder, type BoardFilter, type MobileTab } from './Home';
import { MobileMotionProvider, MotionTab, settlePredictiveDetail, useDetailLoadingIndicator, useMobilePresence, useMobileReducedMotion, useMotionReveal } from './motion';
import { errorText, Notice } from './Primitives';
import { SettingsScreen } from './Settings';
import { ThreadScreen } from './Thread';
import type { ThreadOverlayBack } from './ThreadComposer';
import { layout, MobileThemeProvider, useMobileTheme, type MobileColors } from './theme';

export interface IncomingMobileInvite { url: string; sequence: number }
type DetailRoute = { type: 'pair'; incoming?: IncomingMobileInvite } | { type: 'device'; id: string } |
  { type: 'settings'; focusLockScreen?: boolean };
type DetailContent = { key: string; waitsForViewport?: boolean; render: (visible: boolean, viewportReady: () => void) => ReactNode };

function DetailModal({ detail, close, allowsPredictiveMotion, colors, darkMode }: {
  detail?: DetailContent; close: () => boolean; allowsPredictiveMotion: () => boolean; colors: MobileColors; darkMode: boolean;
}) {
  const { width } = useWindowDimensions();
  const reduced = useMobileReducedMotion();
  const [presented, setPresented] = useState(false);
  const [preparedKey, setPreparedKey] = useState<string>();
  const previous = useRef(detail);
  const gestureDestination = useRef<number | undefined>(undefined);
  const dragging = useRef(false);
  const returnAnimation = useRef<Animated.CompositeAnimation | undefined>(undefined);
  const open = !!detail;
  const content = detail ?? previous.current;
  const from = I18nManager.isRTL ? -width : width;
  const exitDestination = useCallback(() => gestureDestination.current ?? from, [from]);
  const ready = !content?.waitsForViewport || preparedKey === content.key;
  const { mounted, offset } = useMobilePresence(open, {
    kind: 'detail', from, leaveTo: exitDestination, ready: presented && ready, appear: true,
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
    gestureDestination.current = undefined;
    return () => { returnAnimation.current?.stop(); };
  }, [content?.key, open]);
  const replaceStyle = useMotionReveal(content?.key ?? '', 'replace', presented && ready);

  function restoreGesture() {
    if (!dragging.current) return;
    dragging.current = false;
    gestureDestination.current = undefined;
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
    if (event.type === 'start') {
      if (!ready || reduced || !allowsPredictiveMotion()) return;
      returnAnimation.current?.stop();
      gestureDestination.current = event.edge === 'left' ? width : event.edge === 'right' ? -width : from;
      dragging.current = true;
    }
    if (dragging.current && Number.isFinite(event.progress)) {
      offset.setValue(exitDestination() * Math.min(1, Math.max(0, event.progress)));
    }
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
          <ActivityIndicator accessibilityLabel="正在打开会话" color={colors.accent} />
        </View> : null}
        <Animated.View pointerEvents={open && ready ? 'auto' : 'none'} accessibilityElementsHidden={!open || !ready} accessibilityViewIsModal={open && ready}
          importantForAccessibility={open && ready ? 'auto' : 'no-hide-descendants'}
          style={[layout.fill, { opacity: ready ? 1 : 0, backgroundColor: colors.surface, transform: [{ translateX: offset }] }]}>
          <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={layout.fill}>
            <Animated.View key={content.key} style={[layout.screen, replaceStyle]}>
              {content.render(open, () => setPreparedKey(content.key))}
            </Animated.View>
          </SafeAreaView>
        </Animated.View>
      </SafeAreaProvider>
    </Modal>
  );
}

type MobileRootProps = { model: MobileModel; incomingInvite?: IncomingMobileInvite; androidConnection?: AndroidRemoteConnectionStatus;
  additionalSettings?: ReactNode };

export function MobileRoot(props: MobileRootProps) {
  return <MobileThemeProvider><MobileMotionProvider><MobileNavigation {...props} /></MobileMotionProvider></MobileThemeProvider>;
}

function MobileNavigation({ model: source, incomingInvite, androidConnection, additionalSettings }: MobileRootProps) {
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
  const model = { ...source, devices };
  const [{ active: tab, previous: fromTab }, setTab] = useState<{ active: MobileTab; previous: MobileTab }>({ active: 'recent', previous: 'recent' });
  const selectTab = useCallback((next: MobileTab) => {
    setTab((current) => current.active === next ? current : { active: next, previous: current.active });
  }, []);
  const [filter, selectFilter] = useState<BoardFilter>('all');
  const [route, setRoute] = useState<DetailRoute>();
  const dismissThreadOverlay = useRef<ThreadOverlayBack | undefined>(undefined);
  const active = model.thread;
  const pairing = route?.type === 'pair' && (!active || route.incoming) ? route : undefined;
  const activeDevice = active && model.devices.find((device) => device.id === active.ref.hostId);
  const initialConversation = active && activeDevice && (active.ref.kind === 'agent' ? activeDevice.agents : activeDevice.conversations)
    .find(({ target }) => target.id === active.ref.id && target.kind === active.ref.kind);
  const draftKey = active ? JSON.stringify([active.ref.hostId, active.ref.kind, active.ref.id,
    activeDevice?.mediaVersion, active.draftDenied === true]) : '';
  const selectedDevice = route?.type === 'device' ? model.devices.find((device) => device.id === route.id) : undefined;
  const paired = model.devices.some(device => device.state !== 'revoked');
  const attention = model.devices.reduce((count, device) =>
    count + [...device.agents, ...device.conversations].filter(item => !item.archived && item.phase === 'needs_you').length, 0);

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

  function open(ref: MobileThreadRef) {
    void model.openThread(ref).catch((error: unknown) => {
      Alert.alert('无法打开会话', errorText(error, '请确认设备已连接后再试。'));
    });
  }

  function closeDetail() {
    if (!active) { closeRoute(); return; }
    Keyboard.dismiss();
    model.closeThread();
  }

  function requestDetailClose() {
    if (pairing) { closeRoute(); return true; }
    if (active && dismissThreadOverlay.current?.()) return false;
    closeDetail();
    return true;
  }

  let detail: DetailContent | undefined;
  if (pairing) {
    detail = { key: `pair-${pairing.incoming?.sequence ?? 0}`, render: (visible) => <PairScreen colors={colors} pair={model.pair}
      close={closeRoute} initialInvite={pairing.incoming?.url} visible={visible} /> };
  } else if (active) {
    detail = { key: `thread-${draftKey}`, waitsForViewport: true, render: (_visible, viewportReady) => <ThreadScreen thread={{ ...active, hostName: activeDevice?.name ?? active.hostName }}
      device={activeDevice} colors={colors} model={model} close={closeDetail} dismissOverlay={dismissThreadOverlay}
      initialConversation={initialConversation} initialDraft={model.draftText(active.ref) ?? ''}
      onInitialViewportReady={viewportReady}
      rememberDraft={(value) => model.rememberDraftText(active.ref, value)} /> };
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

  const direction = I18nManager.isRTL ? -1 : 1;
  const currentIndex = tabOrder.indexOf(tab);
  const enterFrom = Math.sign(currentIndex - tabOrder.indexOf(fromTab)) * direction;

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style={darkMode ? 'light' : 'dark'} />
      <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={[layout.fill, { backgroundColor: colors.surface }]}
        accessibilityElementsHidden={!!detail} importantForAccessibility={detail ? 'no-hide-descendants' : 'auto'}>
        <View style={layout.screen}>
          {model.error ? <View style={{ paddingHorizontal: 20 }}><Notice text={model.error} colors={colors} error /></View> : null}
          <View style={styles.tabStage}>
            <MotionTab active={tab === 'recent'} from={enterFrom} leaveTo={Math.sign(tabOrder.indexOf('recent') - currentIndex) * direction}>
              <Recent model={model} colors={colors} open={open} pair={pair} contacts={() => selectTab('contacts')}
                settings={() => setRoute({ type: 'settings' })} />
            </MotionTab>
            <MotionTab active={tab === 'contacts'} from={enterFrom} leaveTo={Math.sign(tabOrder.indexOf('contacts') - currentIndex) * direction}>
              <Contacts model={model} colors={colors} open={open} pair={pair} deviceDetails={(id) => setRoute({ type: 'device', id })}
                lockScreen={paired && androidConnection?.available ? { running: androidConnection.running,
                  open: () => setRoute({ type: 'settings', focusLockScreen: true }) } : undefined} />
            </MotionTab>
            <MotionTab active={tab === 'board'} from={enterFrom} leaveTo={Math.sign(tabOrder.indexOf('board') - currentIndex) * direction}>
              <Board model={model} colors={colors} open={open} pair={pair} filter={filter} selectFilter={selectFilter} />
            </MotionTab>
          </View>
          <TabBar selected={tab} select={selectTab} attention={attention} colors={colors} />
        </View>
      </SafeAreaView>
      <DetailModal detail={detail} close={requestDetailClose} allowsPredictiveMotion={() => !!pairing || !dismissThreadOverlay.current?.(false)}
        colors={colors} darkMode={darkMode} />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  tabStage: { flex: 1, overflow: 'hidden' },
  detailLoading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
