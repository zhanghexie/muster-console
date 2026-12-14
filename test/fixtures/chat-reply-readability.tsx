import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { MarkdownBody } from '../../src/renderer/src/components/MarkdownBody';
import { dispatchTranscriptBinding } from '../../src/renderer/src/chatSurface/guiMessageView';
import type { ChatMessage } from '../../src/shared/types';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);
const answer = [
  '这次需要确认 **两种布局**。正文每行要便于阅读，表格说明可以利用整列空间，窄窗里也要能读完一句话。长段落应该在同样的位置折行。',
  '可以先读结论，再按任务逐项确认。',
  '## 验收建议',
  '| 任务 | 验收条件 |\n| --- | --- |\n' +
  '| 第一步 | 在并排打开两个编辑窗口的情况下仍然可以读完这条很长的中文说明并且不需要来回拖动表格才能看到句子的末尾。 |\n' +
  '| 第二步 | 缩窄窗口后重新检查文字换行。 |',
  '| 项目 | 标识符 |\n| --- | --- |\n| 本地 | ' + 'LongIdentifier'.repeat(7) + ' |'
].join('\n\n');
const message: ChatMessage = {
  id: 'readability', role: 'assistant', createdAt: 1, content: '', parts: [
    { kind: 'text', text: '我先检查宽窗与窄窗的排版。' },
    { kind: 'tool', toolCall: { id: 'check', name: 'check', arguments: '{}', status: 'ok' } },
    { kind: 'text', text: answer }
  ]
};

createRoot(document.getElementById('root')!).render(
  <main className="chat-surface-view" style={{ height: '100%', background: 'var(--surface-canvas)' }}>
    <div className="chat-list">
      <div className="agent-chat-col">
        <section className="agent-chat-view" style={{ height: 'auto' }}>
          <ChatMessageView quiet activityOnly message={message} />
        </section>
        <ChatMessageView quiet message={dispatchTranscriptBinding('fixture').toDisplay(message, false)}
          avatarContext={{ surfaceKind: 'dispatch', workspaceAvatar: '◈', workspaceName: '验证工作区' }} />
        <MarkdownBody className="file-editor-md-body" text={'| 文件预览 | 样式 |\n| --- | --- |\n| Markdown | 表格 |'} />
      </div>
    </div>
  </main>
);
