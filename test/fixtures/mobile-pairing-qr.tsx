import { createRoot } from 'react-dom/client';
import { formatMobileInvite } from '../../packages/mobile-protocol/wire';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { builtinTheme } from '../../src/shared/theme';
import { MobileRemoteSettings } from '../../src/renderer/src/components/settings/MobileRemoteSettings';
import { SettingsContent } from '../../src/renderer/src/components/settings/SettingsContent';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import '../../src/renderer/src/i18n';
import { applyTheme } from '../../src/renderer/src/theme';

// Synthetic credentials and reserved local addresses. No signaling requests are made.
const local = 'http://192.168.1.37:7950/mobile/v1/connect';
const additionalLocal = [
  'http://100.102.23.41:7950/mobile/v1/connect',
  'http://127.0.0.1:7950/mobile/v1/connect'
];
const official = 'https://muster-mobile-signaling.1479406235.workers.dev/mobile/v1/connect';
const host = { id: '3a10b77245af9c021b1d4fd1874532f9', name: '集序测试工作台', platform: 'darwin' } as const;
const lanInvite = {
  host, credentialId: 'c59b630de8f9b038c9814f8afafa5a47',
  secret: '72a3c1d2fa29ac1087a3ce45b4e8a65f4ac4249abc5ac22fa9fcfa4e6af9a0f1', endpoints: [local]
};
const links = {
  lan: formatMobileInvite(lanInvite),
  official: formatMobileInvite({ ...lanInvite, endpoints: [local, additionalLocal[0], official, additionalLocal[1]], stunUrls: ['stun:stun.cloudflare.com:3478'] }),
  multiRoute: formatMobileInvite({
    ...lanInvite,
    endpoints: [local, additionalLocal[0], official, additionalLocal[1], ...[2, 3, 4, 5].map(subnet => `http://192.168.${subnet}.37:7950/mobile/v1/connect`)],
    stunUrls: ['stun:stun.cloudflare.com:3478']
  })
};
const fixture = { links, qrDataUrl: '', createInviteCalls: 0 };
Object.assign(window, {
  __uiFixture: fixture,
  api: {
    config: { get: async () => ({}) },
    mobileRemote: {
      status: async () => ({ running: true, canPair: true, devices: [], rendezvousSettings: { source: 'official', hasKey: false } }),
      createInvite: async () => {
        fixture.createInviteCalls++;
        return { ok: true, invite: { link: links.official, qrDataUrl: fixture.qrDataUrl, expiresAt: Date.now() + 600_000 } };
      }
    }
  }
});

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
