import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { StoreProvider } from '../../src/renderer/src/store';
import { AgentFloat } from '../../src/renderer/src/panels/AgentFloat';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';

const query = new URLSearchParams(location.search);
applyTheme(builtinTheme(query.get('theme') === 'light' ? 'light' : 'dark')!);
setInteractionPreferences({ scrollFeel: 'native' });
const workspace = { id: 'scheduler-scroll', name: '调度滚动夹具', path: '/fixture', openedAt: 1 };
const paragraphs = Array.from({ length: 8 }, (_, i) => `第 ${i} 段：原生滚轮历史阅读，保持视口与测量一致。`).join('\n\n');
const diagram = '```mermaid\nflowchart LR\n A[历史] --> B[阅读]\n```';
const history = Array.from({ length: 600 }, (_, i) => ({
  id: `m${i}`,
  role: i % 2 ? 'assistant' : 'user',
  createdAt: Date.now(),
  content: i % 2 ? `### 回复 ${i}\n\n${paragraphs}\n\n${diagram}` : `问题 ${i}`
}));
const original = window.api;
const defaults: Record<string, unknown> = {
  'workspaces.list': { workspaces: [workspace], activeWorkspaceId: workspace.id },
  'config.get': { workspaces: [workspace], activeWorkspaceId: workspace.id, locale: 'zh-CN' },
  'chat.state': { busy: false },
  'chat.getMode': null,
  'workspaceFile.get': { workspaceId: workspace.id, config: {} }
};
function api(route = '', parent: any = original): any {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api(route ? `${route}.${String(key)}` : String(key), parent[key]),
    apply: (_, __, args) => {
      if (route === 'chat.historyRange') {
        const [, cursor, limit = 100, target] = args;
        const end = target ? Math.min(history.length, Number(String(target).slice(1)) + Math.floor(limit / 2)) : cursor ?? history.length;
        const before = Math.max(0, end - limit);
        return Promise.resolve({ messages: structuredClone(history.slice(before, end)), before, total: history.length, hasEarlier: before > 0 });
      }
      return Object.hasOwn(defaults, route) ? Promise.resolve(structuredClone(defaults[route])) : parent(...args);
    }
  });
}
window.api = api();
localStorage.setItem('muster.agentPanelSize', JSON.stringify({ w: 780, h: 700 }));

function App() {
  const [slot, setSlot] = React.useState<HTMLDivElement | null>(null);
  return <StoreProvider>
    <div className="main-view" style={{ height: '100vh' }}>
      <aside className="left-ws-slot" style={{ position: 'absolute', left: 12, bottom: 12, width: 228 }} ref={setSlot} />
      <AgentFloat wsStackSlot={slot} />
    </div>
  </StoreProvider>;
}
createRoot(document.getElementById('root')!).render(<App />);
