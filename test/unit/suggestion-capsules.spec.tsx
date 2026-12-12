/**
 * 单条建议灰字预览，Tab 接受为草稿，不自动发送。
 * 运行: npx vitest run test/unit/suggestion-capsules.spec.tsx
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi, beforeEach } from 'vitest';
import { StoreProvider } from '../../src/renderer/src/store';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { syncChatSurfaceLayout } from '../../src/renderer/src/chatSurface/chatSurfaceLayout';
import { clearDraft } from '../../src/renderer/src/composerDrafts';
import { currentApiMock } from './helpers/api-mock';
import type { SessionMeta } from '../../src/shared/types';
import type { ChatSurface } from '../../src/shared/chatSurface';
import type { GuiChatMessage } from '../../src/shared/guiWorker';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

const WS = [{ id: 'ws-a', path: 'E:/demo/a', name: 'Alpha', openedAt: 1 }];

function sess(partial: Partial<SessionMeta> & Pick<SessionMeta, 'id' | 'name'>): SessionMeta {
  return {
    type: 'terminal',
    createdAt: 1,
    lastUsedAt: 1,
    launchKind: 'agent',
    runtime: 'cursor',
    workspaceId: 'ws-a',
    status: 'running',
    lifecycle: 'idle',
    phase: { value: 'needs_you', source: 'model', ts: 1 },
    ...partial
  };
}

function seed(sessions: SessionMeta[]): void {
  const mock = currentApiMock();
  mock.override('workspaces.list', () =>
    Promise.resolve({ workspaces: WS, activeWorkspaceId: 'ws-a' })
  );
  mock.override('config.get', () =>
    Promise.resolve({ workspaces: WS, activeWorkspaceId: 'ws-a', locale: 'zh-CN' })
  );
  mock.override('sessions.list', () =>
    Promise.resolve({ sessions, activeId: sessions[0]?.id ?? null })
  );
}

beforeEach(() => {
  clearDraft('agent-session:sg-1');
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  if (typeof document.execCommand !== 'function') {
    document.execCommand = () => false;
  }
});

/* ── 模型路：经 ChatSurfaceView（gui-session 表面）走真实链路 ── */

function makeGuiSurface(
  messages: GuiChatMessage[],
  sendSpy: ChatSurface['actions']['send']
): ChatSurface {
  const snap = {
    messages,
    busy: false,
    queuedCount: 0,
    queuedItems: [],
    status: null,
    mode: null as null,
    preset: null
  };
  return {
    sessionId: 'sg-1',
    caps: { surfaceKind: 'gui-session' as const, draftKey: 'agent-session:sg-1' },
    subscribe: () => () => undefined,
    getSnapshot: () => snap,
    actions: {
      send: sendSpy,
      stop: () => undefined,
      clear: async () => undefined,
      retry: () => undefined,
      cancelQueued: () => undefined
    }
  };
}

describe('模型路 suggestedReplies（ChatSurfaceView 集成）', () => {
  it('建议只在输入框内显示，不预留动作行', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const send = vi.fn(async () => true);
    const empty = makeGuiSurface([], send);
    const view = render(<StoreProvider><ChatSurfaceView surface={empty} workspaceId="ws-a" /></StoreProvider>);
    expect(view.container.querySelector('.composer-ghost-suggestion')).toBeNull();

    const offered = makeGuiSurface([{ id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '完成。' }],
      suggestedReplies: ['确认', '稍后'], ts: 2 }], send);
    view.rerender(<StoreProvider><ChatSurfaceView surface={offered} workspaceId="ws-a" /></StoreProvider>);
    expect((await screen.findByText('确认')).closest('.composer-ta-wrap')).not.toBeNull();
    expect(view.container.querySelector('[data-reserve-reply-suggestions]')).toBeNull();
    const editor = screen.getByRole('textbox');
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('确认');
    expect(view.container.querySelector('.composer-ghost-suggestion')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('旧会话只预览首条，不拦截 Shift+Tab，Tab 填入且不自动发送', async () => {
    seed([
      sess({ id: 'sg-1', name: 'GUI 会话', workspaceId: 'ws-a' })
    ]);
    const sendSpy = vi.fn(async (_text: string) => true);
    const messages: GuiChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ kind: 'text', text: '改动已完成，等验收。' }],
        suggestedReplies: ['通过并合入', '先跑一遍测试'],
        ts: 2
      }
    ];
    render(
      <StoreProvider>
        <ChatSurfaceView surface={makeGuiSurface(messages, sendSpy)} workspaceId="ws-a" />
      </StoreProvider>
    );

    // needs_you 时不再显示会话操作栏，普通回复建议仍可使用。
    expect(screen.queryByRole('toolbar', { name: '建议动作' })).toBeNull();
    expect(screen.queryByRole('button', { name: '标记已处理' })).toBeNull();
    expect(screen.queryByRole('button', { name: '验收通过' })).toBeNull();
    expect(screen.queryByRole('button', { name: '打回' })).toBeNull();

    await screen.findByText('通过并合入');
    expect(screen.queryByText('先跑一遍测试')).toBeNull();
    expect(document.querySelector('.suggestion-capsule, .composer-replies-clear, .composer-ta-wrap kbd')).toBeNull();
    expect(screen.queryByRole('button', { name: '清除本轮建议' })).toBeNull();
    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab', shiftKey: true })).toBe(true);
    expect(document.querySelector('.composer-ghost-suggestion')?.textContent).toBe('通过并合入');
    expect(screen.getByRole('textbox').textContent).toBe('');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' });
    const editor = await waitFor(() => {
      const el = screen.getByRole('textbox');
      expect(el.textContent).toBe('通过并合入');
      return el;
    });
    expect(editor).toBeTruthy();
    // 填入 ≠ 发送：send 不被自动调用（终审编辑权保留）
    expect(sendSpy).not.toHaveBeenCalled();
    expect(currentApiMock().mockOf('sessions.review')).not.toHaveBeenCalled();
  });

  it('旧数据忽略空白，只预览第一条有效建议', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const messages: GuiChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ kind: 'text', text: '完成。' }],
        ts: 2,
        suggestedReplies: [' ', ' 一 ', '二', '三'],
      }
    ];
    render(
      <StoreProvider>
        <ChatSurfaceView surface={makeGuiSurface(messages, vi.fn(async () => true))} workspaceId="ws-a" />
      </StoreProvider>
    );
    await screen.findByText('一');
    expect(document.querySelectorAll('.composer-ghost-suggestion')).toHaveLength(1);
    expect(screen.queryByText('二')).toBeNull();
  });

  it('Tab 接受建议后，Enter 才发送', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const sendSpy = vi.fn(async (_text: string) => true);
    const messages: GuiChatMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ kind: 'text', text: '完成。' }],
        suggestedReplies: ['收到'],
        ts: 2
      }
    ];
    render(
      <StoreProvider>
        <ChatSurfaceView surface={makeGuiSurface(messages, sendSpy)} workspaceId="ws-a" />
      </StoreProvider>
    );
    await screen.findByText('收到');
    const editor = await waitFor(() => screen.getByRole('textbox'));
    expect(editor.textContent).toBe('');
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('收到');
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith('收到', undefined);
    });
  });

  it('长建议保留完整提示，填入后可编辑且不会自动发送', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const reply = '请先检查现有测试结果，再整理需要我确认的具体问题和建议的下一步。';
    const sendSpy = vi.fn(async (_text: string) => true);
    const messages: GuiChatMessage[] = [{ id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '完成。' }], suggestedReplies: [reply], ts: 2 }];
    render(<StoreProvider><ChatSurfaceView surface={makeGuiSurface(messages, sendSpy)} workspaceId="ws-a" /></StoreProvider>);
    expect((await screen.findByText(reply)).classList.contains('composer-ghost-suggestion')).toBe(true);
    const editor = screen.getByRole('textbox');
    expect(editor.textContent).toBe('');
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe(reply);
    await userEvent.setup().type(editor, '谢谢');
    expect(editor.textContent).toContain('谢谢');
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('已有草稿包括空格时不显示建议，Tab 不覆盖草稿', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const messages: GuiChatMessage[] = [{ id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '完成。' }], suggestedReplies: ['收到'], ts: 2 }];
    render(<StoreProvider><ChatSurfaceView surface={makeGuiSurface(messages, vi.fn(async () => true))} workspaceId="ws-a" /></StoreProvider>);
    const editor = await screen.findByRole('textbox');
    await userEvent.setup().click(editor);
    await userEvent.setup().type(editor, ' ');
    await waitFor(() => expect(document.querySelector('.composer-ghost-suggestion')).toBeNull());
    expect(fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })).toBe(true);
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe(' ');
  });

  it('只有一条建议时 Shift+Tab 保留焦点导航，输入法合成期不处理 Tab', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const sendSpy = vi.fn(async (_text: string) => true);
    const messages: GuiChatMessage[] = [{ id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '完成。' }], suggestedReplies: ['收到'], ts: 2 }];
    render(<StoreProvider><ChatSurfaceView surface={makeGuiSurface(messages, sendSpy)} workspaceId="ws-a" /></StoreProvider>);
    const editor = await screen.findByRole('textbox');
    await screen.findByText('收到');
    expect(fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })).toBe(true);
    fireEvent.keyDown(editor, { key: 'Tab', isComposing: true });
    expect(editor.textContent).toBe('');
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('有建议时删光未选字的拼音，恢复空草稿和建议预览', async () => {
    seed([sess({ id: 'sg-1', name: 'GUI 会话' })]);
    const messages: GuiChatMessage[] = [{ id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '完成。' }], suggestedReplies: ['收到'], ts: 2 }];
    render(<StoreProvider><ChatSurfaceView surface={makeGuiSurface(messages, vi.fn(async () => true))} workspaceId="ws-a" /></StoreProvider>);
    const editor = await screen.findByRole('textbox');
    await screen.findByText('收到');
    await userEvent.setup().click(editor);
    fireEvent.compositionStart(editor);
    editor.textContent = 'ni';
    fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true, data: 'ni' });
    expect(document.querySelector('.composer-ghost-suggestion')).toBeNull();

    // 模拟 Chromium 删完合成文本后留下的光标占位。
    editor.replaceChildren(document.createTextNode(''), document.createElement('br'));
    fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true, data: '' });
    fireEvent.compositionEnd(editor, { data: '' });
    expect(editor.childNodes).toHaveLength(0);
    expect(editor.getAttribute('data-empty')).toBe('true');
    expect(document.querySelector('.composer-ghost-suggestion')?.textContent).toBe('收到');
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('收到');
  });
});


describe('输入区滚动留白几何', () => {
  it('只同步实际输入区高度和滚动条宽度', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="agent-chat-composer-wrap"></div>';
    const wrap = root.firstElementChild as HTMLElement;
    const list = document.createElement('div');
    list.className = 'chat-list';
    root.append(list);
    Object.defineProperty(list, 'offsetWidth', { get: () => 320 });
    let clientWidth = 308;
    Object.defineProperty(list, 'clientWidth', { get: () => clientWidth });
    let overlayHeight = 120;
    Object.defineProperty(wrap, 'offsetHeight', { get: () => overlayHeight });
    for (const overlay of [120, 158, 192, 120]) {
      overlayHeight = overlay;
      syncChatSurfaceLayout(root);
      expect(root.style.getPropertyValue('--composer-overlay-h')).toBe(`${overlay}px`);
    }
    expect(root.style.getPropertyValue('--chat-sb')).toBe('12px');
    clientWidth = 320;
    syncChatSurfaceLayout(root);
    expect(root.style.getPropertyValue('--chat-sb')).toBe('0px');
    expect(root.style.getPropertyValue('--composer-suggestion-filler')).toBe('');
  });
});
