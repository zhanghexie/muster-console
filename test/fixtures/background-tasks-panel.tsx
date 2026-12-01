import './terminal-escape/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import '../../src/renderer/src/styles/bgTasks.css';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { StoreProvider } from '../../src/renderer/src/store';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import type { BgTaskRecord } from '../../src/shared/backgroundTasks';

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
applyTheme(builtinTheme(theme)!);

const sessionId = 'ui-fixture';
const now = Date.now();
const shell: BgTaskRecord = { id: 'preview', parentSessionId: sessionId, kind: 'shell',
  label: '预览服务', detail: 'npm run dev', cwd: 'E:/Projects/works', status: 'running',
  createdAt: now - 12_000, unread: false, pendingDigest: false, wake: false };
const tasks: BgTaskRecord[] = [shell,
  { ...shell, id: 'build', label: '构建检查', detail: 'npm run build', status: 'error', exitCode: 3,
    createdAt: now - 21_000, endedAt: now - 18_000 },
  { ...shell, id: 'timer', kind: 'timer', label: '检查部署', detail: '检查部署进度', wakeAt: now + 90_000 },
  { ...shell, id: 'check', label: '更新前检查工作区中的所有依赖', detail: 'npm run check', status: 'done',
    createdAt: now - 84_000, endedAt: now - 77_000, unread: true },
  { ...shell, id: 'warmup', label: '预热脚本', detail: 'npm run warmup', status: 'cancelled',
    createdAt: now - 105_000, endedAt: now - 91_000 }
];
const api = window.api;
const overrides = {
  bgTasks: {
    list: async () => ({ tasks, messages: {} }),
    markRead: async () => {},
    subscribeMessages: async () => {},
    remove: async () => {}
  },
  pty: new Proxy(api.pty, {
    get(target, key, receiver) {
      if (key === 'getBuffer') return async (id: string) => id === 'bg-preview'
        ? '\u001b[32m✓\u001b[0m  Preview server ready\r\n\r\n  Local: http://localhost:5173/\r\n  Watching for file changes\r\n'
        : 'Build exited with code 3\r\n';
      return Reflect.get(target, key, receiver);
    }
  })
};
window.api = new Proxy(api, { get(target, key, receiver) { return Reflect.get(overrides, key) ?? Reflect.get(target, key, receiver); } });

createRoot(document.getElementById('root')!).render(
  <StoreProvider><KeybindingProvider>
    <main className="chat-surface-view" style={{ minHeight: '100vh', padding: 12, justifyContent: 'space-between',
      background: 'var(--surface-canvas)' }}>
      <ChatMessageView quiet message={{ id: 'reply', role: 'assistant', createdAt: now, content: '预览服务和构建检查已经放到后台。' }}
        avatarContext={{ surfaceKind: 'dispatch', workspaceAvatar: '◈' }} />
      <AgentComposer workspaceId="ui-verification-fixture" surfaceKind="dispatch" busy={false}
        onSend={async () => true} bgTasks={{ sessionId }} />
    </main>
  </KeybindingProvider></StoreProvider>
);
