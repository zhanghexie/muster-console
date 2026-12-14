import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import type { SessionMeta } from '../../src/shared/types';
import { useComposerSessionActions, type ComposerSessionAction } from '../../src/renderer/src/components/agentComposer/useComposerSessionActions';
import { currentApiMock } from './helpers/api-mock';
import { SessionComposer } from '../../src/renderer/src/components/SessionComposer';
import { StoreProvider } from '../../src/renderer/src/store';

const row = (id: string, extra: Partial<SessionMeta> = {}): SessionMeta => ({
  id, name: id, workspaceId: 'ws', type: 'terminal', runtime: 'codex',
  status: 'running', lifecycle: 'idle', createdAt: 1, ...extra
});
let actions: ReturnType<typeof useComposerSessionActions>;
function Harness({ sessions, sessionId = 'current', workspaceId = 'ws', enabled = true }: {
  sessions: SessionMeta[]; sessionId?: string; workspaceId?: string; enabled?: boolean;
}) {
  actions = useComposerSessionActions({ sessions, sessionId, workspaceId, enabled });
  return <><textarea aria-label="draft" defaultValue="keep my draft" />{actions.node}</>;
}
function execute(action: ComposerSessionAction) { act(() => { actions.execute(action); }); }

describe('Composer session actions', () => {
  it('executes a Tab-completed archive command locally through the real Composer', async () => {
    const mock = currentApiMock();
    const workspace = { id: 'ws', name: 'Workspace', path: 'E:/workspace', openedAt: 1 };
    mock.override('sessions.list', async () => ({ sessions: [row('current')], activeId: 'current' }));
    mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: 'ws' }));
    mock.override('config.get', async () => ({ workspaces: [workspace], activeWorkspaceId: 'ws', locale: 'zh-CN' }));
    mock.override('agent.listSkills', async () => ({ skills: [] }));
    const onSend = vi.fn(async () => true);
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
    if (!document.execCommand) document.execCommand = () => false;
    render(<StoreProvider><SessionComposer workspaceId="ws" sessionId="current" surfaceKind="gui-session"
      busy={false} onSend={onSend} onClear={async () => {}} /></StoreProvider>);
    const editor = screen.getByRole('textbox');
    editor.focus();
    editor.textContent = '/arch';
    const caret = document.createRange();
    caret.selectNodeContents(editor); caret.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges(); selection.addRange(caret);
    fireEvent.input(editor);
    await screen.findByRole('option', { name: /\/archive/ });
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('/archive ');
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(mock.mockOf('sessions.setArchived')).toHaveBeenCalledTimes(1));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('offers deletion and the other session actions only for the eligible current view', () => {
    const sessions = [row('current'), row('old', { archived: true }), row('other', { workspaceId: 'elsewhere', archived: true })];
    const view = render(<Harness sessions={sessions} />);
    expect(actions.items.map(item => item.id)).toEqual(['archive', 'rename', 'pin', 'delete']);
    const stableExecute = actions.execute;
    view.rerender(<Harness sessions={sessions} sessionId="scheduler" />);
    expect(actions.items).toEqual([]);
    expect(actions.execute).toBe(stableExecute);
    view.rerender(<Harness sessions={sessions} workspaceId="empty" />);
    expect(actions.items).toEqual([]);
    expect(actions.execute('archive')).toBe(false);
    view.rerender(<Harness sessions={sessions} enabled={false} />);
    expect(actions.items).toEqual([]);
    expect(actions.execute('delete')).toBe(false);
  });

  it('archives the actual affected child tree only after default-cancel confirmation and preserves draft', async () => {
    render(<Harness sessions={[row('current'), row('child', { parentSessionId: 'current', lifecycle: 'working' })]} />);
    execute('archive'); execute('archive');
    const dialog = screen.getByRole('dialog', { name: '停止并归档？' });
    expect(within(dialog).getByRole('button', { name: '取消' })).toBe(document.activeElement);
    expect(currentApiMock().mockOf('sessions.setArchived')).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '停止并归档' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '停止并归档' }));
    await waitFor(() => expect(currentApiMock().mockOf('sessions.setArchived')).toHaveBeenCalledWith('current', true, undefined, ['child']));
    expect(currentApiMock().mockOf('sessions.setArchived')).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('textbox', { name: 'draft' }) as HTMLTextAreaElement).value).toBe('keep my draft');
  });

  it('suppresses repeated idle archives and pin mutations while the public projection catches up', async () => {
    const view = render(<Harness sessions={[row('current')]} />);
    execute('archive'); execute('archive');
    await act(async () => {});
    execute('archive');
    expect(currentApiMock().mockOf('sessions.setArchived')).toHaveBeenCalledTimes(1);
    view.rerender(<Harness sessions={[row('next')]} sessionId="next" />);
    execute('pin'); execute('pin');
    await act(async () => {});
    execute('pin');
    expect(currentApiMock().mockOf('sessions.setPinned')).toHaveBeenCalledTimes(1);
    expect(currentApiMock().mockOf('sessions.setPinned')).toHaveBeenCalledWith('next', true);
    view.rerender(<Harness sessions={[row('next', { pinned: true })]} sessionId="next" />);
    view.rerender(<Harness sessions={[row('next', { pinned: false })]} sessionId="next" />);
    execute('pin');
    await waitFor(() => expect(currentApiMock().mockOf('sessions.setPinned')).toHaveBeenCalledTimes(2));
  });

  it('focuses and selects the current name so typing immediately replaces it', async () => {
    const user = userEvent.setup();
    render(<Harness sessions={[row('current')]} />);
    const draft = screen.getByRole('textbox', { name: 'draft' });
    draft.focus();
    execute('rename');
    const name = screen.getByRole('textbox', { name: '名称' }) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.selectionStart).toBe(0);
    expect(name.selectionEnd).toBe('current'.length);
    await user.keyboard('replacement');
    expect(name.value).toBe('replacement');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(currentApiMock().mockOf('sessions.rename')).toHaveBeenCalledWith('current', 'replacement'));
    expect((draft as HTMLTextAreaElement).value).toBe('keep my draft');
  });

  it('renames the bound target after a trimmed, nonempty explicit save', async () => {
    render(<Harness sessions={[row('current')]} />);
    execute('rename');
    const name = screen.getByRole('textbox', { name: '名称' });
    fireEvent.change(name, { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: '  renamed  ' } });
    const form = name.closest('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    await waitFor(() => expect(currentApiMock().mockOf('sessions.rename')).toHaveBeenCalledWith('current', 'renamed'));
    expect(currentApiMock().mockOf('sessions.rename')).toHaveBeenCalledTimes(1);
  });

  it('previews the current session, leaves it active on cancel, and submits one confirmed archive-and-delete', async () => {
    const mock = currentApiMock();
    mock.override('sessions.previewArchiveDelete', async (id: string) => ({ fingerprint: 'proof', name: id, descendants: 1, active: 1, worktrees: [] }));
    render(<Harness sessions={[row('current'), row('old', { archived: true }), row('foreign', { archived: true, workspaceId: 'elsewhere' })]} />);
    execute('delete');
    let confirm = await screen.findByRole('dialog', { name: '删除会话' });
    expect(within(confirm).getByText(/current/)).toBeTruthy();
    expect(within(confirm).getByText(/中断 1 个/)).toBeTruthy();
    const cancel = within(confirm).getByRole('button', { name: '取消' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(mock.mockOf('sessions.archiveAndDelete')).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除会话' })).toBeNull());
    execute('delete');
    confirm = await screen.findByRole('dialog', { name: '删除会话' });
    expect(mock.mockOf('sessions.previewArchiveDelete')).toHaveBeenCalledWith('current', 'ws');
    const apply = within(confirm).getByRole('button', { name: '删除会话' });
    fireEvent.click(apply); fireEvent.click(apply);
    await waitFor(() => expect(mock.mockOf('sessions.archiveAndDelete')).toHaveBeenCalledWith('current', 'ws', { fingerprint: 'proof', keepWorktrees: false }));
    expect(mock.mockOf('sessions.archiveAndDelete')).toHaveBeenCalledTimes(1);
    expect(mock.mockOf('sessions.setArchived')).not.toHaveBeenCalled();
    expect(mock.mockOf('sessions.close')).not.toHaveBeenCalled();
  });

  it('unmounts stale confirmations on a view change and ignores late delete previews', async () => {
    let resolvePreview!: (value: unknown) => void;
    currentApiMock().override('sessions.previewArchiveDelete', () => new Promise(resolve => { resolvePreview = resolve; }));
    const sessions = [row('current', { lifecycle: 'working' }), row('next'), row('old', { archived: true })];
    const view = render(<Harness sessions={sessions} />);
    execute('archive');
    view.rerender(<Harness sessions={sessions} sessionId="next" />);
    expect(screen.queryByRole('dialog', { name: '停止并归档？' })).toBeNull();
    expect(currentApiMock().mockOf('sessions.setArchived')).not.toHaveBeenCalled();
    execute('delete');
    view.rerender(<Harness sessions={sessions} workspaceId="elsewhere" />);
    await act(async () => resolvePreview({ fingerprint: 'proof', name: 'next', descendants: 0, active: 0, worktrees: [] }));
    expect(screen.queryByRole('dialog', { name: '删除会话' })).toBeNull();
    expect(currentApiMock().mockOf('sessions.archiveAndDelete')).not.toHaveBeenCalled();
  });

  it('reports a deletion failure after the archive moves the user to another session', async () => {
    const mock = currentApiMock();
    mock.override('sessions.previewArchiveDelete', async (id: string) => ({ fingerprint: 'proof', name: id, descendants: 0, active: 0, worktrees: [] }));
    let rejectDelete!: (error: Error) => void;
    mock.override('sessions.archiveAndDelete', () => new Promise((_, reject) => { rejectDelete = reject; }));
    const view = render(<Harness sessions={[row('current'), row('next')]} />);
    execute('delete');
    const confirm = await screen.findByRole('dialog', { name: '删除会话' });
    fireEvent.click(within(confirm).getByRole('button', { name: '删除会话' }));
    view.rerender(<Harness sessionId="next" sessions={[row('current', { archived: true }), row('next')]} />);
    await act(async () => rejectDelete(new Error("Error invoking remote method 'sessions:archiveAndDelete': Error: 已归档，删除失败：目录有改动")));
    expect(mock.mockOf('notify.toast')).toHaveBeenCalledWith({ text: '已归档，删除失败：目录有改动' });
    expect(screen.queryByRole('dialog', { name: '删除会话' })).toBeNull();
  });
});
