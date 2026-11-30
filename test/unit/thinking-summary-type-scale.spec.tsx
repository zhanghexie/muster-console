/**
 * 「已思考 · x.xs」完成徽章的字阶契约。
 *
 * 背景（2026-10-31 用户截图）：单独的思考徽章走 `.thinking-card`（14px），
 * 带工具数的同款徽章走 `.tool-call-group-details > summary`——该摘要行此前没有
 * 声明字号，直接继承正文 15px，于是「已思考 · 0.3s | 1 个工具」比普通徽章大一圈；
 * 工具计数又单独降成 `--font-ui`(13px)，同一行出现三种字阶。
 *
 * jsdom 没有样式级联，所以字号契约按 chat.css 文本断言（还原修复即转红），
 * 运行期真实级联由 `test/thinking-live-visual.mjs` 在 Chromium 里量；
 * 这里另测两条路径的 DOM 结构（同一行、同一徽章组件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import type { ChatDisplayPart, ChatMessage } from '../../src/shared/types';

const css = fs
  .readFileSync(path.join(process.cwd(), 'src/renderer/src/styles/chat.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

/** 选择器列表里精确包含 target 的规则体；后者覆盖前者（同级同名声明取最后一条） */
function ruleBody(target: string): string {
  let body = '';
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].split(',').map(part => part.trim());
    if (selectors.includes(target)) body += match[2];
  }
  return body;
}

function declaration(selector: string, property: string): string | null {
  const match = [...ruleBody(selector).matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))].at(-1);
  return match ? match[1].trim() : null;
}

const thinking = { kind: 'thinking' as const, text: 'private thought' };
const text = { kind: 'text' as const, text: 'answer' };
const tool = (id: string): ChatDisplayPart => ({
  kind: 'tool', toolCall: { id, name: 'bash', arguments: JSON.stringify({ command: id }), status: 'ok' }
});
const message: ChatMessage = { id: 'a', role: 'assistant', content: '', createdAt: Date.now(), parts: [thinking] };

describe('thinking completion badge type scale', () => {
  it('keeps both completion rows on one type token instead of inheriting the body size', () => {
    // 单独思考：.thinking-card 声明 14px
    expect(declaration('.thinking-card', 'font-size')).toBe('var(--font-control)');
    // 工具分组摘要行：同一 14px（此前缺失 → 继承正文 15px，徽章放大一圈）
    expect(declaration('.tool-call-group', 'font-size')).toBe('var(--font-control)');
    // 徽章自身也钉住字阶，不靠容器继承漂移
    expect(declaration('.thinking-indicator', 'font-size')).toBe('var(--font-control)');
    // 计数跟随同行字阶，不再单独降到 --font-ui 形成第三种字号
    expect(declaration('.tool-call-group-count', 'font-size')).toBe('inherit');
  });

  it('keeps both completion rows at the shared 24px row height', () => {
    expect(declaration('.thinking-indicator', 'height')).toBe('24px');
    expect(declaration('.thinking-indicator', 'line-height')).toBe('24px');
    expect(declaration('.tool-call-group-details > summary', 'height')).toBe('24px');
    expect(declaration('.thinking-card.has-thinking-indicator > summary', 'height')).toBe('24px');
  });

  it('renders the counted badge and the plain badge as the same one-row markup', async () => {
    const view = render(<ChatMessageView message={message} streaming />);
    // 普通完成态：末段是该思考 → 徽章落在 .thinking-card 内
    view.rerender(<ChatMessageView message={{ ...message, parts: [thinking, text] }} streaming />);
    await waitFor(() => expect(view.container.querySelector('.thinking-card .thinking-indicator-badge')?.textContent).toMatch(/^已思考/));
    const plainBadge = view.container.querySelector('.thinking-card .thinking-indicator-badge')!;
    expect(plainBadge.tagName).toBe('SPAN');
    expect(view.container.querySelectorAll('.tool-call-group-count')).toHaveLength(0);

    // 带工具数完成态：同一徽章组件 + 工具数同处一个 summary 行内（不另起一行/不换排版容器）
    view.rerender(<ChatMessageView message={{ ...message, parts: [tool('first'), thinking, text] }} streaming />);
    const summary = view.container.querySelector('.tool-call-group-details > summary')!;
    expect(summary).not.toBeNull();
    await waitFor(() => expect(summary.querySelector('.tool-call-group-count')?.textContent).toBe('1 个工具'));
    const badge = summary.querySelector('.thinking-indicator-result > .thinking-indicator-badge');
    expect(badge?.textContent).toMatch(/^已思考/);
    expect(badge?.tagName).toBe('SPAN');
    const count = summary.querySelector('.thinking-indicator-after > .tool-call-group-count');
    expect(count?.textContent).toBe('1 个工具');
    expect(count?.tagName).toBe('SPAN');
    expect(summary.querySelectorAll('.thinking-indicator-result')).toHaveLength(1);
    expect(summary.querySelectorAll('.thinking-indicator-badge')).toHaveLength(1);
  });
});