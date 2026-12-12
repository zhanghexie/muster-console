import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StoreProvider } from '../../src/renderer/src/store';
import { SessionComposer } from '../../src/renderer/src/components/SessionComposer';
import { currentApiMock } from './helpers/api-mock';
import type { ChatEngineSlashCommand } from '../../src/shared/chatSurface';
import { __resetCenterSplitForTest, attachCenterSplitBridge, getCenterSplitState } from '../../src/renderer/src/centerSplitStore';
import { registerAgentRightOpen } from '../../src/renderer/src/rightPanelState';

function typeText(text: string, editor = screen.getByRole('textbox')) {
  editor.focus(); editor.textContent = text;
  const caret = document.createRange();
  caret.selectNodeContents(editor); caret.collapse(false);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(caret);
  fireEvent.input(editor);
  return editor;
}
function setup() {
  const mock = currentApiMock();
  const workspace = { id: 'ws', name: 'Workspace', path: 'E:/workspace', openedAt: 1 };
  mock.override('sessions.list', async () => ({ sessions: [{ id: 'current', name: 'Current', type: 'terminal',
    workspaceId: 'ws', runtime: 'codex', cwd: 'E:/workspace', worktreePath: 'E:/isolated/task',
    status: 'running', lifecycle: 'idle', createdAt: 1 }], activeId: 'current' }));
  mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: 'ws' }));
  mock.override('agent.listSkills', async () => ({ skills: [] }));
  const onSend = vi.fn(async () => true), onClear = vi.fn(async () => {});
  const initialCommands = [
      { name: 'archive', description: 'ENGINE ARCHIVE' },
      { name: '归档', description: 'ENGINE ARCHIVE ALIAS' },
      { name: 'clear', description: 'ENGINE CLEAR' },
      { name: 'fork', description: 'ENGINE FORK' },
      { name: 'engine-only', description: 'UNIQUE ENGINE' }
    ];
  const composer = (commands: readonly ChatEngineSlashCommand[]) => <StoreProvider><SessionComposer
    workspaceId="ws" sessionId="current" surfaceKind="gui-session" busy={false}
    onSend={onSend} onClear={onClear} engineSlashCommands={commands} /></StoreProvider>;
  const view = render(composer(initialCommands));
  return { mock, onSend, onClear, rerenderCommands: (commands: readonly ChatEngineSlashCommand[]) => view.rerender(composer(commands)) };
}

describe('Composer slash command ownership', () => {
  it('does not expose a same-name engine operation or localized alias owned by the current host session', async () => {
    const { mock } = setup();
    await waitFor(() => expect(mock.mockOf('sessions.list')).toHaveBeenCalled());
    typeText('/');
    await screen.findByRole('option', { name: /\/archive.*归档/ });
    await screen.findByRole('option', { name: /\/engine-only/ });
    expect(screen.queryByText('ENGINE ARCHIVE')).toBeNull();
    expect(screen.queryByText('ENGINE ARCHIVE ALIAS')).toBeNull();
    expect(screen.queryByText('ENGINE CLEAR')).toBeNull();
    expect(screen.queryByText('ENGINE FORK')).toBeNull();
    expect(mock.mockOf('sessions.setArchived')).not.toHaveBeenCalled();
  });

  it('opens the current worktree for /diff, and uses the session snapshot for /diff turn', async () => {
    const { mock, onSend } = setup();
    const open = vi.fn(async () => ({ tabId: 'diff', existing: false, selected: true }));
    const unregister = registerAgentRightOpen(open);
    const review = vi.fn();
    window.addEventListener('muster:turn-review', review);
    try {
      mock.override('git.listRepoLocations', async () => ({ repos: [{ path: 'E:/workspace', name: 'main' },
        { path: 'E:/isolated/task', name: 'isolated', worktree: true }], issues: [] }));
      const target = { kind: 'gui', id: 'current', messageId: 'completed' };
      mock.override('turnChanges.list', async () => ({ ok: true, entries: [{ target, summary: { state: 'ready', files: [{}] } }] }));
      typeText('/diff');
      fireEvent.click(await screen.findByRole('option', { name: /查看当前工作树改动/ }));
      await waitFor(() => expect(open).toHaveBeenCalledWith('ws', { kind: 'git', repoPath: 'E:/isolated/task' }, true, 'user'));
      fireEvent.keyDown(typeText('/diff turn'), { key: 'Enter' });
      await waitFor(() => expect(review.mock.calls[0]?.[0].detail.target).toEqual(target));
      expect(onSend).not.toHaveBeenCalled();
    } finally { unregister(); window.removeEventListener('muster:turn-review', review); }
  });

  it('creates a named fork without switching chats, and puts it in the selected split', async () => {
    const { mock, onSend } = setup();
    const requestSearchFocus = vi.fn();
    attachCenterSplitBridge({ getPrimary: () => ({ kind: 'session', sessionId: 'current' }),
      getSelectionScope: () => 'ws', requestSearchFocus, selectRef: vi.fn(), getPrefs: () => ({ dir: 'row', ratio: .5 }), savePrefs: vi.fn() });
    try {
      mock.override('sessions.composerFork', async () => ({ ok: true, sessionId: 'forked' }));
      typeText('/split');
      fireEvent.click(await screen.findByRole('option', { name: /添加中央分屏/ }));
      expect(getCenterSplitState()).toMatchObject({ open: true, secondary: { kind: 'empty' } });
      expect(requestSearchFocus.mock.calls).toEqual([[1]]);
      fireEvent.keyDown(typeText('/split'), { key: 'Enter' });
      expect(requestSearchFocus.mock.calls).toEqual([[1], [1]]);
      fireEvent.keyDown(typeText('/fork Alternate approach'), { key: 'Enter' });
      await waitFor(() => expect(mock.mockOf('sessions.composerFork')).toHaveBeenCalledWith({ sessionId: 'current', workspaceId: 'ws', name: 'Alternate approach' }));
      const action = await screen.findByRole('button', { name: '并排查看' });
      expect(mock.mockOf('sessions.select')).not.toHaveBeenCalled();
      fireEvent.click(action);
      expect(getCenterSplitState()).toMatchObject({ secondary: { kind: 'session', sessionId: 'forked' }, focused: 1 });
      expect(requestSearchFocus.mock.calls).toEqual([[1], [1]]);
      fireEvent.keyDown(typeText('/split'), { key: 'Enter' });
      expect(getCenterSplitState()).toMatchObject({ secondary: { kind: 'session', sessionId: 'forked' },
        tertiary: { kind: 'empty' }, focused: 2 });
      expect(requestSearchFocus.mock.calls).toEqual([[1], [1], [2]]);
      expect(onSend).not.toHaveBeenCalled();
    } finally { __resetCenterSplitForTest(); }
  });

  it('opens the handover form on a prepared fallback and cancels its draft on dismissal', async () => {
    const { mock, onSend } = setup();
    mock.override('sessions.composerFork', async () => ({ ok: true, handover: { id: 'draft', sourceId: 'current', workspaceId: 'ws',
      sourceRoot: { rootId: 'root', path: 'E:/workspace' }, name: 'Continue here', lockedTask: 'Handover background' } }));
    typeText('/fork');
    fireEvent.click(await screen.findByRole('option', { name: /分叉会话或通过交接继续/ }));
    await screen.findByRole('dialog', { name: '新建任务' });
    const task = await screen.findByRole('textbox', { name: '本次任务' });
    typeText('/fork', task);
    expect(screen.queryByRole('option', { name: /分叉会话或通过交接继续/ })).toBeNull();
    expect(mock.mockOf('sessions.composerFork')).toHaveBeenCalledTimes(1);
    expect(mock.mockOf('sessions.delegate')).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关闭新建任务' }));
    await waitFor(() => expect(mock.mockOf('sessions.canvasHandoverCancel')).toHaveBeenCalledWith('draft'));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('leaves inline slashes literal while preserving inline mentions and typed legacy /clear', async () => {
    const { onClear } = setup();
    typeText('keep this /clear');
    expect(screen.queryByRole('listbox', { name: '命令' })).toBeNull();
    expect(onClear).not.toHaveBeenCalled();
    typeText('keep this @');
    expect(screen.getByRole('listbox', { name: '引用' })).toBeTruthy();
    const editor = typeText('/clear ');
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(onClear).toHaveBeenCalledTimes(1));
  });

  it('keeps an empty mention search on Enter without sending the query', async () => {
    const { onSend } = setup();
    const editor = typeText('@sessions unavailable-query');
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(editor.textContent).toBe('@sessions unavailable-query');
  });

  it('forwards a selected current-engine command as text to onSend after host checks', async () => {
    const { onSend, onClear, mock } = setup();
    const editor = typeText('/engine-only');
    fireEvent.click(await screen.findByRole('option', { name: /\/engine-only/ }));
    expect(editor.textContent).toBe('/engine-only ');
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('/engine-only', undefined));
    expect(onClear).not.toHaveBeenCalled();
    expect(mock.mockOf('sessions.setArchived')).not.toHaveBeenCalled();
  });

  it('rejects restored text for an engine command removed from the current owner catalog', async () => {
    const { onSend, mock, rerenderCommands } = setup();
    const editor = typeText('/engine-only ');
    rerenderCommands([]);
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(mock.mockOf('notify.toast')).toHaveBeenCalled());
    expect(onSend).not.toHaveBeenCalled();
    expect(editor.textContent).toBe('/engine-only ');
  });
});
