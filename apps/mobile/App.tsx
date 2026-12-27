import { useEffect, useState, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { parseMobilePairingCode } from '@muster/mobile-protocol/wire';
import { registerAndroidRemoteHeadlessTask } from './src/androidRemoteConnection';
import { mobileRuntime } from './src/mobileRuntime';
import { AndroidUpdatePanel } from './src/ui/AndroidUpdatePanel';
import { useSystemHandoff } from './src/systemHandoff';
import { TaskAlertSettings } from './src/ui/TaskAlertSettings';
import { MobileRoot, type IncomingMobileInvite } from './src/ui/MobileRoot';

registerAndroidRemoteHeadlessTask(mobileRuntime.prepareHeadless, mobileRuntime.activateHeadless);

export default function App() {
  const handoff = useSystemHandoff();
  const { controller } = mobileRuntime;
  const model = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [incomingInvite, setIncomingInvite] = useState<IncomingMobileInvite>();
  const background = useSyncExternalStore(mobileRuntime.subscribeAndroidStatus, mobileRuntime.getAndroidStatus);
  useEffect(() => {
    let mounted = true;
    const releaseSurface = mobileRuntime.attachSurface();
    const openInvite = (url: string | null) => {
      if (mounted && url && parseMobilePairingCode(url)) {
        setIncomingInvite(previous => ({ url, sequence: (previous?.sequence ?? 0) + 1 }));
      }
    };
    const linking = Linking.addEventListener('url', event => openInvite(event.url));
    void Linking.getInitialURL().then(openInvite).catch(() => {});
    return () => {
      mounted = false;
      linking.remove();
      releaseSurface();
    };
  }, []);
  return <MobileRoot model={model} handoff={handoff} incomingInvite={incomingInvite} androidConnection={background}
    additionalSettings={<><TaskAlertSettings /><AndroidUpdatePanel /></>} />;
}
