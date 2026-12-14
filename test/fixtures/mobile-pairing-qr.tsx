import { createRoot } from 'react-dom/client';
import { formatMobilePairingCode } from '../../packages/mobile-protocol/wire';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { builtinTheme } from '../../src/shared/theme';
import { MobileRemoteSettings } from '../../src/renderer/src/components/settings/MobileRemoteSettings';
import { SettingsContent } from '../../src/renderer/src/components/settings/SettingsContent';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import '../../src/renderer/src/i18n';
import { applyTheme } from '../../src/renderer/src/theme';

// Synthetic credentials and reserved local addresses. No signaling requests are made.
const local = 'http://192.168.1.37:7950/mobile/v1/connect';
const official = 'https://muster-mobile-signaling.1479406235.workers.dev/mobile/v1/connect';
const id = 'c59b630de8f9b038c9814f8afafa5a47';
const fields = { pairingId: 'a'.repeat(42) + 'A', exchangeToken: 'b'.repeat(42) + 'A' };
const links = {
  lan: formatMobilePairingCode({ ...fields, endpoint: local })!,
  regional: formatMobilePairingCode({
    ...fields, endpoint: official, alternates: ['https://signal.musterconsole.cn/mobile/v1/connect', local]
  })!,
  official: formatMobilePairingCode({ ...fields, endpoint: official })!
};
const fixture = { links, qrDataUrl: '', createInviteCalls: 0, route: 'official' as keyof typeof links };
Object.assign(window, {
  __uiFixture: fixture,
  api: {
    config: { get: async () => ({}) },
    mobileRemote: {
      status: async () => status(),
      createInvite: async () => {
        fixture.createInviteCalls++;
        return { ok: true, status: status(), invite: {
          id, endpoint: fixture.route === 'lan' ? local : official, link: links[fixture.route],
          qrDataUrl: fixture.qrDataUrl, expiresAt: Date.now() + 120_000
        } };
      }
    }
  }
});

function status() {
  return { running: true, canPair: true, devices: [], rendezvousSettings: { source: 'official', hasKey: false },
    pendingInviteId: fixture.createInviteCalls > 0 ? id : undefined };
}

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
applyLocaleSetting('zh-CN', 'zh-CN');
applyTheme(builtinTheme(theme)!, { persist: false });
// Keep visual fixtures offline. Typography is not part of this regression.
document.documentElement.style.setProperty('--font-sans', 'system-ui');
document.documentElement.style.setProperty('--font-mono', 'monospace');
createRoot(document.getElementById('root')!).render(
  <KeybindingProvider>
    <main style={{ padding: 16 }}>
      <SettingsContent><MobileRemoteSettings active /></SettingsContent>
    </main>
  </KeybindingProvider>
);
