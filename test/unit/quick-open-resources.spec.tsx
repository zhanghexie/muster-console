import React, { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QuickOpen } from '../../src/renderer/src/components/QuickOpen';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { publishPaletteRightWorkspace } from '../../src/renderer/src/paletteRightWorkspace';
import { StoreProvider } from '../../src/renderer/src/store';
import { initialRightWorkspace, reduceRightWorkspace, rightContentKey } from '../../src/shared/rightWorkspace';
import { rightLayoutBeside } from '../../src/shared/rightPanelLayout';
import { currentApiMock } from './helpers/api-mock';
import { applyLocaleSetting, getResolvedLocale } from '../../src/shared/i18n';
import { useRightWorkspaceSplit } from '../../src/renderer/src/hooks/useRightWorkspaceSplit';

const workspace = { id: 'quick-resources', name: '项目', path: '/repo', openedAt: 1 };
const tab = { kind: 'web' as const, browserId: 'live-doc', url: 'https://example.com/live', title: '现有页面' };

function setup() {
  const mock = currentApiMock();
  const workspaces = { workspaces: [workspace], activeWorkspaceId: workspace.id };
  mock.override('workspaces.list', async () => workspaces);
  mock.override('config.get', async () => ({ ...workspaces, locale: 'zh-CN' }));
  const open = vi.fn(async () => true), onClose = vi.fn(), onOpenPanel = vi.fn(() => true);
  const model = reduceRightWorkspace(initialRightWorkspace(workspace.id), { type: 'open', content: tab, scope: 'workspace' });
  model.bookmarks[workspace.id] = [{ id: 'folder', label: '发布资料', children: [{ id: 'manual', label: '操作手册', url: 'https://example.com/manual' }] }];
  const release = publishPaletteRightWorkspace({ model, bookmarkError: null, open });
  Element.prototype.scrollIntoView = () => {};
  const view = render(<StoreProvider><KeybindingProvider><QuickOpen workspaceId={workspace.id} mode="goto" seq={0}
    onRequestMode={vi.fn()} onOpenSettings={vi.fn()} onOpenPanel={onOpenPanel} onClose={onClose} /></KeybindingProvider></StoreProvider>);
  const input = screen.getByRole('combobox');
  return { open, onClose, onOpenPanel, input, finish: () => { view.unmount(); release(); } };
}

it('按书签文件夹命中并用 Shift+Enter 发出分屏请求', async () => {
  const test = setup();
  try {
    fireEvent.click(screen.getByRole('tab', { name: '书签' }));
    fireEvent.change(test.input, { target: { value: '发布资料' } });
    expect(screen.getByRole('option', { name: /操作手册.*发布资料/ })).toBeTruthy();
    fireEvent.keyDown(test.input, { key: 'Enter', shiftKey: true });
    await waitFor(() => expect(test.onClose).toHaveBeenCalledOnce());
    expect(test.open).toHaveBeenCalledWith({ kind: 'bookmark', url: 'https://example.com/manual' }, true);
  } finally { test.finish(); }
});

it('shows the bookmark copy action in English', async () => {
  const previous = getResolvedLocale();
  applyLocaleSetting('en');
  const test = setup();
  try {
    fireEvent.click(screen.getByRole('tab', { name: 'Bookmark' }));
    fireEvent.change(test.input, { target: { value: '操作手册' } });
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  } finally {
    test.finish();
    applyLocaleSetting(previous);
  }
});

it('打开实际面板并按已开标签身份跳转', async () => {
  const test = setup();
  try {
    fireEvent.click(screen.getByRole('tab', { name: '面板' }));
    fireEvent.change(test.input, { target: { value: '记忆中心' } });
    fireEvent.keyDown(test.input, { key: 'Enter' });
    expect(test.onOpenPanel).toHaveBeenCalledWith('memory', false);
    fireEvent.click(screen.getByRole('tab', { name: '已打开' }));
    fireEvent.change(test.input, { target: { value: '现有页面' } });
    fireEvent.keyDown(test.input, { key: 'Enter' });
    await waitFor(() => expect(test.open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tab', id: 'right-1', contentKey: rightContentKey(tab) }), false));
  } finally { test.finish(); }
});

it('分屏优先复用、填空和扩到三格，满格后交还布局选择器', () => {
  const two = { selectedTabId: 'a', split: { layoutId: 'halves' as const, tabIds: ['a', 'b'] } };
  expect(rightLayoutBeside(two, 'b')).toEqual({ ...two, selectedTabId: 'b' });
  expect(rightLayoutBeside({ ...two, split: { ...two.split, tabIds: ['a', null] } }, 'c')?.split?.tabIds).toEqual(['a', 'c']);
  const three = rightLayoutBeside(two, 'c')!;
  expect(three.split?.tabIds).toEqual(['a', 'b', 'c']);
  expect(rightLayoutBeside(three, 'd')).toBeNull();
});

it('三格都占用时只替换用户明确选中的格，保留原标签', () => {
  const tabs = ['a', 'b', 'c', 'd'].map(id => ({ id, content: tab, scope: 'workspace' as const, workspaceId: workspace.id, sessionId: '', pinned: false, preview: false }));
  const { result } = renderHook(() => {
    const [selected, select] = useState('a');
    return useRightWorkspaceSplit('scope', tabs, selected, false, id => { select(id); return true; });
  });
  act(() => result.current.apply({ selectedTabId: 'a', split: { layoutId: 'thirds', tabIds: ['a', 'b', 'c'] } }));
  const destination = { layoutId: 'thirds', index: 1 } as const;
  expect(result.current.preview('d', destination)).toBeNull();
  act(() => result.current.commit('d', destination, true));
  expect(result.current.snapshot?.tabIds).toEqual(['a', 'd', 'c']);
  expect(tabs.map(item => item.id)).toEqual(['a', 'b', 'c', 'd']);
});

it('归档后立即从空搜索和会话档移除，恢复后重新可搜', async () => {
  const test = setup();
  const active = { id: 'archive-transition', name: '阶段记录', workspaceId: workspace.id, type: 'terminal' as const, createdAt: 1 };
  const publish = async (archived: boolean) => {
    await act(async () => currentApiMock().emit('sessions:changed', { sessions: [{ ...active, archived }], activeId: null }));
  };
  try {
    await screen.findByRole('option', { name: /项目/ });
    await publish(false);
    expect(screen.getByRole('option', { name: /阶段记录/ })).toBeTruthy();
    await publish(true);
    expect(screen.queryByRole('option', { name: /阶段记录/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '会话' }));
    fireEvent.change(test.input, { target: { value: '阶段记录' } });
    expect(screen.queryByRole('option', { name: /阶段记录/ })).toBeNull();
    await publish(false);
    expect(screen.getByRole('option', { name: /阶段记录/ })).toBeTruthy();
  } finally { test.finish(); }
});
