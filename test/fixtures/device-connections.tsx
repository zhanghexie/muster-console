import { fixture } from '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { SshWorkspaceButton } from '../../src/renderer/src/components/SshWorkspaceButton';
import { DeviceSettings } from '../../src/renderer/src/components/settings/DeviceSettings';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

const params = new URLSearchParams(location.search);
const en = params.get('locale') === 'en';
applyTheme(builtinTheme(params.get('theme') === 'light' ? 'light' : 'dark')!);
const profile = { id: 'dev', host: en ? 'linux-studio-01.engineering.example.org' : 'studio-mac.local',
  username: 'dev', port: 22, webPort: 7950, state: 'connected', automatic: true };
const candidates = [
  { id: 'one', name: 'muster-console', path: en ? 'D:\\Development\\projects\\muster-console' : '/Users/dev/Projects/muster-console', limit: 3, hasBase: true },
  { id: 'two', name: 'muster-console-next', path: '/home/dev/Projects/muster-console-next', limit: 1, hasBase: true }
];
let sharing = { enabled: false, limit: 2, checkout: '', candidates };
const api = window.api;
const updates = new EventTarget();
(window as any).api = {
  on: (name: string, handler: EventListener) => {
    updates.addEventListener(name, handler);
    return () => updates.removeEventListener(name, handler);
  }, app: api.app,
  sshWorkspace: {
    list: async () => ({ ok: true, profiles: [profile] }),
    hosting: async () => ({ ok: true, status: { enabled: true, available: true } }),
    overview: async () => ({ ok: true, overview: { workspace: 'muster-console', source: 'local', workspaceLimit: 50, localLimit: 2, receive: 0, devices: { dev: sharing } } }),
    change: async (_id: string, change: { limit: number; checkout: string }) => {
      fixture.calls.push({ path: 'sshWorkspace.change', args: [_id, change] });
      sharing = { ...sharing, ...change, enabled: !!change.limit };
      updates.dispatchEvent(new Event('sshWorkspace:changed'));
      return { ok: true };
    }
  }
};
createRoot(document.getElementById('root')!).render(
  <main style={{ padding: 16, minHeight: '100vh', background: 'var(--bg-panel)' }}>
    <SshWorkspaceButton workspaceId="project" />
    <style>{'body:has(dialog[open]) aside.settings-page { visibility: hidden }'}</style>
    <aside className="settings-page" style={{ display: 'block', position: 'relative', padding: '8px', background: 'var(--bg-panel)' }}>
      <div className="settings-col"><DeviceSettings workspaceId="project" /></div>
    </aside>
  </main>
);
