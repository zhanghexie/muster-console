/**
 * Composer 按键热路径：普通打字不得每击重渲整棵输入条；发送必须读最新 DOM 文本
 * （按键不回写 value state 后，若 submit 仍读旧 state 会发出空串）。
 * 运行: npx vitest run test/unit/agent-composer-hotpath.spec.tsx
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi, beforeEach } from 'vitest';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { clearDraft, getDraft } from '../../src/renderer/src/composerDrafts';
import { StoreProvider } from '../../src/renderer/src/store';

const { panelMock } = vi.hoisted(() => ({
  panelMock: vi.fn((_props: unknown) => <div data-testid="queue-panel" />)
}));

vi.mock('../../src/renderer/src/components/QueueSendPanel', () => ({
  QueueSendPanel: (props: unknown) => panelMock(props)
}));

function freshProps() {
  return {
    workspaceId: 'ws-hotpath',
    busy: false,
    surfaceKind: 'gui-session' as const,
    onSend: vi.fn(async () => true),
    onClear: vi.fn(async () => undefined)
  };
}

function typeInEditor(text: string): void {
  const editor = screen.getByRole('textbox');
  editor.textContent = text;
  fireEvent.input(editor);
}

describe('AgentComposer 按键热路径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
    if (typeof document.execCommand !== 'function') {
      document.execCommand = () => false;
    }
  });

  it('首字之后继续打字不重渲排队面板（输入条 chrome）', () => {
    const props = freshProps();
    render(
      <StoreProvider>
        <AgentComposer {...props} />
      </StoreProvider>
    );
    typeInEditor('h');
    const afterFirst = panelMock.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    typeInEditor('he');
    typeInEditor('hel');
    typeInEditor('hell');
    typeInEditor('hello');
    expect(panelMock.mock.calls.length).toBe(afterFirst);
  });

  it.each([
    { name: '短文本', text: '短文本' },
    { name: '3k 多行文本', text: '请保留换行和完整正文。\n'.repeat(300).slice(0, 3000) }
  ])('调度输入框粘贴$name只提交一次编辑，发送完整正文', async ({ text }) => {
    const workspaceId = 'ws-paste-hotpath';
    const onValueChange = vi.fn();
    const props = { ...freshProps(), workspaceId, surfaceKind: 'dispatch' as const, onValueChange };
    clearDraft(workspaceId);
    await act(async () => {
      render(<StoreProvider><AgentComposer {...props} /></StoreProvider>);
    });
    const editor = screen.getByRole('textbox');
    act(() => editor.focus());
    onValueChange.mockClear();
    const scrollHeight = vi.spyOn(editor, 'scrollHeight', 'get');
    const command = vi.spyOn(document, 'execCommand').mockImplementation((_, _ui, value) => {
      editor.textContent = value ?? '';
      const selection = window.getSelection()!;
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
      fireEvent.input(editor, { inputType: 'insertText' });
      // A multiline Chromium insertText command synchronously dispatches multiple inputs.
      // Two deliveries suffice to detect duplicate publishes without a wall-clock assertion.
      if (value?.includes('\n')) fireEvent.input(editor, { inputType: 'insertText' });
      return true;
    });
    try {
      fireEvent.paste(editor, { clipboardData: { items: [], getData: () => text } });
      expect(onValueChange).toHaveBeenCalledTimes(1);
      expect(onValueChange).toHaveBeenCalledWith(text);
      expect(scrollHeight).toHaveBeenCalledTimes(1);
      expect(getDraft(workspaceId)).toBe(text);
      fireEvent.keyDown(editor, { key: 'Enter' });
      await waitFor(() => expect(props.onSend).toHaveBeenCalledWith(text.trim(), undefined));
    } finally {
      command.mockRestore();
      scrollHeight.mockRestore();
      clearDraft(workspaceId);
    }
  });

  it('Enter 发送读到未回写 state 的最新文本', async () => {
    const props = freshProps();
    render(
      <StoreProvider>
        <AgentComposer {...props} />
      </StoreProvider>
    );
    typeInEditor('hello from ref');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));
    expect(props.onSend).toHaveBeenCalledWith('hello from ref', undefined);
  });

  it('发送后输入框被命令式清空（value 已是空串时 React 不会 bail 掉 DOM）', async () => {
    const props = freshProps();
    render(
      <StoreProvider>
        <AgentComposer {...props} />
      </StoreProvider>
    );
    typeInEditor('clear-me');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(props.onSend).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('textbox').textContent ?? '').toBe(''));
  });
});
