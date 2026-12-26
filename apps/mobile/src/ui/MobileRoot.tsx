import { StatusBar } from 'expo-status-bar';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Animated, Keyboard, Modal, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import { t } from '../i18n';
import { MobileLanguageProvider, useMobileLocale } from './language';
import { AndroidPredictiveBack, type AndroidPredictiveBackEvent } from '../androidPredictiveBack';
import type { AndroidRemoteConnectionStatus } from '../androidRemoteConnection';
import { AndroidWindowStyle } from '../androidWindowStyle';
import type { MobileModel, MobileThreadRef } from '../model';
import { AndroidRemoteSettings } from './AndroidRemoteSettings';
import { DeviceScreen, PairScreen } from './Devices';
import { mobileBoardItem } from '@muster/mobile-protocol';
import { Board, Contacts, Recent, TabBar, type BoardFilter, type MobileTab } from './Home';
import { HomeTabStage } from './HomeTabStage';
import { MobileMotionProvider, settlePredictiveDetail, useDetailLoadingIndicator, useMobilePresence, useMobileReducedMotion, useMotionReveal } from './motion';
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

const initialNavigationHeight = 71;

export function MobileRoot(props: MobileRootProps) {
  return <MobileLanguageProvider>
    <MobileThemeProvider><MobileMotionProvider><MobileNavigation {...props} /></MobileMotionProvider></MobileThemeProvider>
  </MobileLanguageProvider>;
}

function MobileNavigation({ model: source, incomingInvite, androidConnection, additionalSettings }: MobileRootProps) {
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
  const model = { ...source, devices };
  const [tab, selectTab] = useState<MobileTab>('recent');
  const [filter, selectFilter] = useState<BoardFilter>('all');
  const [route, setRoute] = useState<DetailRoute>();
  const [threadOpenSequence, setThreadOpenSequence] = useState(0);
  const [homeBottomClearance, setHomeBottomClearance] = useState(initialNavigationHeight);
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
    count + [...device.agents, ...device.conversations].filter(item => !item.archived && mobileBoardItem(item).group === 'needsYou').length, 0);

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
    detail = { key: `thread-${draftKey}-${threadOpenSequence}`, waitsForViewport: true, render: (_visible, viewportReady) => <ThreadScreen thread={{ ...active, hostName: activeDevice?.name ?? active.hostName }}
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

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style={darkMode ? 'light' : 'dark'} />
      <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={[layout.fill, { backgroundColor: colors.surface }]}
        accessibilityElementsHidden={!!detail} importantForAccessibility={detail ? 'no-hide-descendants' : 'auto'}>
        <View style={layout.screen}>
          {model.error ? <View style={{ paddingHorizontal: 20 }}><Notice text={model.error} colors={colors} error /></View> : null}
          <HomeTabStage selected={tab} enabled={!detail} select={selectTab}
            renderNavigation={(position, choose) => <View testID="home-navigation-dock" pointerEvents="box-none" style={styles.navigationDock}
              onLayout={event => setHomeBottomClearance(Math.ceil(event.nativeEvent.layout.height))}>
              <TabBar selected={tab} select={choose} position={position} attention={attention} colors={colors} />
            </View>}
            pages={{
              recent: <Recent model={model} colors={colors} open={open} pair={pair} active={tab === 'recent' && !detail} contacts={() => selectTab('contacts')}
                bottomClearance={homeBottomClearance} settings={() => setRoute({ type: 'settings' })} />,
              contacts: <Contacts model={model} colors={colors} open={open} pair={pair} deviceDetails={(id) => setRoute({ type: 'device', id })}
                bottomClearance={homeBottomClearance} lockScreen={paired && androidConnection?.available ? { running: androidConnection.running,
                  open: () => setRoute({ type: 'settings', focusLockScreen: true }) } : undefined} />,
              board: <Board model={model} colors={colors} open={ref => open(ref, true)} pair={pair} active={tab === 'board' && !detail} filter={filter} selectFilter={selectFilter}
                bottomClearance={homeBottomClearance} />,
            }} />
        </View>
      </SafeAreaView>
      <DetailModal detail={detail} close={requestDetailClose} allowsPredictiveMotion={() => !!pairing || !dismissThreadOverlay.current?.(false)}
        colors={colors} darkMode={darkMode} />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  navigationDock: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  detailLoading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
