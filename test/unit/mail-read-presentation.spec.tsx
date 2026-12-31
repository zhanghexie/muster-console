import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { readMailPresentations } from '../../src/shared/mailReadPresentation';
import { ReadMailCards } from '../../src/renderer/src/components/ReadMailCards';
import { applyLocaleSetting } from '../../src/shared/i18n';
import type { ToolCallRecord } from '../../src/shared/types';
import { createCodexStreamState, mapCodexEvent } from '../../src/main/agentSession/drivers/codex/streamMap';
import { CodexAppServerEventMapper } from '../../src/main/agentSession/drivers/codex/appServerEvents';
import { toDisplayToolCall } from '../../src/renderer/src/chatSurface/guiToolDisplay';
import type { CodexThreadEvent } from '../../src/main/agentSession/drivers/codex/protocol';
import { toDisplayMessage } from '../../src/renderer/src/chatSurface/guiMessageView';
import { guiMessageText } from '../../src/shared/guiWorker';
import { withoutDisplayThinking } from '../../src/shared/thinkingDisplay';
import { cloneOrchestratorForkMessage, toOrchestratorForkSeeds } from '../../src/shared/orchestratorFork';
import { currentApiMock } from './helpers/api-mock';

const letter = { id: 'mail-one', mailboxWorkspaceId: 'ws', from: 'child', fromName: '星探', read: true,
  text: '已经核对三个文件。\n请查看第二项。', offset: 0, nextOffset: null,
  sourceAgent: { sessionId: 'child', name: '星探', characterId: 'scout' } };
const call = (data: unknown): ToolCallRecord => ({ id: 'read', name: 'sessions.readMessages', arguments: '{}', status: 'ok', result: JSON.stringify(data) });
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-mail-read] summary')];
const openFirst = (container: HTMLElement) => fireEvent.click(rows(container)[0]!);
describe('逐封查看来信', () => {
  it('默认只呈现发件人和方向，独立展开，点正文不关闭，Esc 只收当前信并回焦', async () => {
    const api = currentApiMock();
    const pages = readMailPresentations([call({ messages: [
      { ...letter, subject: '第一封主题' },
      { ...letter, id: 'mail-two', subject: '第二封主题', text: '第二段正文' },
    ] })]);
    const outerKey = vi.fn();
    const { container, rerender } = render(<div onKeyDown={outerKey}><ReadMailCards pages={pages} /></div>);
    const [first, second] = rows(container);
    expect(rows(container)).toHaveLength(2);
    expect(first!.textContent).toBe('星探 来信');
    expect(container.textContent).not.toMatch(/主题|正文|核对三个文件/);
    expect(container.querySelector('.read-mail-letter, .md-body, [role="status"]')).toBeNull();
    fireEvent.click(first!);
    expect(screen.getByText('第一封主题')).toBeTruthy();
    expect(screen.queryByText('第二封主题')).toBeNull();
    fireEvent.click(second!);
    const secondText = screen.getByText('第二段正文');
    fireEvent.click(secondText);
    expect(container.querySelectorAll('details[open]')).toHaveLength(2);
    const third = { ...pages[0]!, key: 'third', subject: '新信' };
    rerender(<div onKeyDown={outerKey}><ReadMailCards pages={[...pages, third]} /></div>);
    expect(screen.queryByText('新信')).toBeNull();
    expect(container.querySelectorAll('details[open]')).toHaveLength(2);
    fireEvent.keyDown(secondText, { key: 'Escape' });
    expect(document.activeElement).toBe(second);
    expect(outerKey).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('第二段正文')).toBeNull());
    expect(screen.getByText('第一封主题')).toBeTruthy();
    fireEvent.click(first!);
    await waitFor(() => expect(container.querySelector('.md-body')).toBeNull());
    expect(api.mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
  });

  it('翻阅历史和悬停均不补取正文，打开时合并并发请求，失败回退存档，重开可重试', async () => {
    const api = currentApiMock();
    let resolve!: (value: string | null) => void;
    api.override('sessions.readMailBody', () => new Promise<string | null>(done => { resolve = done; }));
    const pages = readMailPresentations([call({ ...letter, id: 'm-72', offset: 8, nextOffset: 15 })]);
    const { container } = render(<ReadMailCards pages={pages} />);
    const summary = rows(container)[0]!;
    fireEvent.mouseEnter(summary);
    await act(async () => {});
    const read = api.mockOf('sessions.readMailBody');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(summary);
    expect(screen.getByRole('status').textContent).toBe('正在读取信件正文…');
    expect(container.querySelector('.md-body')).toBeNull();
    fireEvent.click(summary);
    fireEvent.click(summary);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    await act(async () => resolve(null));
    expect(screen.getByRole('status').textContent).toBe('完整信件正文暂不可用');
    expect(container.querySelector('.read-mail-letter-body')?.textContent).toBe(letter.text);
    fireEvent.click(summary);
    read.mockResolvedValue('重试后的完整正文');
    fireEvent.click(summary);
    expect(await screen.findByText('重试后的完整正文')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(summary);
    await waitFor(() => expect(container.querySelector('.md-body')).toBeNull());
    fireEvent.click(summary);
    expect(screen.getByText('重试后的完整正文')).toBeTruthy();
    expect(api.mockOf('sessions.readMailBody')).toHaveBeenCalledTimes(2);
  });

  it('宿主来信用宿主图标，同名代理保留职业头像，点击图标只打开对应信件', () => {
    const pages = readMailPresentations([call({ messages: [
      { id: 'mail-host', from: 'host', read: true, text: '任务状态已更新。' },
      { ...letter, sourceAgent: { ...letter.sourceAgent, name: 'host' } },
    ] })]);
    const { container } = render(<ReadMailCards pages={pages} />);
    const [host, agent] = rows(container);
    expect(host.textContent).toBe('宿主 来信');
    const avatar = host.querySelector('[data-avatar-sender="host"]')!;
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
    expect(avatar.querySelector('img')).toBeNull();
    expect(agent.textContent).toBe('host 来信');
    expect(agent.querySelector('[data-avatar-sender="agent"] img')).not.toBeNull();
    expect(container.textContent).not.toContain('任务状态已更新。');
    fireEvent.click(avatar.querySelector('svg')!);
    expect(screen.getByText('任务状态已更新。')).toBeTruthy();
    expect(container.querySelectorAll('details[open]')).toHaveLength(1);
    try {
      act(() => { applyLocaleSetting('en'); });
      expect(host.textContent).toBe('Mail from Host');
      expect(avatar.getAttribute('title')).toBe('Host');
      expect(agent.textContent).toBe('Mail from host');
      expect(screen.getByText('任务状态已更新。')).toBeTruthy();
    } finally { act(() => { applyLocaleSetting('zh-CN'); }); }
  });

  it('切换语言时只翻译调度身份和匹配角色的任务名冠名', async () => {
    const pages = readMailPresentations([call({ messages: [
      { ...letter, id: 'dispatcher', from: 'orchestrator:ws', fromName: '调度', sourceAgent: undefined },
      { ...letter, id: 'worker', sourceAgent: { sessionId: 'qa', characterId: 'pixel', name: '像素 · 收藏验收' } },
      { ...letter, id: 'custom', sourceAgent: { sessionId: 'custom', name: '调度' } },
      { ...letter, id: 'other', sourceAgent: { sessionId: 'other', characterId: 'scout', name: '像素 · 设计' } },
    ] })]);
    const original = structuredClone(pages);
    const { container } = render(<ReadMailCards pages={pages} />);
    try {
      act(() => { applyLocaleSetting('en'); });
      expect(rows(container).map(row => row.textContent)).toEqual([
        'Mail from Dispatcher', 'Mail from Pixel · 收藏验收', 'Mail from 调度', 'Mail from 像素 · 设计',
      ]);
      act(() => { applyLocaleSetting('zh-CN'); });
      expect(rows(container)[1]?.textContent).toBe('像素 · 收藏验收 来信');
      expect(pages).toEqual(original);
    } finally { act(() => { applyLocaleSetting('zh-CN'); }); }
  });
  it('宿主附加的来信不依赖 Harness 工具名称或结果，历史折叠不重复', async () => {
    const page = readMailPresentations([call({ messages: [letter] })]);
    const gui = { id: 'gui', role: 'assistant' as const, ts: 1,
      parts: [{ kind: 'tool' as const, tool: { id: 'x', name: 'Read mail', input: {}, status: 'ok' as const, output: '' } },
        { kind: 'text' as const, text: '收到。' }],
      displayItems: [{ id: 'display-1', kind: 'mail' as const, anchorPartIndex: 1, pages: page }] };
    expect(guiMessageText(gui)).toBe('收到。');
    const { container } = render(<ChatMessageView message={toDisplayMessage(gui)} collapsedTurn quiet />);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(container.querySelector('[data-mail-read] .md-body')).toBeNull();
    openFirst(container);
    expect(container.querySelector('[data-mail-read]')?.textContent).toContain(letter.text);
    fireEvent.click(container.querySelector('button.turn-fold')!);
    await waitFor(() => expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1));
  });
  it('附加信件与已有工具结果按页去重，思考投影调整锚点但不改变模型正文', () => {
    const pages = readMailPresentations([call({ messages: [letter] })]);
    const gui = { id: 'gui', role: 'assistant' as const, ts: 1,
      parts: [{ kind: 'thinking' as const, text: '思考' }, { kind: 'tool' as const, tool: { id: 'x', name: 'sessions.readMessages', input: {}, status: 'ok' as const, output: JSON.stringify({ messages: [letter] }) } },
        { kind: 'text' as const, text: '收到。' }],
      displayItems: [{ id: 'display-1', kind: 'mail' as const, anchorPartIndex: 2, pages }] };
    const [restored] = withoutDisplayThinking([gui]);
    expect(restored.displayItems[0].anchorPartIndex).toBe(1);
    expect(gui.displayItems[0].anchorPartIndex).toBe(2);
    expect(guiMessageText(restored)).toBe('收到。');
    const { container } = render(<ChatMessageView message={toDisplayMessage(restored)} quiet />);
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
    const dispatch = toDisplayMessage(restored);
    const clone = cloneOrchestratorForkMessage(dispatch);
    expect(clone.displayItems).toEqual(dispatch.displayItems);
    expect(JSON.stringify(toOrchestratorForkSeeds([clone]))).not.toContain(letter.text);
  });
  it('Codex MCP 读信事件经过驱动映射后仍显示来信，折叠活动时保留', () => {
    const state = createCodexStreamState();
    const item = { id: 'codex-mail', type: 'mcp_tool_call', server: 'muster', tool: 'sessions_readMessages',
      arguments: { includeBody: true }, status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify({ messages: [letter] }) }] } };
    const events = mapCodexEvent(state, { type: 'item.completed', item } as unknown as CodexThreadEvent);
    const start = events.find(event => event.type === 'tool-start');
    const result = events.find(event => event.type === 'tool-result');
    if (!start || start.type !== 'tool-start' || !result || result.type !== 'tool-result') throw new Error('Codex tool events missing');
    const tool = toDisplayToolCall({ id: start.toolCallId, name: start.toolName, input: start.input,
      status: result.ok ? 'ok' : 'error', output: result.output });
    const { container } = render(<ChatMessageView message={{ id: 'codex-reply', role: 'assistant', createdAt: Date.now(), content: '',
      parts: [{ kind: 'tool', toolCall: tool }, { kind: 'text', text: '收到。' }] }} collapsedTurn quiet />);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(container.querySelector('[data-mail-read] .md-body')).toBeNull();
    openFirst(container);
    expect(container.querySelector('[data-mail-read]')?.textContent).toContain(letter.text);
    expect(container.querySelector('.tool-card')).toBeNull();
    expect(readMailPresentations([{ ...tool, input: { ...tool.input, tool: 'sessions_list' } }])).toEqual([]);
    expect(readMailPresentations([{ ...tool, status: 'error' }])).toEqual([]);
    expect(readMailPresentations([{ ...tool, result: JSON.stringify({ messages: [{ ...letter, text: undefined, preview: '摘要' }] }) }])).toEqual([]);
  });
  it('Codex app-server 读信事件经过两层映射后保留正文', () => {
    const item = { id: 'app-server-mail', type: 'mcpToolCall', server: 'muster', tool: 'sessions_readMessages',
      arguments: { includeBody: true }, status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify({ messages: [letter] }) }] } };
    const [event] = new CodexAppServerEventMapper().map('item/completed', { item });
    const events = mapCodexEvent(createCodexStreamState(), event as CodexThreadEvent);
    const start = events.find(value => value.type === 'tool-start');
    const result = events.find(value => value.type === 'tool-result');
    if (!start || start.type !== 'tool-start' || !result || result.type !== 'tool-result') throw new Error('Codex tool events missing');
    const tool = toDisplayToolCall({ id: start.toolCallId, name: start.toolName, input: start.input, status: result.ok ? 'ok' : 'error', output: result.output });
    expect(readMailPresentations([tool]).map(page => page.text)).toEqual([letter.text]);
  });
  it.each(['structured_content', 'structuredContent'])('Codex MCP %s 单独返回结构化信件时不丢失', key => {
    const item = { id: 'codex-structured', type: 'mcp_tool_call', server: 'muster', tool: 'sessions_readMessages',
      arguments: {}, status: 'completed', result: { content: [], [key]: { messages: [letter] } } };
    const events = mapCodexEvent(createCodexStreamState(), { type: 'item.completed', item } as unknown as CodexThreadEvent);
    const start = events.find(event => event.type === 'tool-start');
    const result = events.find(event => event.type === 'tool-result');
    if (!start || start.type !== 'tool-start' || !result || result.type !== 'tool-result') throw new Error('Codex tool events missing');
    const tool = toDisplayToolCall({ id: start.toolCallId, name: start.toolName, input: start.input, status: result.ok ? 'ok' : 'error', output: result.output });
    expect(readMailPresentations([tool]).map(page => page.text)).toEqual([letter.text]);
  });
  it('旧转写缺少邮箱位置时保留已存正文并明确全文暂不可用', async () => {
    const page = readMailPresentations([call({ ...letter, offset: 40, nextOffset: 70 })]);
    const { container } = render(<ReadMailCards pages={page}/>);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(screen.queryByRole('status')).toBeNull();
    openFirst(container);
    try {
      act(() => { applyLocaleSetting('en'); });
      expect(rows(container)[0]?.textContent).toBe('Mail from 星探');
      expect(screen.getByText('The full letter is unavailable')).toBeTruthy();
      expect(container.querySelector('.read-mail-letter-body')?.textContent).toBe(letter.text);
    } finally { act(() => { applyLocaleSetting('zh-CN'); }); }
  });
  it('读取多页时只显示一张来信卡，并从原邮箱取回完整正文', async () => {
    const api = currentApiMock();
    api.override('sessions.readMailBody', async () => '信件开头。\n\n这是 Agent 尚未读取的信件结尾。');
    const entry = { ...letter, id: 'm-68', mailboxWorkspaceId: 'other:workspace' };
    const first = call({ ...entry, text: '信件开头。', offset: 0, nextOffset: 5 });
    const second = { ...call({ ...entry, text: '中间一段。', offset: 5, nextOffset: 10 }), id: 'read-again' };
    const { container } = render(<ChatMessageView message={{ id: 'paged', role: 'assistant', createdAt: 1, content: '',
      parts: [{ kind: 'tool', toolCall: first }, { kind: 'text', text: '先检查这部分。' }, { kind: 'tool', toolCall: second }],
      displayItems: readMailPresentations([first, second]).map((page, index) =>
        ({ kind: 'mail', pages: [page], id: String(index), anchorPartIndex: index ? 3 : 1 })),
    }} quiet collapsedTurn />);
    await act(async () => {});
    expect(api.mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
    openFirst(container);
    expect(await screen.findByText('这是 Agent 尚未读取的信件结尾。')).toBeTruthy();
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
    expect(api.mockOf('sessions.readMailBody')).toHaveBeenCalledExactlyOnceWith({
      mailboxWorkspaceId: 'other:workspace', messageId: 'm-68', from: 'child',
    });
    expect(screen.queryByText(/已读取正文片段|信件节选/)).toBeNull();
  });
  it('translates a host event subject only for an identified event letter', async () => {
    const event = { ...letter, id: 'event', from: 'host', to: 'worker', subject: '事件通知：pipeline.verdict',
      text: '{"type":"event-notification","sourceEventId":"event-one"}' };
    const userLetter = { ...letter, id: 'user', subject: '事件通知：pipeline.verdict', text: '用户的正文' };
    const pages = readMailPresentations([call({ messages: [event, userLetter] })]);
    const originals = structuredClone(pages);
    const { container } = render(<ReadMailCards pages={pages}/>);
    expect(container.textContent).not.toContain('pipeline.verdict');
    rows(container).forEach(row => fireEvent.click(row));
    try {
      act(() => { applyLocaleSetting('en'); });
      expect(await screen.findByText('Event notification: pipeline.verdict')).toBeTruthy();
      expect(screen.getByText('事件通知：pipeline.verdict')).toBeTruthy();
      expect(pages).toEqual(originals);
      act(() => { applyLocaleSetting('zh-CN'); });
      expect(screen.getAllByText('事件通知：pipeline.verdict')).toHaveLength(2);
    } finally { act(() => { applyLocaleSetting('zh-CN'); }); }
  });
  it('宿主应用事件与旧 JSON 通知不再恢复成正文信纸，普通代理信件保留', () => {
    const app = { ...letter, from: 'host', to: 'orchestrator:ws', meta: { notificationKey: 'app:event-id' } };
    const event = { ...letter, from: 'host', to: 'orchestrator:ws', meta: { eventId: 'fact-id', subscriptionIds: ['sub'] } };
    expect(readMailPresentations([call({ messages: [app, event, letter] })])).toHaveLength(1);
    expect(readMailPresentations([call({ messages: [app, event] })])).toEqual([]);
    expect(readMailPresentations([call({ ...letter, from: 'host', subject: '事件通知：pipeline.verdict', text: '{"type":"event-notification","sourceEventId":"raw-id"}' })])).toEqual([]);
    expect(readMailPresentations([call({ ...letter, from: 'host', text: '应用通知：阅读\nappId: rss\nrecordIds: ["id"]' })])).toEqual([]);
  });
  it('旧工具回放在活动开合时保留一条可展开的头像行', async () => {
    const tool = call({ messages: [letter] });
    const { container } = render(<ChatMessageView message={{ id: 'reply', role: 'assistant', createdAt: 1, content: '',
      parts: [{ kind: 'tool', toolCall: tool }, { kind: 'text', text: '收到。' }] }} collapsedTurn quiet />);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(container.querySelector('[data-mail-read] .md-body')).toBeNull();
    openFirst(container);
    expect(container.querySelector('[data-mail-read]')?.textContent).toContain(letter.text);
    expect(container.querySelector('[data-mail-read]')?.classList.contains('is-left-aligned')).toBe(true);
    expect(container.querySelector('[data-mail-read] summary img')?.getAttribute('src')).toContain('scout.webp');
    expect(container.querySelector('[data-mail-read] summary .read-mail-letter-mark')).toBeNull();
    expect(container.querySelector('[data-mail-read] .mail-letter')).toBeNull();
    expect(container.querySelector('[data-mail-read] .chat-msg-col > .chat-role')).toBeNull();
    const toggle = container.querySelector('button.turn-fold')!;
    fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('.turn-fold-body [data-mail-read]')).toBeTruthy());
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
    fireEvent.click(toggle);
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(container.querySelector('[data-mail-read] .md-body')).toBeNull();
    openFirst(container);
    expect(container.querySelector('[data-mail-read]')?.textContent).toContain(letter.text);
    fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('.turn-fold-body [data-mail-read]')).toBeTruthy());
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
  });
  it('keeps a tool-only archived letter visible outside the unmounted folded activity', () => {
    const tool = call({ messages: [letter] });
    const { container } = render(<ChatMessageView message={{ id: 'archived', role: 'assistant', createdAt: 1, content: '',
      parts: [{ kind: 'tool', toolCall: tool }] }} collapsedTurn staleTurn quiet />);
    expect(container.querySelectorAll('[data-mail-read]')).toHaveLength(1);
    expect(rows(container)[0]?.textContent).toBe('星探 来信');
    expect(container.querySelector('[data-mail-read] .md-body')).toBeNull();
    openFirst(container);
    expect(container.querySelector('[data-mail-read]')?.textContent).toContain(letter.text);
    expect(container.querySelector('.turn-fold-body')).toBeNull();
  });
  it('摘要与失败结果不冒充读信，MCP 正文回放去重', () => {
    expect(readMailPresentations([call({ messages: [{ ...letter, text: undefined, preview: '摘要' }] })])).toEqual([]);
    expect(readMailPresentations([{ ...call(letter), status: 'error' }])).toEqual([]);
    const wrapped = { ...call({ content: [{ type: 'text', text: JSON.stringify({ messages: [letter] }) }] }), name: 'mcp__muster__sessions_readMessages' };
    expect(readMailPresentations([wrapped, wrapped])).toHaveLength(1);
    expect(readMailPresentations([call({ ...letter, offset: 40, nextOffset: 70 })])[0].offset).toBe(40);
  });
});
