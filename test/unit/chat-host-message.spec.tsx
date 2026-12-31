/**
 * 宿主系统事件条渲染契约：
 * 宿主消息逐条展开原文，保留宿主身份与时间，不划分用户回合。
 * 背景：编排事件 / sessions.message 审计副本曾套用户气泡，左侧大片空白。
 * 运行: npx vitest run test/unit/chat-host-message.spec.tsx
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { ChatTranscript } from '../../src/renderer/src/chatSurface/ChatTranscript';
import type { ChatMessage } from '../../src/shared/types';
import type { TranscriptModelBinding } from '../../src/renderer/src/chatSurface/ChatTranscript';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { currentApiMock } from './helpers/api-mock';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

function msg(partial: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    role: 'user',
    content: '【编排事件 · 1 条】\n- [提交落树]：commit: fix(ui): adjust workspace badge (0123456)',
    createdAt: Date.now(),
    ...partial
  };
}

const model: TranscriptModelBinding<ChatMessage> = {
  toDisplay: (m) => m
};

describe('ChatMessageView 宿主系统事件条', () => {
  it('旧版宿主消息默认仅显示身份和类型，点击才挂载原文', () => {
    const { container } = render(
      <ChatMessageView message={msg({ host: true })} quiet timeLabel="19:11" />
    );
    const el = container.querySelector('.chat-msg');
    expect(el?.classList.contains('is-host')).toBe(true);
    expect(el?.classList.contains('host')).toBe(true);
    expect(el?.classList.contains('user')).toBe(false);
    expect(el?.classList.contains('assistant')).toBe(false);
    const avatar = screen.getByRole('img', { name: '宿主' });
    expect(avatar.getAttribute('data-avatar-sender')).toBe('host');
    expect(container.querySelector('.chat-time')?.textContent).toBe('19:11');
    expect(screen.queryByText(/\[提交落树\]/)).toBeNull();
    expect(el?.querySelector('.chat-text')).toBeNull();
    const trigger = el!.querySelector('summary')!;
    expect(trigger.textContent).toBe('编排事件');
    fireEvent.click(avatar);
    expect(el?.querySelector('.chat-text')?.textContent).toBe(msg({}).content);
    expect(screen.queryByText('我')).toBeNull();
  });

  it('分段提醒按原顺序展示纯文本，逐条开合，Esc 只收当前条并回焦', async () => {
    const api = currentApiMock();
    const first = '【宿主收信提醒】邮箱收到 12 封新信。';
    const second = '\n# 只读原文\n[不要转链接](https://example.org/)';
    const wake = msg({ id: 'h1', host: true, content: first + second,
      parts: [{ kind: 'text', text: first }, { kind: 'text', text: second }] });
    const next = msg({ id: 'h2', host: true, content: '【任意内容不能变成标题】第二条详情' });
    const outer = vi.fn();
    const { container, rerender } = render(<div onKeyDown={outer}>
      <ChatMessageView message={wake} quiet /><ChatMessageView message={next} quiet />
    </div>);
    const [one, two] = container.querySelectorAll('summary');
    expect(one.textContent).toBe('收信提醒');
    expect(two.textContent).toBe('提醒');
    expect(container.textContent).not.toMatch(/邮箱收到|详情|任意内容/);
    fireEvent.click(one);
    expect(container.querySelector('.chat-text')?.textContent).toBe(first + second);
    expect(container.querySelector('a, h1, .md-body')).toBeNull();
    expect(screen.queryByText(/第二条详情/)).toBeNull();
    fireEvent.click(two);
    const text = screen.getByText(/第二条详情/);
    fireEvent.click(text);
    expect(container.querySelectorAll('details[open]')).toHaveLength(2);
    fireEvent.keyDown(text, { key: 'Escape' });
    expect(document.activeElement).toBe(two);
    expect(outer).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/第二条详情/)).toBeNull());
    expect(container.querySelector('.chat-text')?.textContent).toBe(first + second);
    expect(api.mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
    rerender(<div onKeyDown={outer}><ChatMessageView message={next} quiet /></div>);
    expect(container.querySelector('details[open], .chat-text')).toBeNull();
  });

  it('提醒折叠时仍可撤回排队消息，切换语言不改原文，用户输入同名前缀不折叠', () => {
    const cancel = vi.fn();
    const content = '【宿主收信提醒】请查收。';
    const { container } = render(<>
      <ChatMessageView message={msg({ id: 'queued', host: true, content, queued: true })} onCancelQueued={cancel} />
      <ChatMessageView message={msg({ id: 'human', content })} />
    </>);
    expect(container.querySelectorAll('details')).toHaveLength(1);
    expect(container.querySelector('.user .chat-text')?.textContent).toBe(content);
    expect(container.querySelector('.is-host .chat-text')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '撤回' }));
    expect(cancel).toHaveBeenCalledWith('queued');
    try {
      act(() => { applyLocaleSetting('en'); });
      const trigger = container.querySelector('summary')!;
      expect(trigger.textContent).toBe('Mail reminder');
      expect(screen.getByRole('img', { name: 'Host' }).getAttribute('title')).toBe('Host');
      fireEvent.click(trigger);
      expect(container.querySelector('.is-host .chat-text')?.textContent).toBe(content);
    } finally {
      act(() => { applyLocaleSetting('zh-CN'); });
    }
  });

  it('透明模式的迟到预览留在同一折叠区，展开后只有一个滚动区', async () => {
    const submitted = '<muster_host_context source="automatic">\n自动说明\n</muster_host_context>\n\n实际提醒';
    let complete!: (text: string) => void;
    const load = vi.fn(() => new Promise<string>(resolve => { complete = resolve; }));
    const { container } = render(<ChatMessageView quiet
      message={msg({ host: true, content: '实际提醒' })}
      engineInputRef="host-input" loadEngineInput={load} />);
    expect(load).toHaveBeenCalledExactlyOnceWith('m1', 'host-input');
    await act(async () => { complete(submitted); });
    expect(container.textContent).not.toContain('实际提醒');
    expect(container.querySelector('.harness-input, .harness-input-label')).toBeNull();
    fireEvent.click(container.querySelector('summary')!);
    expect(screen.getByText(/已隐藏宿主自动说明/)).toBeTruthy();
    expect(container.querySelector('.chat-disclosure-scroll')?.textContent).toContain('实际提醒');
    expect(container.querySelector('.chat-disclosure-scroll pre')).toBeNull();
    expect(container.textContent).not.toContain('muster_host_context');
  });

  it('普通用户消息 → user 缩进类、无 is-host、显示「我」（非 quiet）', () => {
    const { container } = render(<ChatMessageView message={msg({})} />);
    const el = container.querySelector('.chat-msg');
    expect(el?.classList.contains('user')).toBe(true);
    expect(el?.classList.contains('is-host')).toBe(false);
    expect(el?.classList.contains('host')).toBe(false);
    expect(screen.queryByRole('img', { name: '宿主' })).toBeNull();
    expect(screen.getByText('我')).toBeTruthy();
  });

  it('quiet 普通用户消息 → 仍带 user 缩进类、无角色行', () => {
    const { container } = render(<ChatMessageView message={msg({})} quiet />);
    const el = container.querySelector('.chat-msg');
    expect(el?.classList.contains('user')).toBe(true);
    expect(el?.classList.contains('is-host')).toBe(false);
    expect(screen.queryByRole('img', { name: '宿主' })).toBeNull();
    expect(screen.queryByText('我')).toBeNull();
  });
});

describe('ChatTranscript 宿主消息不分用户回合', () => {
  it('宿主通栏且不进历史停靠点；用户消息仍缩进并可右键出历史', () => {
    const host = msg({
      id: 'h1',
      host: true,
      content: '【审计副本】sessions.message 已直投',
      parts: [{ kind: 'text', text: '【审计副本】sessions.message 已直投' }]
    });
    const user = msg({
      id: 'u1',
      content: '请改布局',
      parts: [{ kind: 'text', text: '请改布局' }]
    });
    const { container } = render(
      <ChatTranscript
        busy={false}
        sessionId="s-host"
        model={model}
        messages={[host, user]}
      />
    );
    const hostAnchor = container.querySelector('[data-mid="h1"]');
    const userAnchor = container.querySelector('[data-mid="u1"]');
    expect(hostAnchor?.getAttribute('data-role')).toBe('host');
    expect(hostAnchor?.className).not.toContain('is-history-trigger');
    expect(hostAnchor?.querySelector('.chat-msg')?.classList.contains('is-host')).toBe(true);
    expect(hostAnchor?.querySelector('.chat-msg')?.classList.contains('user')).toBe(false);

    expect(userAnchor?.getAttribute('data-role')).toBe('user');
    expect(userAnchor?.className).toContain('is-history-trigger');
    expect(userAnchor?.querySelector('.chat-msg')?.classList.contains('user')).toBe(true);
    expect(userAnchor?.querySelector('.chat-msg')?.classList.contains('is-host')).toBe(false);
  });
});
