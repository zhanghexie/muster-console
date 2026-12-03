import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Linking } from 'react-native';
import { parseMobileInvite } from '@muster/mobile-protocol/wire';
import { MobileController } from './src/controller';
import { MobileRoot, type IncomingMobileInvite } from './src/ui/MobileRoot';

const controller = new MobileController();

export default function App() {
  const model = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [incomingInvite, setIncomingInvite] = useState<IncomingMobileInvite>();
  useEffect(() => {
    let mounted = true;
    const openInvite = (url: string | null) => {
      if (mounted && url && parseMobileInvite(url)) {
        setIncomingInvite(previous => ({ url, sequence: (previous?.sequence ?? 0) + 1 }));
      }
    };
    controller.setForeground(AppState.currentState !== 'background');
    void controller.start();
    const subscription = AppState.addEventListener('change', state => controller.setForeground(state !== 'background'));
    const linking = Linking.addEventListener('url', event => openInvite(event.url));
    void Linking.getInitialURL().then(openInvite).catch(() => {});
    return () => {
      mounted = false;
      subscription.remove();
      linking.remove();
      controller.setForeground(false);
    };
  }, []);
  return <MobileRoot model={model} incomingInvite={incomingInvite} />;
}
