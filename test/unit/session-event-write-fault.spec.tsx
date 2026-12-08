import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChatSurface, ChatSurfaceSnapshot } from '../../src/shared/chatSurface';
import type { SessionMeta } from '../../src/shared/types';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { setFilterActiveWorkspace, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

const session: SessionMeta = {
  id: 'write-fault', type: 'terminal', runtime: 'codex-gui', name: '写入故障会话',
  workspaceId: 'w', createdAt: 1, lifecycle: 'working', status: 'running'
};
const fault = { reason: 'disk-full', code: 'ENOSPC', updatedAt: 2, pendingBytes: 7033, storage: 'pending' } as const;
const workspace = { id: 'w', path: '/fixture', name: '测试', openedAt: 1 };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFreeViewMode('status');
  setFilterActiveWorkspace(false);
  const mock = currentApiMock();
  mock.override('config.get', async () => ({ workspaces: [workspace], activeWorkspaceId: 'w', locale: 'zh-CN' }));
  mock.override('workspaces.list', async () => ({ workspaces: [workspace], activeWorkspaceId: 'w' }));
  mock.override('sessions.list', async () => ({ sessions: [session], activeId: session.id }));
});

it('replaces an active composer with the write fault and allows continuation while storage is still pending', async () => {
  const snapshot: ChatSurfaceSnapshot = { messages: [{ id: 'evidence', role: 'user', ts: Date.now(),
    parts: [{ kind: 'text', text: '已落盘证据' }] }], busy: true, queuedCount: 0, queuedItems: [],
    status: null, mode: null, preset: null };
  const surface: ChatSurface = { sessionId: session.id, caps: { surfaceKind: 'gui-session', draftKey: session.id },
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    actions: { send: async () => true, stop: vi.fn(), clear: async () => {}, cancelQueued: () => {}, retry: () => {} } };
  const mock = currentApiMock();
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true });
  let current = session;
  mock.override('sessions.list', async () => ({ sessions: [current], activeId: session.id }));
  const publish = (eventWriteFault?: SessionMeta['eventWriteFault']) => {
    current = { ...session, eventWriteFault };
    act(() => mock.emit('sessions:changed', { sessions: [current], activeId: session.id }));
  };
  let registryWritable = false;
  mock.override('sessions.resumeInterrupted', async () => {
    if (!registryWritable) throw new Error('无法保存会话的续作数据（ENOSPC）。请打开本机存储，释放空间后重试。');
    return { session: { ...session, id: 'next-session' }, messageStored: true };
  });
  await act(async () => { render(<StoreProvider><ChatSurfaceView surface={surface} workspaceId="w" findEnabled={false} /></StoreProvider>); });
  const editor = screen.getByRole('textbox');
  expect(editor.getAttribute('aria-placeholder')).toMatch(/Agent 正在工作/);

  publish(fault);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/磁盘空间不足.*ENOSPC/));
  expect(screen.getByRole('alert').textContent).toMatch(/释放空间/);
  expect(editor.getAttribute('aria-placeholder')).toBe('');
  expect(editor.getAttribute('contenteditable')).toBe('false');
  expect(screen.getByText('已落盘证据')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '中断' }));
  expect(mock.mockOf('agentSession.abort')).toHaveBeenCalledWith(session.id);
  expect(screen.queryByRole('button', { name: '带上下文续作' })).toBeNull();

  publish({ ...fault, cleanup: 'released' });
  expect(screen.getByRole('alert').textContent).toMatch(/可以尝试带上下文续作/);
  fireEvent.click(screen.getByRole('button', { name: '带上下文续作' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/无法保存会话的续作数据.*本机存储/));
  expect(editor.getAttribute('aria-placeholder')).toBe('');
  expect(mock.mockOf('sessions.select')).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '复制内容' }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith('已落盘证据'));
  registryWritable = true;
  fireEvent.click(screen.getByRole('button', { name: '带上下文续作' }));
  await waitFor(() => expect(mock.mockOf('sessions.select')).toHaveBeenCalledWith('next-session'));
  expect(mock.mockOf('sessions.resumeInterrupted').mock.calls).toEqual([[session.id], [session.id]]);
  publish({ ...fault, cleanup: 'released', resumedTo: 'next-session' });
  expect(screen.getByRole('alert').textContent).toMatch(/已带上下文续作到会话 next-session/);
  expect(screen.queryByRole('button', { name: '带上下文续作' })).toBeNull();
  publish();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(editor.getAttribute('contenteditable')).toBe('true');
});

it('moves the fault to the attention column with a reason and action, even with stale active state', async () => {
  const mock = currentApiMock();
  mock.override('sessions.list', async () => ({ activeId: session.id, sessions: [{
    ...session, eventWriteFault: fault, liveStatus: { label: '正在工作', kind: 'active', ts: 1 }
  }] }));
  const view = render(<StoreProvider><BoardPanel onClose={() => {}} /></StoreProvider>);
  const name = await screen.findByRole('button', { name: session.name });
  const card = name.closest('.board-card')!;
  expect(card.textContent).toMatch(/磁盘空间不足/);
  expect(card.textContent).toMatch(/释放空间/);
  expect(card.textContent).not.toMatch(/正在工作/);
  expect(card.closest('.board-column')?.textContent).toMatch(/需要你/);
  expect(view.container.querySelector('.board-card [aria-label="待验收"]')).toBeNull();
});
