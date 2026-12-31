import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@workbench/src/renderer/src/i18n';
import { ChatMessageView } from '@workbench/src/renderer/src/components/ChatMessageView';
import { toDisplayMessage } from '@workbench/src/renderer/src/chatSurface/guiMessageView';
import { createGuiUserMessage } from '@workbench/src/shared/guiWorker';
import { applyTheme } from '@workbench/src/renderer/src/theme';
import { builtinTheme } from '@workbench/src/shared/theme';
const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
applyTheme(builtinTheme(theme)!);
const wake = toDisplayMessage(createGuiUserMessage({ id: 'wake', ts: 1, host: true,
  text: '【宿主收信提醒】邮箱收到 12 封新信。请用 host.mail.read 批量读取未读正文。hasMore=true 时按 nextCursor 续收，hasMore=false 或 reason=empty 时结束本次读取。提醒不代表信件已读或任务完成。' }));
const events = ['【编排事件 · 12 条】', ...Array.from({ length: 12 }, (_, i) =>
  `- 第 ${i + 1} 项任务已提交，等待核对。\n  ${'job-'.repeat(24)}${i + 1}`)].join('\n');
createRoot(document.getElementById('root')!).render(<main style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignContent: 'start', gap: 16, padding: 20, background: 'var(--surface-canvas)', minHeight: '100vh' }}>
  <ChatMessageView quiet message={{ id: 'u', role: 'user', content: '请核对长报告与最新结论。', createdAt: 1 }} />
  <section data-case="mailbox"><ChatMessageView quiet timeLabel="10:12" message={wake} /></section>
  <section data-case="normal"><ChatMessageView quiet message={{ id: 'a', role: 'assistant', content: '已收到报告，正在核对最新结论。', createdAt: 1 }} /></section>
  <section data-case="events"><ChatMessageView quiet timeLabel="10:14" message={{ id: 'events', role: 'user', host: true, content: events, createdAt: 2 }} /></section>
  <ChatMessageView quiet message={{ id: 'b', role: 'assistant', content: '12 项任务都已核对完成。', createdAt: 3 }} />
</main>);
