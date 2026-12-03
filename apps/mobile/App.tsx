import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Linking } from 'react-native';
import { parseMobileInvite } from '@muster/mobile-protocol/wire';
import { getAndroidNetworkRoute, subscribeAndroidNetworkRoute } from './src/androidNetworkRoute';
import { getAndroidRemoteConnectionStatus, stopAndroidRemoteConnection, subscribeAndroidRemoteConnection,
  type AndroidRemoteConnectionStatus } from './src/androidRemoteConnection';
import { MobileController } from './src/controller';
import { AndroidRemoteSettings } from './src/ui/AndroidRemoteSettings';
import { AndroidUpdatePanel } from './src/ui/AndroidUpdatePanel';
import { MobileRoot, type IncomingMobileInvite } from './src/ui/MobileRoot';

const controller = new MobileController(getAndroidNetworkRoute);

export default function App() {
  const model = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [incomingInvite, setIncomingInvite] = useState<IncomingMobileInvite>();
  const [background, setBackground] = useState<AndroidRemoteConnectionStatus>({ available: false, running: false });
  const paired = model.devices.some(device => device.state !== 'revoked');
  useEffect(() => {
    let mounted = true;
    let revision = 0;
    const openInvite = (url: string | null) => {
      if (mounted && url && parseMobileInvite(url)) {
        setIncomingInvite(previous => ({ url, sequence: (previous?.sequence ?? 0) + 1 }));
      }
    };
    function applyBackground(status: AndroidRemoteConnectionStatus) {
      if (!mounted) return;
      controller.setKeepConnected(status.running);
      setBackground(status);
    }
    function syncBackground() {
      const check = ++revision;
      void getAndroidRemoteConnectionStatus().then(status => {
        if (check === revision) applyBackground(status);
      }).catch(() => {});
    }
    const removeRemoteConnection = subscribeAndroidRemoteConnection(event => {
      revision += 1;
      applyBackground({ available: true, running: event.running });
    });
    const removeNetworkRoute = subscribeAndroidNetworkRoute(route => {
      if (!mounted) return;
      const current = getAndroidNetworkRoute();
      controller.updateNetworkRoute(current === undefined ? route : current);
    });
    controller.updateNetworkRoute(getAndroidNetworkRoute());
    controller.setForeground(AppState.currentState === null || AppState.currentState === 'active');
    syncBackground();
    void controller.start();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') controller.updateNetworkRoute(getAndroidNetworkRoute());
      controller.setForeground(state === 'active');
      if (state === 'active') syncBackground();
    });
    const linking = Linking.addEventListener('url', event => openInvite(event.url));
    void Linking.getInitialURL().then(openInvite).catch(() => {});
    return () => {
      mounted = false;
      subscription.remove();
      linking.remove();
      removeRemoteConnection();
      removeNetworkRoute();
      controller.setForeground(false);
    };
  }, []);
  useEffect(() => {
    if (model.ready && !paired && background.running) void stopAndroidRemoteConnection().catch(() => {});
  }, [model.ready, paired, background.running]);
  return <MobileRoot model={model} incomingInvite={incomingInvite} additionalSettings={<>
    <AndroidRemoteSettings status={background} paired={paired} />
    <AndroidUpdatePanel />
  </>} />;
}
