import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { GeneralPane } from '../../src/renderer/src/components/settings/GeneralPane';
import { setLiveThinkingOnly } from '../../src/renderer/src/thinkingDisplayPreference';
import { withoutDisplayThinking } from '../../src/shared/thinkingDisplay';
import type { AppConfig, ChatDisplayPart, ChatMessage } from '../../src/shared/types';

const thinking = { kind: 'thinking' as const, text: 'private thought' };
const text = { kind: 'text' as const, text: 'answer' };
const message: ChatMessage = { id: 'a', role: 'assistant', content: '', createdAt: Date.now(), parts: [thinking] };
const tool = (id: string, status: 'ok' | 'running' = 'ok'): ChatDisplayPart => ({
  kind: 'tool', toolCall: { id, name: 'bash', arguments: JSON.stringify({ command: id }), status }
});
afterEach(() => act(() => setLiveThinkingOnly(true)));

describe('thinking display preference', () => {
  it('defaults to enabled in General and toggles the saved draft', async () => {
    const set = vi.fn();
    render(<GeneralPane cfg={{} as AppConfig} set={set} />);
    const toggle = screen.getByRole('checkbox', { name: '只显示当前思考' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(set).toHaveBeenCalledWith({ liveThinkingOnly: false });
    fireEvent.click(screen.getByRole('button', { name: '查看全部提示' }));
    await waitFor(() => expect(screen.getByText('暂无功能提示')).toBeTruthy());
  });
  it('keeps a live completion badge until the turn enters history, where the setting controls raw thinking', () => {
    setLiveThinkingOnly(true);
    const view = render(<ChatMessageView message={message} streaming />);
    expect(view.container.querySelector('.thinking-card')).not.toBeNull();
    view.rerender(<ChatMessageView message={{ ...message, parts: [thinking, text] }} streaming />);
    expect(view.container.querySelector('.thinking-indicator-badge')?.textContent).toMatch(/^已思考/);
    expect(screen.getByText('answer')).toBeTruthy();
    view.rerender(<ChatMessageView message={message} collapsedTurn />);
    expect(view.container.querySelector('.thinking-card')).toBeNull();
    act(() => setLiveThinkingOnly(false));
    view.rerender(<ChatMessageView message={message} />);
    expect(view.container.querySelector('.thinking-card')).not.toBeNull();
    expect(view.container.querySelector('.thinking-title')?.textContent).toBe('正在思考中');
    expect(view.container.querySelectorAll('.thinking-orbit.is-history path')).toHaveLength(2);
    view.rerender(<ChatMessageView message={{ ...message, parts: undefined, thinking: 'old thought', content: 'answer' }} />);
    expect(view.container.querySelector('.thinking-card')).not.toBeNull();
    act(() => setLiveThinkingOnly(true));
    expect(view.container.querySelector('.thinking-card')).toBeNull();
  });
  it('shows a non-interactive status in place of the waiting placeholder during live thinking', () => {
    const view = render(<ChatMessageView message={message} streaming />);
    expect(view.container.querySelector('.thinking-orbit')).not.toBeNull();
    expect(view.container.querySelector('.chat-pending-lite')).toBeNull();
    expect(view.container.querySelector('.thinking-card details, .thinking-card summary, .thinking-card .thinking-body')).toBeNull();
    expect(screen.getByRole('status', { name: '思考中' })).toBeTruthy();
  });
  it('reuses the tool summary for live thinking and leaves a summary in chronological order', async () => {
    const first = tool('first');
    const second = tool('second', 'running');
    const view = render(<ChatMessageView message={{ ...message, parts: [first] }} streaming />);
    const group = view.container.querySelector<HTMLDetailsElement>('.tool-call-group-details')!;
    const summary = group.querySelector('summary')!;

    view.rerender(<ChatMessageView message={{ ...message, parts: [first, thinking] }} streaming />);
    expect(view.container.querySelectorAll('.chat-body > .turn-fold-item')).toHaveLength(1);
    expect(group.querySelector('summary')).toBe(summary);
    expect(summary.querySelector('.thinking-live-content')).toBeTruthy();
    fireEvent.click(summary);
    expect(group.open).toBe(true);
    expect(group.querySelectorAll('.thinking-live-content')).toHaveLength(1);

    view.rerender(<ChatMessageView message={{ ...message, parts: [first, thinking, second] }} streaming />);
    expect(view.container.querySelectorAll('.chat-body > .turn-fold-item')).toHaveLength(1);
    expect(group.open).toBe(true);
    await waitFor(() => expect(summary.querySelector('.tool-lite-detail')?.textContent).toBe('second'));
    const entries = [...group.querySelector('.tool-call-group-list')!.children];
    expect(entries.map(entry => entry.textContent)).toEqual([
      expect.stringContaining('first'), '进行了一段思考', expect.stringContaining('second')
    ]);
    expect(group.querySelector('.tool-call-group-list')?.textContent).not.toContain(thinking.text);

    view.rerender(<ChatMessageView
      message={{ ...message, parts: [first, thinking, tool('second'), text] }}
      collapsedTurn
    />);
    fireEvent.click(view.container.querySelector('.turn-fold')!);
    fireEvent.click(view.container.querySelector('.tool-call-group-details > summary')!);
    expect(screen.getByText('进行了一段思考')).toBeTruthy();
    expect(screen.getByText('answer')).toBeTruthy();
  });

  it('puts the call count before the preceding duration and leaves the live thought at full width', async () => {
    const view = render(<ChatMessageView message={message} streaming />);
    const header = view.container.querySelector('.thinking-card .thinking-indicator')!;
    const parts = [thinking, tool('first'), thinking, tool('second'), thinking];
    view.rerender(<ChatMessageView message={{ ...message, parts }} streaming />);
    const group = view.container.querySelector<HTMLDetailsElement>('.tool-call-group-details')!;
    const summary = group.querySelector('summary')!;
    const result = header.querySelector('.thinking-indicator-result')!;
    await waitFor(() => expect(result.textContent).toMatch(/^2 次工具调用 · 已思考 · \d+\.\ds$/));
    expect(group.open).toBe(false);
    expect(summary.querySelector('.thinking-indicator-live')).toBeTruthy();
    expect(summary.querySelector('.tool-call-group-count')).toBeNull();

    const count = screen.getByRole('button', { name: '2 次工具调用' });
    fireEvent.click(count);
    expect(count.getAttribute('aria-expanded')).toBe('true');
    expect(group.querySelectorAll('.tool-call-block')).toHaveLength(2);
    view.rerender(<ChatMessageView message={{ ...message, parts: [...parts, tool('third', 'running')] }} streaming />);
    expect(result.textContent).toMatch(/^3 次工具调用 · 已思考/);
    expect(summary.querySelector('.tool-lite-detail')?.textContent).toBe('third');
    expect(summary.querySelector('.tool-call-group-count')).toBeNull();

    const more = [...parts, tool('third'), thinking];
    view.rerender(<ChatMessageView message={{ ...message, parts: more }} streaming />);
    expect(group.open).toBe(true);
    expect(result.textContent).toMatch(/^3 次工具调用 · 已思考/);
    expect(summary.querySelector('.tool-call-group-count')).toBeNull();

    view.rerender(<ChatMessageView message={{ ...message, parts: more.filter(part => part.kind === 'tool') }} activityOnly />);
    await waitFor(() => expect(summary.querySelector('.thinking-indicator[data-complete]')).toBeTruthy());
    expect(view.container.querySelectorAll('.tool-call-group-count')).toHaveLength(1);
    expect(result.textContent).toMatch(/^3 次工具调用 · 已思考/);
    fireEvent.click(summary);
    expect(count.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the count and the saved thought independently expandable when the last item is a tool', async () => {
    setLiveThinkingOnly(false);
    const view = render(<ChatMessageView message={message} streaming />);
    const parts = [thinking, tool('first')];
    view.rerender(<ChatMessageView message={{ ...message, parts }} streaming />);
    const count = await screen.findByRole('button', { name: '1 次工具调用' });
    fireEvent.click(count);
    expect(view.container.querySelectorAll('.tool-call-block')).toHaveLength(1);
    expect(view.container.querySelector('.thinking-body')).toBeNull();
    fireEvent.click(view.container.querySelector('.thinking-card > summary')!);
    expect(view.container.querySelector('.thinking-card .thinking-body')?.textContent).toBe(thinking.text);
    view.rerender(<ChatMessageView message={{ ...message, parts }} activityOnly />);
    expect(view.container.querySelector('.turn-fold')).toBeNull();
    expect(view.container.querySelector('.tool-call-group-details')?.hasAttribute('open')).toBe(true);
    expect(count.isConnected).toBe(true);
    expect(count.getAttribute('aria-expanded')).toBe('true');
  });

  it('does not move counts across a text part or an inline card', async () => {
    const view = render(<ChatMessageView message={message} streaming />);
    const parts = [thinking, tool('first'), tool('second'), tool('third'), text, tool('fourth')];
    view.rerender(<ChatMessageView message={{ ...message, parts }} streaming
      inlineApproval={<div>待审批</div>} approvalAnchor={2} />);
    await waitFor(() => expect(view.container.querySelector('.thinking-card .thinking-indicator-result')?.textContent)
      .toMatch(/^1 次工具调用 · 已思考/));
    expect([...view.container.querySelectorAll('.tool-call-group-count')].map(el => el.textContent))
      .toEqual(['1 次工具调用', '2 次工具调用', '1 次工具调用']);
  });

  it('folds the activity row to the last segment: a following tool covers the thinking badge, a trailing thought keeps the tool count', async () => {
    const first = tool('first');
    const second = tool('second');
    // 思考收尾：追加正文后仍显示工具次数和思考时长。
    const view = render(<ChatMessageView message={{ ...message, parts: [first, second, thinking] }} streaming />);
    view.rerender(<ChatMessageView message={{ ...message, parts: [first, second, thinking, text] }} streaming />);
    const trailing = view.container.querySelector('.tool-call-group-details > summary')!;
    expect(trailing.querySelector('.thinking-indicator-badge')?.textContent).toMatch(/^已思考/);
    await waitFor(() => expect(trailing.querySelector('.thinking-indicator[data-complete]')).toBeTruthy());
    expect(trailing.querySelector('.tool-call-group-count')?.textContent).toBe('2 次工具调用');

    // 思考后紧接运行中工具：工具摘要覆盖徽章，而非追加在徽章后。
    view.rerender(<ChatMessageView message={{ ...message, parts: [first, thinking] }} streaming />);
    view.rerender(<ChatMessageView message={{ ...message, parts: [first, thinking, tool('third', 'running')] }} streaming />);
    const running = view.container.querySelector('.tool-call-group-details > summary')!;
    expect(running.querySelector('.thinking-indicator-badge')).toBeNull();
    expect(running.querySelector('.tool-call-group-count')?.textContent).toBe('2 次工具调用');
    expect(running.querySelector('.tool-lite-detail')?.textContent).toBe('third');

    // 工具完成后保留次数，不重复显示工具标签。
    view.rerender(<ChatMessageView message={{ ...message, parts: [first, thinking, tool('third'), text] }} streaming />);
    const done = view.container.querySelector('.tool-call-group-details > summary')!;
    expect(done.querySelector('.thinking-indicator-badge')).toBeNull();
    expect(done.textContent).toBe('2 次工具调用');
  });

  it('keeps historical thinking accessible inside the group when enabled and respects inline card boundaries', () => {
    setLiveThinkingOnly(false);
    const first = tool('first');
    const second = tool('second');
    const view = render(<ChatMessageView message={{ ...message, parts: [first, thinking, second] }} />);
    expect(view.container.querySelectorAll('.tool-call-group-details')).toHaveLength(1);
    fireEvent.click(view.container.querySelector('.tool-call-group-details > summary')!);
    fireEvent.click(screen.getByText('进行了一段思考'));
    expect(screen.getByText(thinking.text)).toBeTruthy();

    view.rerender(<ChatMessageView
      message={{ ...message, parts: [first, thinking, second] }}
      inlineApproval={<div>待审批</div>}
      approvalAnchor={1}
    />);
    expect(view.container.querySelectorAll('.tool-call-group-details')).toHaveLength(2);
    expect(screen.getByText('待审批').compareDocumentPosition(screen.getByText('正在思考中')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('projects only assistant thinking and adjusts card anchors without changing the source', () => {
    const input = [{ role: 'assistant', thinking: 'legacy', parts: [thinking, text, thinking], approval: { anchorPartIndex: 2 }, userQuestion: { anchorPartIndex: 3 } },
      { role: 'user', thinking: 'user value', parts: [thinking] }];
    const result = withoutDisplayThinking(input);
    expect(result[0].parts).toEqual([text]);
    expect(result[0].thinking).toBeUndefined();
    expect(result[0].approval?.anchorPartIndex).toBe(1);
    expect(result[0].userQuestion?.anchorPartIndex).toBe(1);
    expect(result[1]).toBe(input[1]);
    expect(input[0].parts).toHaveLength(3);
  });
});
