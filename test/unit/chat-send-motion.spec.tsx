import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatSendMotion } from '../../src/renderer/src/chatSurface/useChatSendMotion';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';
import type { ChatMessage } from '../../src/shared/types';

const history: ChatMessage = { id: 'old', role: 'user', content: '请继续', createdAt: 1 };
const sent: ChatMessage = { ...history, id: 'new', createdAt: 2 };
const observed = new Map<Element, () => void>();
let bubbleWidth: number;
let skippedBubbleWidth: number | undefined;

function View({ sessionId = 'dispatch', active = true, accepted = true }: {
  sessionId?: string; active?: boolean; accepted?: boolean;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [messages, setMessages] = useState([history]);
  const begin = useChatSendMotion(root, sessionId, active, messages);
  return <div ref={setRoot} className="chat-surface-view">
    <div className="chat-list">
      {messages.filter(message => !message.queued).map(message => <div key={message.id} className="chat-turn-anchor" data-mid={message.id}>
        <div className="chat-msg user"><div className="chat-text">{message.content}</div></div>
      </div>)}
    </div>
    <div className="agent-chat-composer-wrap"><div className="composer-editable" data-empty="false" contentEditable /></div>
    <button onClick={() => begin(sent.content)?.(accepted)}>发送</button>
    <button onClick={() => setMessages([history, sent])}>收到会话记录</button>
    <button onClick={() => setMessages([history, { ...sent, queued: true }])}>收到排队条目</button>
  </div>;
}

beforeEach(() => {
  setInteractionPreferences({ motion: 'system' });
  observed.clear();
  bubbleWidth = 100;
  skippedBubbleWidth = undefined;
  vi.stubGlobal('ResizeObserver', class {
    private readonly targets = new Set<Element>();
    constructor(private readonly onResize: () => void) {}
    observe(target: Element) { this.targets.add(target); observed.set(target, this.onResize); }
    disconnect() { for (const target of this.targets) observed.delete(target); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.composer-editable')) return new DOMRect(80, 480, 640, 60);
    if (this.matches('.chat-text')) {
      const width = this.closest('[data-send-flight-target]') ? bubbleWidth : (skippedBubbleWidth ?? bubbleWidth);
      return new DOMRect(620, 360, width, 40);
    }
    return new DOMRect(0, 0, 800, 600);
  });
});

afterEach(() => {
  setInteractionPreferences({ motion: 'system' });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('只让本窗口直接发送后新提交的气泡从输入区飞入', () => {
  const { container } = render(<View />);
  expect(container.querySelector('.chat-send-flight')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  const flight = container.querySelector<HTMLElement>('.chat-send-flight')!;
  const copy = flight.querySelector<HTMLElement>('.chat-text')!;
  expect(flight.getAttribute('aria-hidden')).toBe('true');
  expect(copy.style.getPropertyValue('--chat-send-from-x')).toBe('-540px');
  expect(copy.style.getPropertyValue('--chat-send-from-y')).toBe('120px');
  const original = container.querySelector<HTMLElement>('[data-mid="new"] .chat-text')!;
  expect(original?.hasAttribute('data-send-animating')).toBe(true);
  fireEvent.animationEnd(copy);
  expect(container.querySelector('.chat-send-flight')).toBeNull();
  expect(original?.hasAttribute('data-send-animating')).toBe(false);
});

it('飞行前先排版新消息并按完整气泡宽度起飞，实际窗口改宽时直接交还原气泡', () => {
  skippedBubbleWidth = 88;
  bubbleWidth = 620;
  const { container } = render(<View />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  const row = container.querySelector<HTMLElement>('[data-mid="new"]')!;
  const original = row.querySelector<HTMLElement>('.chat-text')!;
  const flight = container.querySelector<HTMLElement>('.chat-send-flight')!;
  expect(flight.style.inlineSize).toBe('620px');
  expect(row.hasAttribute('data-send-flight-target')).toBe(true);

  // A subpixel change may occur while the window or transcript is settling.
  bubbleWidth = 619.5;
  act(() => observed.get(original)!());
  expect(flight.style.inlineSize).toBe('620px');
  expect(flight.isConnected).toBe(true);

  bubbleWidth = 430;
  act(() => observed.get(original)!());
  expect(flight.isConnected).toBe(false);
  expect(row.hasAttribute('data-send-flight-target')).toBe(false);
  expect(original.hasAttribute('data-send-animating')).toBe(false);
});

it('拒绝或排队时保持普通转写，停用面板立即释放在途动画', () => {
  const view = render(<View accepted={false} />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  expect(view.container.querySelector('.chat-send-flight')).toBeNull();
  view.unmount();

  const queued = render(<View />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到排队条目' }));
  expect(queued.container.querySelector('.chat-send-flight')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  expect(queued.container.querySelector('.chat-send-flight')).toBeNull();
  queued.unmount();

  const active = render(<View />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  expect(active.container.querySelector('.chat-send-flight')).toBeTruthy();
  active.rerender(<View active={false} />);
  expect(active.container.querySelector('.chat-send-flight, [data-send-animating]')).toBeNull();
});

it('切到减少动态效果会结束动画，下一次发送直接显示气泡', () => {
  const view = render(<View />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  expect(view.container.querySelector('.chat-send-flight')).toBeTruthy();
  act(() => setInteractionPreferences({ motion: 'reduced' }));
  expect(view.container.querySelector('.chat-send-flight')).toBeNull();
  view.unmount();

  const reduced = render(<View />);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByRole('button', { name: '收到会话记录' }));
  expect(reduced.container.querySelector('[data-mid="new"]')).toBeTruthy();
  expect(reduced.container.querySelector('.chat-send-flight, [data-send-animating]')).toBeNull();
});
