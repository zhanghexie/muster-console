/** Synthetic account details only. Exercises the production component without preload, network or storage. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@workbench/src/renderer/src/i18n';
import { applyTheme } from '@workbench/src/renderer/src/theme';
import { builtinTheme } from '@workbench/src/shared/theme';
import { t } from '@workbench/src/shared/i18n';
import { SettingsContent } from '@workbench/src/renderer/src/components/settings/SettingsContent';
import { AccountSyncPane } from '@workbench/src/renderer/src/components/settings/AccountSyncPane';
import type { AccountAction, AccountStatus } from '@workbench/src/shared/accountSync';

let status: AccountStatus;
let showRelay = false;
const calls: string[] = [];
const fixture = { calls, unmocked: [] as string[], show: (_step: AccountStatus['state'], _relay?: boolean) => {} };
(window as any).__uiFixture = fixture;
(window as any).api = {
  on: () => () => {},
  app: { setChromeTheme: async () => ({ ok: true, material: 'solid' }) },
  accountSync: { run: async (a: AccountAction) => {
    calls.push(a.type);
    if (a.type === 'code' && a.email === 'demo@example.test') return { ok: true, status };
    if (a.type === 'preview' && a.selection.keys.includes('custom')) return { ok: true, status, preview: {
      ticket: 'relay', changes: [{
        id: 'provider:custom', title: 'Team Relay', action: 'conflict', differentAddress: true,
        local: 'Team Relay · https://relay.example.test:8443/team/a/v1 · Writer · ' + t('已配置 Key'),
        cloud: 'Studio · https://relay.example.test:8443/team/b/v1 · Editor · ' + t('未配置 Key')
      }]
    } };
    if (a.type === 'preview') return { ok: true, status, preview: {
      ticket: 'test',
      changes: [{ id: 'provider:a', title: 'DeepSeek', local: 'deepseek-v4-pro', cloud: t('无'), action: 'upload' },
        { id: 'key:a', title: 'DeepSeek · API Key', local: t('已配置'), cloud: t('无'), action: 'upload' }]
    } };
    if (a.type !== 'status') fixture.unmocked.push(a.type);
    return { ok: true, status };
  } }
};
applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);

function Fixture() {
  const [state, setState] = useState<AccountStatus['state']>('signedOut');
  fixture.show = (next, relay = false) => { showRelay = relay; setState(next); };
  status = {
    origin: 'https://signal.musterconsole.cn', managedOrigin: true, state, passwordEnabled: state === 'ready', selection: { preferences: true, models: true, keys: [] },
    enabled: state === 'ready', paused: false,
    ...(state !== 'signedOut' ? { email: 'demo@example.test', device: 'a' } : {}),
    approvalCode: 'ABCDE-FGHH2-KLMN3-PQRST',
    devices: [
      { id: 'a', label: 'Notebook', seen: 1760000000000, trusted: true },
      { id: 'b', label: 'Office desktop', seen: 1760000000000, trusted: true }
    ],
    providers: [
      { id: 'a', name: 'DeepSeek', localKey: true, localModels: 1, cloudModels: 0, cloudKey: false },
      showRelay ? { id: 'custom', name: 'Team Relay', localKey: true, localModels: 1, cloudModels: 2, cloudKey: false,
        customHost: 'relay.example.test:8443', differentAddress: true } :
        { id: 'b', name: 'OpenAI', localKey: false, localModels: 0, cloudModels: 2, cloudKey: true },
      { id: 'c', name: 'Local Gateway', localKey: true, localModels: 1, cloudModels: 0, cloudKey: false, excluded: true }
    ]
  };
  return <div className="settings-page settings-page--embedded" style={{ display: 'block', overflow: 'auto', background: 'var(--surface-canvas)' }}>
    <main className="settings-col" style={{ padding: '0 24px 24px' }}>
      <header className="settings-pane-title" style={{ margin: 0, paddingInline: 0 }}><h1>{t('账号与同步')}</h1></header>
      <SettingsContent><AccountSyncPane key={state} /></SettingsContent>
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
