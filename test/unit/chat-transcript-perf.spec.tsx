/**
 * 长会话转写热路径性能回归：
 * 1. busy 翻转不击穿非 plan 行的 rowCacheRef（通过 data-busy CSS 隐藏分叉按钮，onFork 引用稳定）；
 * 2. 新增/修改单条批注仅重渲染对应消息行，其他行元素缓存保持命中；
 * 3. 虚拟化滚动在安全 overscan 滞回带内不触发整窗重渲，越过阈值才推进虚拟窗口；
 * 4. 空查询滚动不触发全树 clearChatFindMarks DOM 扫描；
 * 5. chatSurfaceLayout 尺寸同步仅在容器宽度变化时重测滚动条槽宽，且 CSS 自定义属性被隔离在行子项之外。
 */
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { ChatTranscript } from '../../src/renderer/src/chatSurface/ChatTranscript';
import type { TranscriptModelBinding } from '../../src/renderer/src/chatSurface/ChatTranscript';
import { syncChatSurfaceLayout } from '../../src/renderer/src/chatSurface/chatSurfaceLayout';
import type { ChatMessage } from '../../src/shared/types';
import type { TranscriptNote } from '../../src/renderer/src/chatSurface/ChatTranscript';
import type { ChatSurfacePageState } from '../../src/shared/chatSurface';

const { msgMock, clearFindMock } = vi.hoisted(() => ({
  msgMock: vi.fn(({ message }: { message: { id: string } }) => <div data-msg={message.id} />),
  clearFindMock: vi.fn()
}));

vi.mock('../../src/renderer/src/components/ChatMessageView', async () => {
  const React = await import('react');
  return { ChatMessageView: msgMock };
});

vi.mock('../../src/renderer/src/chatSurface/chatFindHighlight', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/renderer/src/chatSurface/chatFindHighlight')>();
  return {
    ...mod,
    clearChatFindMarks: (...args: Parameters<typeof mod.clearChatFindMarks>) => {
      clearFindMock(...args);
      return mod.clearChatFindMarks(...args);
    }
  };
});

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

interface Src {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt?: number;
  plan?: { text: string; status: 'pending' | 'approved' | 'rejected' };
}

const model: TranscriptModelBinding<Src> = {
  toDisplay: (m) => m as unknown as ChatMessage,
  messagesEqual: (a, b) => a.id === b.id && a.content === b.content && a.plan === b.plan
};

const callsFor = (id: string): number =>
  msgMock.mock.calls.filter((c: [{ message: { id: string } }]) => c[0].message.id === id).length;

beforeEach(() => {
  msgMock.mockClear();
  clearFindMock.mockClear();
});

describe('ChatTranscript 长会话性能回归', () => {
  it('busy 翻转不击穿非 plan 行缓存，同时在容器上切换 data-busy', () => {
    const msgs: Src[] = [
      { id: 'u1', role: 'user', content: '你好' },
      { id: 'a1', role: 'assistant', content: '回复一' },
      { id: 'a2', role: 'assistant', content: '计划中', plan: { text: 'p', status: 'pending' } }
    ];
    const onFork = vi.fn();
    const { container, rerender } = render(
      <ChatTranscript
        messages={msgs}
        busy={false}
        sessionId="s-busy-cache"
        model={model}
        onFork={onFork}
      />
    );
    expect(container.querySelector('.chat-list')?.getAttribute('data-busy')).toBeNull();
    expect(callsFor('u1')).toBe(1);
    expect(callsFor('a1')).toBe(1);
    expect(callsFor('a2')).toBe(1);

    rerender(
      <ChatTranscript
        messages={msgs}
        busy={true}
        sessionId="s-busy-cache"
        model={model}
        onFork={onFork}
      />
    );
    expect(container.querySelector('.chat-list')?.getAttribute('data-busy')).toBe('1');
    // 普通消息行零重渲染，只有真正消费 planDisabled 的 plan 行重建
    expect(callsFor('u1')).toBe(1);
    expect(callsFor('a1')).toBe(1);
    expect(callsFor('a2')).toBe(2);

    rerender(
      <ChatTranscript
        messages={msgs}
        busy={false}
        sessionId="s-busy-cache"
        model={model}
        onFork={onFork}
      />
    );
    expect(callsFor('u1')).toBe(1);
    expect(callsFor('a1')).toBe(1);
    expect(callsFor('a2')).toBe(3);
  });

  it('修改单条消息的批注仅重建该行，未涉及其它消息不击穿缓存', () => {
    const msgs: Src[] = [
      { id: 'u1', role: 'user', content: '第一句' },
      { id: 'a1', role: 'assistant', content: '第二句' },
      { id: 'a2', role: 'assistant', content: '第三句' }
    ];
    const note1: TranscriptNote = {
      id: 'n1',
      seq: 1,
      messageId: 'a1',
      quote: '第二',
      note: '初稿批注'
    };
    const { rerender } = render(
      <ChatTranscript
        messages={msgs}
        busy={false}
        sessionId="s-notes-cache"
        model={model}
        notes={[note1]}
      />
    );
    expect(callsFor('u1')).toBe(1);
    expect(callsFor('a1')).toBe(1);
    expect(callsFor('a2')).toBe(1);

    const note2: TranscriptNote = {
      id: 'n2',
      seq: 2,
      messageId: 'a2',
      quote: '第三',
      note: '新批注'
    };
    rerender(
      <ChatTranscript
        messages={msgs}
        busy={false}
        sessionId="s-notes-cache"
        model={model}
        notes={[note1, note2]}
      />
    );
    expect(callsFor('u1')).toBe(1);
    expect(callsFor('a1')).toBe(1);
    expect(callsFor('a2')).toBe(2);
  });

  it('虚拟化滚动在安全 overscan 滞回带内不重渲且无空查询 find DOM 清理，越过阈值才更新窗口', () => {
    // 稀疏分页（总计 300 条、尾部加载 200 条）即刻激活 measuredVirtualizerActive
    const total = 300;
    const loadedStart = 100;
    const msgs: Src[] = Array.from({ length: total - loadedStart }, (_, i) => ({
      id: `m-${loadedStart + i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `消息 ${loadedStart + i}`
    }));
    const page: ChatSurfacePageState = {
      generation: 1,
      total,
      slots: msgs.map((m, i) => ({ index: loadedStart + i, messageId: m.id })),
      loadedRanges: [{ start: loadedStart, end: total }],
      cursor: { before: loadedStart, total, hasEarlier: true },
      loadState: {
        earlier: { generation: 1, status: 'idle' },
        later: { generation: 1, status: 'idle' },
        tail: { generation: 1, status: 'idle' }
      }
    };

    const { container } = render(
      <ChatTranscript
        messages={msgs}
        busy={false}
        sessionId="s-virtual-scroll"
        model={model}
        hasEarlier={true}
        page={page}
      />
    );
    const list = container.querySelector('.chat-list') as HTMLDivElement;
    expect(list).toBeTruthy();
    Object.defineProperty(list, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(list, 'scrollHeight', { value: 32400, configurable: true });
    let scrollTop = 24000;
    Object.defineProperty(list, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
      configurable: true
    });

    // 先触发两次上翻滚使虚拟器进入非贴底的中间窗口 [170..230] 左右
    fireEvent.scroll(list);
    scrollTop = 21000;
    fireEvent.scroll(list);
    msgMock.mockClear();
    clearFindMock.mockClear();

    // 在安全滞回带内微幅滚动 5 次（每次 20px，远小于 16 行安全边界）
    for (let step = 1; step <= 5; step++) {
      scrollTop = 21000 - step * 20;
      fireEvent.scroll(list);
    }
    expect(msgMock).not.toHaveBeenCalled();
    expect(clearFindMock).not.toHaveBeenCalled();

    // 大幅跨越滞回带（向上跳转 5000px）必须推进虚拟窗口并挂出新行
    scrollTop = 16000;
    fireEvent.scroll(list);
    expect(msgMock.mock.calls.length).toBeGreaterThan(0);
    // 空查找态即使推进窗口也绝不触发全树 clearChatFindMarks
    expect(clearFindMock).not.toHaveBeenCalled();
  });

  it('syncChatSurfaceLayout 传 skipScrollbar 时跳过滚动条测量，且 CSS 阻断变量向消息行继承', () => {
    const root = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.className = 'chat-list';
    const overlay = document.createElement('div');
    overlay.className = 'agent-chat-composer-wrap';
    root.append(scroller, overlay);
    let offsetWidthReads = 0;
    let clientWidthReads = 0;
    let overlayHeight = 120;
    Object.defineProperty(scroller, 'offsetWidth', {
      get: () => { offsetWidthReads++; return 800; }
    });
    Object.defineProperty(scroller, 'clientWidth', {
      get: () => { clientWidthReads++; return 788; }
    });
    Object.defineProperty(overlay, 'offsetHeight', {
      get: () => overlayHeight
    });

    syncChatSurfaceLayout(root, { wrap: overlay });
    expect(offsetWidthReads).toBe(1);
    expect(clientWidthReads).toBe(1);
    expect(root.style.getPropertyValue('--composer-overlay-h')).toBe('120px');
    expect(root.style.getPropertyValue('--chat-sb')).toBe('12px');

    // 输入条高度动画帧（仅 overlay 高度变、宽度未变）：skipScrollbar=true 不再重测 --chat-sb
    overlayHeight = 160;
    syncChatSurfaceLayout(root, { wrap: overlay, skipScrollbar: true });
    expect(offsetWidthReads).toBe(1);
    expect(clientWidthReads).toBe(1);
    expect(root.style.getPropertyValue('--composer-overlay-h')).toBe('160px');

    // 确认样式规则把 --composer-overlay-h 隔离在消息行之外
    const css = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/src/styles/agent-chat.css'),
      'utf8'
    );
    expect(css).toMatch(/\.chat-list\s*>\s*\*[\s\S]*--composer-overlay-h:\s*initial;/);
  });
});
