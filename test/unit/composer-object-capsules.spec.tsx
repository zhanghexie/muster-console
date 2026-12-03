import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerEditable } from '../../src/renderer/src/components/ComposerEditable';
import { encodeComposerObjectReference } from '../../src/shared/composerObjectReferences';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { StoreProvider, useSideDockRequests } from '../../src/renderer/src/store';
import { registerAgentRightFocus, registerRightPanelState } from '../../src/renderer/src/rightPanelState';
import { currentApiMock } from './helpers/api-mock';

describe('Composer object capsule', () => {
  it('offers sessions in the same menu, includes archives explicitly and inserts without navigation', async () => {
    const mock = currentApiMock();
    const workspace = { id: 'object-w', name: 'Objects', path: '/project', openedAt: 1 };
    mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: workspace.id }));
    mock.override('config.get', async () => ({ workspaces: [workspace], activeWorkspaceId: workspace.id }));
    mock.override('workspaces.listFiles', async () => ({ files: [] }));
    mock.override('sessions.list', async () => ({ activeId: null, sessions: [
      { id: 'build', workspaceId: workspace.id, name: '构建报告', type: 'terminal', runtime: 'pi', createdAt: 1 },
      { id: 'old', workspaceId: workspace.id, name: '历史记录', type: 'terminal', runtime: 'pi', createdAt: 2, archived: true }
    ] }));
    Element.prototype.scrollIntoView = () => {};
    if (!document.execCommand) document.execCommand = () => false;
    render(<StoreProvider><AgentComposer workspaceId={workspace.id} surfaceKind="dispatch" busy={false} onSend={vi.fn()} /></StoreProvider>);
    await act(async () => {});
    const editor = screen.getByRole('textbox');
    editor.focus(); editor.textContent = '@';
    const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    fireEvent.input(editor);
    fireEvent.click(await screen.findByRole('button', { name: /^会话$/ }));
    expect(editor.textContent).toBe('@会话 ');
    const include = await screen.findByRole('option', { name: '包含归档会话' });
    expect(screen.queryByRole('option', { name: /历史记录/ })).toBeNull();
    fireEvent.mouseDown(include); fireEvent.click(include);
    expect(await screen.findByRole('option', { name: /历史记录/ })).toBeTruthy();
    const build = screen.getByRole('option', { name: /构建报告/ });
    fireEvent.mouseDown(build); fireEvent.click(build);
    await waitFor(() => expect(editor.querySelector('.is-object')?.textContent).toContain('@构建报告'));
    expect(mock.mockOf('sessions.select')).not.toHaveBeenCalled();
    expect(editor.querySelector('.is-object')?.getAttribute('data-token')).toContain('object:');
  });
  it('restores a compact accessible capsule, navigates explicitly and deletes atomically', () => {
    const reference = { kind: 'session' as const, workspaceId: 'w', sessionId: 's', title: '构建报告' };
    const token = encodeComposerObjectReference(reference);
    const click = vi.fn(), change = vi.fn();
    render(<ComposerEditable value={token} onChange={change} onObjectTokenClick={click} />);
    expect(screen.getByText('@构建报告').getAttribute('role')).toBe('button');
    expect(screen.getByRole('textbox').textContent).not.toContain('object:');
    fireEvent.mouseDown(screen.getByText('@构建报告'));
    expect(click).toHaveBeenCalledWith(reference);
    fireEvent.keyDown(screen.getByText('@构建报告'), { key: 'Backspace' });
    expect(screen.getByRole('textbox').textContent).toBe('');
    expect(change).toHaveBeenCalled();
  });
  it('includes pinned session tabs and reveals the workspace only when a page capsule is clicked', async () => {
    const mock = currentApiMock();
    const workspace = { id: 'tab-w', name: 'Tabs', path: '/project', openedAt: 1 };
    mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: workspace.id }));
    mock.override('config.get', async () => ({ workspaces: [workspace], activeWorkspaceId: workspace.id }));
    mock.override('workspaces.listFiles', async () => ({ files: [] }));
    mock.override('sessions.list', async () => ({ activeId: null, sessions: [
      { id: 'pinned', workspaceId: workspace.id, name: '固定会话', type: 'terminal', runtime: 'pi', createdAt: 1 },
      { id: 'other', workspaceId: workspace.id, name: '普通会话', type: 'terminal', runtime: 'pi', createdAt: 2 }
    ] }));
    Element.prototype.scrollIntoView = () => {};
    if (!document.execCommand) document.execCommand = () => false;
    const content = { kind: 'web' as const, browserId: 'browser', url: 'https://example.com/report', title: '构建页面' };
    const unregisterPanel = registerRightPanelState(() => ({ workspaceId: workspace.id, sessionId: '', selectedTabId: null, editors: [], tabs: [
      { id: 'page-tab', pinned: false, origin: 'user', content },
      { id: 'session-tab', pinned: true, origin: 'user', content: { kind: 'session', sessionId: 'pinned', title: '固定会话' } }
    ] }));
    const focus = vi.fn((_workspaceId: string, tabId: string) => ({ tabId, selected: true as const }));
    const unregisterFocus = registerAgentRightFocus(focus);
    const dockChange = vi.fn();
    function Probe() { useSideDockRequests(dockChange); return null; }
    try {
      render(<StoreProvider><Probe /><AgentComposer workspaceId={workspace.id} surfaceKind="dispatch" busy={false} onSend={vi.fn()} /></StoreProvider>);
      await act(async () => {});
      const editor = screen.getByRole('textbox');
      editor.focus(); editor.textContent = '@页签';
      const caret = document.createRange(); caret.selectNodeContents(editor); caret.collapse(false);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(caret);
      fireEvent.input(editor);
      expect(await screen.findByRole('option', { name: /固定会话/ })).toBeTruthy();
      expect(screen.queryByRole('option', { name: /普通会话/ })).toBeNull();
      fireEvent.click(screen.getByRole('option', { name: /构建页面/ }));
      expect(focus).not.toHaveBeenCalled();
      expect(dockChange).not.toHaveBeenCalled();
      fireEvent.mouseDown(screen.getByText('@构建页面'));
      expect(focus).toHaveBeenCalledWith(workspace.id, 'page-tab', JSON.stringify(content));
      await waitFor(() => expect(dockChange).toHaveBeenCalledWith(expect.objectContaining({ dock: 'git' })));
    } finally {
      unregisterFocus();
      unregisterPanel();
    }
  });
});
