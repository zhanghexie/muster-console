import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { dispatchTranscriptBinding } from '../../src/renderer/src/chatSurface/guiMessageView';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
applyTheme(builtinTheme(theme)!);

const snippet = [
  '标题：检查客户端代码块在窄栏里的显示。长句需要自然折行，读者可以直接看到每行的完整内容。下面还有一段带缩进的命令。',
  '',
  'if (ready) {',
  '  console.log("' + 'longUnbrokenIdentifier'.repeat(6) + '");',
  '}',
  '',
  '原始换行与缩进会保留。'
].join('\n');
const schedulerReply = dispatchTranscriptBinding('fixture').toDisplay({
  id: 'code-block', role: 'assistant', createdAt: 1, content: '', parts: [
    { kind: 'text', text: '我先确认一下内容。' },
    { kind: 'tool', toolCall: { id: 'fixture-tool', name: 'sessions.list', arguments: '{}', status: 'ok' } },
    { kind: 'text', text: '可以直接复制这段内容。\n\n```text\n' + snippet + '\n```' }
  ]
}, false);

createRoot(document.getElementById('root')!).render(
  <main style={{ padding: 16, minHeight: '100vh', background: 'var(--surface-canvas)' }}>
    <ChatMessageView quiet message={schedulerReply}
      avatarContext={{ surfaceKind: 'dispatch', workspaceAvatar: '◈', workspaceName: '验证工作区' }} />
    <section className="agent-chat-view" data-fixture-surface="gui" style={{ marginTop: 24 }}>
      <ChatMessageView quiet message={{ id: 'worker-code-block', role: 'assistant', createdAt: 1,
        content: '普通会话。\n\n```text\n' + 'longUnbrokenIdentifier'.repeat(6) + '\n```' }} />
    </section>
  </main>
);
