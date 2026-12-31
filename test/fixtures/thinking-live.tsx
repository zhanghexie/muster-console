import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@workbench/src/renderer/src/i18n';
import { ChatMessageView } from '@workbench/src/renderer/src/components/ChatMessageView';
import { applyTheme } from '@workbench/src/renderer/src/theme';
import { setLiveThinkingOnly } from '@workbench/src/renderer/src/thinkingDisplayPreference';
import { builtinTheme } from '@workbench/src/shared/theme';
import type { ChatDisplayPart, ChatMessage } from '@workbench/src/shared/types';

applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);

function tool(id: string, command: string, status: 'ok' | 'running'): ChatDisplayPart {
  return { kind: 'tool', toolCall: { id, name: 'bash', arguments: JSON.stringify({ command }), status } };
}

interface ThinkingFixture {
  push(delta: string): void;
  finish(): void;
  narrow(): void;
  startToolGroup(afterThought?: boolean): void;
  startThinkingInGroup(): void;
  startNextTool(): void;
  keepHistory(keep: boolean): void;
  restart(): void;
}

const createdAt = Date.now();
const prompt: ChatMessage = { id: 'prompt', role: 'user', content: '请检查当前改动，并确认测试通过。', createdAt };
const reply: ChatMessage = { id: 'reply', role: 'assistant', content: '已列出需要验证的行为。', createdAt };

function Fixture(): React.JSX.Element {
  const [thought, setThought] = React.useState('');
  const [complete, setComplete] = React.useState(false);
  const [narrow, setNarrow] = React.useState(false);
  const [toolStage, setToolStage] = React.useState(0);
  const [afterThought, setAfterThought] = React.useState(false);
  const [run, setRun] = React.useState(0);
  const [keepHistory, setKeepHistory] = React.useState(false);
  React.useLayoutEffect(() => {
    (window as Window & { thinkingFixture?: ThinkingFixture }).thinkingFixture = {
      push: delta => setThought(text => text + delta),
      finish: () => setComplete(true),
      narrow: () => setNarrow(value => !value),
      startToolGroup: (afterThought = false) => {
        if (!afterThought) setRun(value => value + 1);
        setAfterThought(afterThought);
        setThought('');
        setComplete(false);
        setToolStage(1);
      },
      startThinkingInGroup: () => setToolStage(2),
      startNextTool: () => setToolStage(3),
      keepHistory: keep => { setLiveThinkingOnly(!keep); setKeepHistory(keep); },
      restart: () => { setRun(value => value + 1); setThought(''); setComplete(false); setToolStage(0); }
    };
  }, []);

  const parts: ChatDisplayPart[] = [];
  if (afterThought && toolStage > 0) parts.push({ kind: 'thinking', text: '' });
  if (toolStage >= 1) parts.push(tool('first', 'git status', 'ok'));
  if (toolStage !== 1 && (!complete || keepHistory)) parts.push({ kind: 'thinking', text: thought });
  if (toolStage >= 3) parts.push(tool('second', 'npm test', 'running'));
  const message: ChatMessage = {
    id: `live-thinking-${run}`, role: 'assistant', content: '', createdAt, parts
  };
  return <main style={{ minHeight: '100vh', padding: 24, background: 'var(--surface-canvas)', color: 'var(--fg-primary)' }}>
    <div style={{ maxWidth: 840, margin: 'auto' }}>
      <div data-testid="previous-content"><ChatMessageView message={prompt} quiet /></div>
      <div data-testid="message-width" style={{ width: narrow ? 'min(100%, 230px)' : '100%', marginBlock: 12 }}>
        <ChatMessageView key={message.id} message={message} streaming={!complete} activityOnly={complete} quiet />
      </div>
      <div data-testid="following-content"><ChatMessageView message={reply} quiet /></div>
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
