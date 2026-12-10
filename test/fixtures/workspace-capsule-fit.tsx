import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { StoreProvider } from '../../src/renderer/src/store';
import { AgentFloat } from '../../src/renderer/src/panels/AgentFloat';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);
const workspace = { id: 'capsule-fit', name: '工作区示例 Alpha', path: '/fixture', openedAt: 1 };
const listeners = new Map<string, Set<(value: unknown) => void>>();
const original = window.api;
const defaults: Record<string, unknown> = {
  'workspaces.list': { workspaces: [workspace], activeWorkspaceId: workspace.id },
  'config.get': { workspaces: [workspace], activeWorkspaceId: workspace.id, locale: 'zh-CN' },
  'chat.state': { busy: false },
  'chat.historyRange': { messages: [], before: 0, total: 0, hasEarlier: false },
  'workspaceFile.get': { workspaceId: workspace.id, config: {} }
};
function api(route = '', parent: any = original): any {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api(route ? `${route}.${String(key)}` : String(key), parent[key]),
    apply: (_, __, args) => {
      if (route === 'on') {
        const [channel, callback] = args;
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set);
        set.add(callback);
        return () => set.delete(callback);
      }
      return Object.hasOwn(defaults, route) ? Promise.resolve(structuredClone(defaults[route])) : parent(...args);
    }
  });
}
window.api = api();
(window as any).__capsuleFixture = {
  status(status: string, text: string) {
    listeners.get('ui:bubble')?.forEach(fn => fn({ workspaceId: workspace.id, status, text }));
  }
};
function App() {
  const [slot, setSlot] = React.useState<HTMLDivElement | null>(null);
  // App.tsx uses the floating stack at this breakpoint, not the sidebar portal.
  const narrow = matchMedia('(max-width: 820px)').matches;
  return <StoreProvider><div className="main-view" style={{ height: '100vh', background: 'var(--bg-panel)' }}>
    {!narrow && <aside className="left-ws-slot" style={{ position: 'absolute', left: 12, bottom: 12, width: 240 }} ref={setSlot} />}
    <AgentFloat wsStackSlot={narrow ? null : slot} stackInline={narrow} />
  </div></StoreProvider>;
}
createRoot(document.getElementById('root')!).render(<App />);
