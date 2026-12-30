/**
 * 折叠工具卡与工具栈懒计算回归：
 * 1. ToolCallCard 折叠态只执行轻量标题分类，不计算大 JSON 格式化或编辑 diff；展开后立即渲染完整 diff/输出；
 * 2. ToolCallStack 折叠态不安排渐进挂载 rAF 也不挂载子工具卡；展开后才挂载并渲染明细。
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import type { ChatMessage, ToolCallRecord } from '../../src/shared/types';

function makeEditTool(id: string): ToolCallRecord {
  return {
    id,
    name: 'edit',
    status: 'ok',
    arguments: JSON.stringify({
      file_path: 'src/big.ts',
      old_string: 'const oldVal = 1;\n'.repeat(20),
      new_string: 'const newVal = 2;\n'.repeat(20)
    }),
    result: JSON.stringify({ ok: true, linesChanged: 20 })
  };
}

describe('ChatMessageView 折叠工具卡与工具栈懒计算', () => {
  it('单个折叠工具卡不执行 JSON.stringify 美化与 diff 渲染，展开后才计算并呈现', () => {
    const tool = makeEditTool('tc-1');
    const message: ChatMessage = {
      id: 'm-single-tool',
      role: 'assistant',
      content: '准备修改',
      createdAt: 1,
      toolCalls: [tool],
      parts: [
        { kind: 'text', text: '准备修改' },
        { kind: 'tool', toolCall: tool }
      ]
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const { container } = render(<ChatMessageView message={message} />);
      // 先展开外层工具组（若有），使单张折叠 ToolCallCard 挂载出来
      const groupSummary = container.querySelector('.tool-call-group > details > summary') as HTMLElement | null;
      if (groupSummary) fireEvent.click(groupSummary);
      expect(container.querySelector('.tool-call-block')).toBeTruthy();

      // 单卡折叠态不得对 args/result 调用带缩进的 JSON.stringify(..., null, 2)
      const prettyCallsCollapsed = stringifySpy.mock.calls.filter(([, , space]) => space === 2);
      expect(prettyCallsCollapsed).toHaveLength(0);
      expect(container.querySelector('.tool-detail')).toBeNull();
      expect(container.querySelector('.mini-diff')).toBeNull();

      // 展开工具卡：此时才计算并挂出 diff 与结果
      const trigger = container.querySelector('.tool-call-block summary') as HTMLElement;
      expect(trigger).toBeTruthy();
      fireEvent.click(trigger);
      expect(container.querySelector('.tool-detail')).toBeTruthy();
      expect(stringifySpy.mock.calls.filter(([, , space]) => space === 2).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/const newVal = 2;/).length).toBeGreaterThan(0);
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('折叠工具栈不启动渐进挂载 rAF 也不挂出子工具卡，展开后才挂载', () => {
    const tools: ToolCallRecord[] = Array.from({ length: 12 }, (_, i) => ({
      id: `tc-stack-${i}`,
      name: 'bash',
      status: 'ok',
      arguments: JSON.stringify({ command: `echo step-${i}` }),
      result: `output-${i}`
    }));
    const message: ChatMessage = {
      id: 'm-tool-stack',
      role: 'assistant',
      content: '开始执行',
      createdAt: 2,
      toolCalls: tools,
      parts: [
        { kind: 'text', text: '开始执行' },
        ...tools.map((tool) => ({ kind: 'tool' as const, toolCall: tool }))
      ]
    };

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    try {
      const { container } = render(<ChatMessageView message={message} />);
      expect(container.querySelector('.tool-call-group')).toBeTruthy();
      expect(container.querySelector('.tool-call-group-list')).toBeNull();
      expect(container.querySelectorAll('.tool-call-block')).toHaveLength(0);
      // 折叠态未进入 ToolCallStackList，因此不调度渐进挂载的 rAF
      expect(rafSpy).not.toHaveBeenCalled();

      const trigger = container.querySelector('.tool-call-group summary') as HTMLElement;
      expect(trigger).toBeTruthy();
      fireEvent.click(trigger);
      expect(container.querySelector('.tool-call-group-list')).toBeTruthy();
      expect(container.querySelectorAll('.tool-call-block').length).toBeGreaterThan(0);
    } finally {
      rafSpy.mockRestore();
    }
  });
});
