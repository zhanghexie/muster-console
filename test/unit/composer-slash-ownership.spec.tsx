import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StoreProvider } from '../../src/renderer/src/store';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { currentApiMock } from './helpers/api-mock';
import type { ChatEngineSlashCommand } from '../../src/shared/chatSurface';

function typeText(text: string) {
  const editor = screen.getByRole('textbox');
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
    workspaceId: 'ws', runtime: 'codex', status: 'running', lifecycle: 'idle', createdAt: 1 }], activeId: 'current' }));
  mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: 'ws' }));
  mock.override('agent.listSkills', async () => ({ skills: [] }));
  const onSend = vi.fn(async () => true), onClear = vi.fn(async () => {});
  const initialCommands = [
      { name: 'archive', description: 'ENGINE ARCHIVE' },
      { name: '归档', description: 'ENGINE ARCHIVE ALIAS' },
      { name: 'clear', description: 'ENGINE CLEAR' },
      { name: 'engine-only', description: 'UNIQUE ENGINE' }
    ];
  const composer = (commands: readonly ChatEngineSlashCommand[]) => <StoreProvider><AgentComposer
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
    expect(mock.mockOf('sessions.setArchived')).not.toHaveBeenCalled();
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
