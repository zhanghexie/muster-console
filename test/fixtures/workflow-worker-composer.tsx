/** Offline geometry fixture: production CenterPanel, GUI chat and composer; fake IPC only. */
import './terminal-escape/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { StoreProvider } from '../../src/renderer/src/store';
import { CenterPanel } from '../../src/renderer/src/panels/CenterPanel';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

applyTheme(builtinTheme((new URLSearchParams(location.search).get('theme') ?? document.documentElement.dataset.fixtureTheme) === 'light' ? 'light' : 'dark')!);
const workspace = { id: 'composer-fixture', name: '离线输入区验证', path: '/fixture', openedAt: 1 };
const session = { id: 'fixture-worker', type: 'terminal', name: '示例 Worker', launchKind: 'agent', runtime: 'pi', workspaceId: workspace.id };
const values: Record<string, unknown> = {
  'workspaces.list': { workspaces: [workspace], activeWorkspaceId: workspace.id },
  'config.get': { workspaces: [workspace], activeWorkspaceId: workspace.id, locale: 'zh-CN' },
  'sessions.list': { sessions: [session], activeId: session.id },
  'runtimes.list': [{ id: 'pi', label: 'GUI Worker', surface: 'chat', available: true }],
  'workspaceFile.get': { workspaceId: workspace.id, config: {} },
  'workflow.navigation': { runs: [{ runId: 'fixture-run', name: '示例工作流' }], sessionOwners: { [session.id]: 'fixture-run' } },
  'agentSession.getHarnessModelSelections': {},
  'agentSession.historyRange': { messages: [], before: 0, total: 0, hasEarlier: false, busy: false },
  'agentSession.listPiModes': [],
  'workbenchNavigation.get': { nodes: [] },
};
const original = window.api;
function api(route = '', parent: any = original): any {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api(route ? `${route}.${String(key)}` : String(key), parent[key]),
    apply: (_, __, args) => Object.hasOwn(values, route) ? Promise.resolve(structuredClone(values[route])) : parent(...args)
  });
}
window.api = api();
createRoot(document.getElementById('root')!).render(<StoreProvider><KeybindingProvider>
  <div className="terminal-page" style={{ height: '100vh', overflow: 'hidden' }}><CenterPanel utilityPanel={null} onCloseUtilityPanel={() => {}} /></div>
</KeybindingProvider></StoreProvider>);
