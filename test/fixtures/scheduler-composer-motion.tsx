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
setInteractionPreferences({ scrollFeel: 'native', motion: 'system' });
const workspace = { id: 'composer-motion', name: '输入动效验证', path: '/fixture', openedAt: 1 };
const history = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user',
  createdAt: 1, content: i % 2 ? `### 已有回复 ${i}\n\n历史内容用于验证输入区让位时末尾同步移动。\n\n末尾阅读位置保持稳定。` : `已有问题 ${i}` }));
const listeners = new Map<string, Set<(value: unknown) => void>>();
const original = window.api;
const fixture = {
  accepted: [] as string[],
  reduced: () => setInteractionPreferences({ motion: 'reduced' }),
  emit(channel: string, value: unknown) { listeners.get(channel)?.forEach(fn => fn(value)); },
  offer() {
    this.emit('agent:message', { ...history[29], workspaceId: workspace.id,
      suggestedReplies: ['请继续核对这段回复', '请补充停滚前后的区别', '用一段话总结现象'] });
  },
  setBusy(busy: boolean) {
    this.emit('agent:done', { workspaceId: workspace.id, message: history[29], queuedNext: busy });
  },
  offerQuestion() {
    // Foreground projection deliberately has no text/tool parts. The card is
    // still actionable and must render in the legacy message-body path.
    this.emit('agent:message', { id: 'ask-visual-user', role: 'user', content: '请先向我确认下一步',
      createdAt: Date.now(), workspaceId: workspace.id });
    this.emit('agent:message', { id: 'ask-visual-card', role: 'assistant', content: '', createdAt: Date.now(),
      workspaceId: workspace.id, userQuestion: { questionId: 'ask-visual', status: 'pending', anchorPartIndex: 0,
        questions: [{ id: 'next-step', question: '接下来希望如何处理？', options: [{ label: '继续核对' }, { label: '稍后处理' }] }] } });
  }
};
(window as any).__composerMotion = fixture;
const defaults: Record<string, unknown> = {
  'workspaces.list': { workspaces: [workspace], activeWorkspaceId: workspace.id },
  'config.get': { workspaces: [workspace], activeWorkspaceId: workspace.id, locale: 'zh-CN' },
  'chat.state': { busy: false }, 'chat.getMode': null,
  'workspaceFile.get': { workspaceId: workspace.id, config: {} }
};
function api(route = '', parent: any = original): any {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api(route ? `${route}.${String(key)}` : String(key), parent[key]),
    apply: (_, __, args) => {
      if (route === 'on') {
        const [channel, callback] = args;
        const set = listeners.get(channel) ?? new Set(); listeners.set(channel, set); set.add(callback);
        return () => set.delete(callback);
      }
      if (route === 'chat.historyRange') {
        const [, cursor, limit = 120] = args;
        const end = cursor ?? history.length, before = Math.max(0, end - limit);
        return Promise.resolve({ messages: structuredClone(history.slice(before, end)), before, total: history.length, hasEarlier: before > 0 });
      }
      if (route === 'chat.send') {
        const text = String(args[0]); fixture.accepted.push(text);
        const message = { id: `sent-${fixture.accepted.length}`, role: 'user', content: text, createdAt: Date.now() };
        history.push(message);
        // Accepted IPC precedes the corresponding scheduler event, as in the app.
        setTimeout(() => fixture.emit('agent:message', { ...message, workspaceId: workspace.id }), 0);
        return Promise.resolve({ accepted: true });
      }
      return Object.hasOwn(defaults, route) ? Promise.resolve(structuredClone(defaults[route])) : parent(...args);
    }
  });
}
window.api = api();
localStorage.setItem('muster.agentPanelSize', JSON.stringify({ w: 780, h: 700 }));
function App() {
  const [slot, setSlot] = React.useState<HTMLDivElement | null>(null);
  return <StoreProvider><div className="main-view" style={{ height: '100vh' }}>
    <aside className="left-ws-slot" style={{ position: 'absolute', left: 12, bottom: 12, width: 228 }} ref={setSlot} />
    <AgentFloat wsStackSlot={slot} />
  </div></StoreProvider>;
}
createRoot(document.getElementById('root')!).render(<App />);
