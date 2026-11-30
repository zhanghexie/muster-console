import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { StoreProvider } from '../../src/renderer/src/store';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
applyTheme(builtinTheme(theme)!);
const reply = { id: 'answer', role: 'assistant' as const, createdAt: 1, finishedAt: 2,
  content: '两个 Worker 已分别接手。验收时我会核对各自的测试结果。' };

const root = createRoot(document.getElementById('root')!);
function renderActivity(activity: 'foreground' | 'background' | 'idle') {
  root.render(<StoreProvider><main style={{ padding: 12, minHeight: '100vh', background: 'var(--bg-panel)' }}>
    <ChatMessageView message={reply} quiet />
    <AgentComposer workspaceId="ui-verification-fixture" surfaceKind="dispatch" busy={activity !== 'idle'} schedulerBackground={activity === 'background'}
      mode="default" onModeChange={() => {}} allowImages chatStatus={{ modelLabel: 'Core', usage: { tokens: 12000, contextWindow: 128000 } }}
      onClear={async () => {}} onSend={async () => true} onStop={() => renderActivity('idle')} />
  </main></StoreProvider>);
}

window.addEventListener('fixture:start-background', () => renderActivity('background'));
renderActivity('foreground');
