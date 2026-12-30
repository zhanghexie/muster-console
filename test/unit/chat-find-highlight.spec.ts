/**
 * Chat 查找高亮回归：
 * 1. 支持 CSS Custom Highlight API 时，非活动命中走 CSS.highlights('chat-find')，零非活动 <mark> DOM 改写；
 *    仅活动命中包单个 <mark class="chat-find-hit is-active">，并正确处理同文本节点上的拆分偏移；
 * 2. 多面板分 root 隔离，清理单个 root 不破坏另一个面板的高亮，全部清理后注销注册项；
 * 3. 不支持 CSS.highlights 时安全回退为全量 <mark class="chat-find-hit">。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applyChatFindMarks, clearChatFindMarks } from '../../src/renderer/src/chatSurface/chatFindHighlight';

class FakeHighlight extends Set<AbstractRange> {
  constructor(...ranges: AbstractRange[]) {
    super(ranges);
  }
}

function installCssHighlightsMock() {
  const registry = new Map<string, FakeHighlight>();
  const origCss = (globalThis as Record<string, unknown>).CSS;
  const origHighlight = (globalThis as Record<string, unknown>).Highlight;
  (globalThis as Record<string, unknown>).CSS = { ...(typeof origCss === 'object' && origCss ? origCss : {}), highlights: registry };
  (globalThis as Record<string, unknown>).Highlight = FakeHighlight;
  return {
    registry,
    restore() {
      if (origCss === undefined) delete (globalThis as Record<string, unknown>).CSS;
      else (globalThis as Record<string, unknown>).CSS = origCss;
      if (origHighlight === undefined) delete (globalThis as Record<string, unknown>).Highlight;
      else (globalThis as Record<string, unknown>).Highlight = origHighlight;
    }
  };
}

function makeTranscriptDom(messages: Array<{ id: string; text: string; tool?: string }>) {
  const root = document.createElement('div');
  for (const m of messages) {
    const row = document.createElement('div');
    row.setAttribute('data-mid', m.id);
    const body = document.createElement('div');
    body.className = 'md-body';
    body.textContent = m.text;
    row.appendChild(body);
    if (m.tool) {
      const tool = document.createElement('div');
      tool.className = 'tool-call-block';
      tool.textContent = m.tool;
      row.appendChild(tool);
    }
    root.appendChild(row);
  }
  document.body.appendChild(root);
  return root;
}

const cleanupRoots: HTMLElement[] = [];
let restoreCss: (() => void) | null = null;

afterEach(() => {
  for (const r of cleanupRoots.splice(0)) {
    clearChatFindMarks(r);
    r.remove();
  }
  restoreCss?.();
  restoreCss = null;
});

describe('chatFindHighlight', () => {
  it('使用 CSS Custom Highlight API 高亮非活动命中且只包单个活动 <mark>，多面板独立清理', () => {
    const mock = installCssHighlightsMock();
    restoreCss = mock.restore;

    const rootA = makeTranscriptDom([
      { id: 'm1', text: 'foo and foo and foo', tool: 'ignored foo inside tool' },
      { id: 'm2', text: 'another foo here' }
    ]);
    const rootB = makeTranscriptDom([{ id: 'b1', text: 'foo in pane B' }]);
    cleanupRoots.push(rootA, rootB);

    const activeEl = applyChatFindMarks(rootA, 'foo', { messageId: 'm1', indexInMessage: 1 });
    expect(activeEl).toBeTruthy();
    expect(activeEl?.tagName).toBe('MARK');
    expect(activeEl?.className).toBe('chat-find-hit is-active');
    expect(activeEl?.textContent).toBe('foo');

    // rootA 中总共 4 处正文命中（tool-call-block 内忽略）：仅 1 个活动 <mark>，其余 3 个走 CSS.highlights
    expect(rootA.querySelectorAll('mark.chat-find-hit')).toHaveLength(1);
    const highlightA = mock.registry.get('chat-find');
    expect(highlightA).toBeTruthy();
    expect(highlightA!.size).toBe(3);
    // 验证同节点内位于活动 mark 前后的两个 Range 都指向真实 'foo' 文本且未越界
    const texts = Array.from(highlightA!).map((r) => (r as Range).toString());
    expect(texts).toEqual(['foo', 'foo', 'foo']);

    // 第二个面板也挂高亮，两者并存
    applyChatFindMarks(rootB, 'foo', null);
    expect(rootB.querySelectorAll('mark.chat-find-hit')).toHaveLength(0);
    expect(mock.registry.get('chat-find')!.size).toBe(4);

    // 清理 rootA 不影响 rootB 的高亮
    clearChatFindMarks(rootA);
    expect(rootA.querySelectorAll('mark.chat-find-hit')).toHaveLength(0);
    expect(mock.registry.get('chat-find')!.size).toBe(1);

    // 清理 rootB 后彻底删除注册项
    clearChatFindMarks(rootB);
    expect(mock.registry.has('chat-find')).toBe(false);
  });

  it('无 CSS.highlights 时安全回退为逐处 <mark> 并在清理后还原文本节点', () => {
    const root = makeTranscriptDom([
      { id: 'm1', text: 'alpha beta alpha' }
    ]);
    cleanupRoots.push(root);

    const active = applyChatFindMarks(root, 'alpha', { messageId: 'm1', indexInMessage: 1 });
    const marks = root.querySelectorAll('mark.chat-find-hit');
    expect(marks).toHaveLength(2);
    expect(active).toBe(marks[1]);
    expect(marks[1].classList.contains('is-active')).toBe(true);

    clearChatFindMarks(root);
    expect(root.querySelectorAll('mark.chat-find-hit')).toHaveLength(0);
    expect(root.querySelector('.md-body')?.textContent).toBe('alpha beta alpha');
  });
});
