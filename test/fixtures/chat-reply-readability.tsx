import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';

applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);
const answer = [
  '这次需要确认 **两种布局**。正文每行要便于阅读，表格说明可以利用整列空间，窄窗里也要能读完一句话。',
  '可以先读结论，再按任务逐项确认。',
  '## 验收建议',
  '| 任务 | 验收条件 |\n| --- | --- |\n' +
  '| 第一步 | 在并排打开两个编辑窗口的情况下仍然可以读完这条很长的中文说明并且不需要来回拖动表格才能看到句子的末尾。 |\n' +
  '| 第二步 | 缩窄窗口后重新检查文字换行。 |',
  '| 项目 | 标识符 |\n| --- | --- |\n| 本地 | ' + 'LongIdentifier'.repeat(7) + ' |'
].join('\n\n');

createRoot(document.getElementById('root')!).render(
  <main className="agent-chat-view" style={{ background: 'var(--surface-canvas)' }}>
    <div className="chat-surface-view">
      <div className="chat-list">
        <div className="agent-chat-col">
          <ChatMessageView quiet activityOnly message={{
            id: 'readability', role: 'assistant', createdAt: 1, content: '', parts: [
              { kind: 'text', text: '我先检查宽窗与窄窗的排版。' },
              { kind: 'tool', toolCall: { id: 'check', name: 'check', arguments: '{}', status: 'ok' } },
              { kind: 'text', text: answer }
            ]
          }} />
        </div>
      </div>
    </div>
  </main>
);
