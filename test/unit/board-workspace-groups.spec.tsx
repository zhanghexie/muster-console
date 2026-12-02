import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { StoreProvider } from '../../src/renderer/src/store';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { getFreeViewLayout, setBoardFilterPanelIds, setBoardFilterWorkspaceIds, setFilterActiveWorkspace, setFreeViewLayout, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { emptyFreeViewLayout } from '../../src/renderer/src/panels/freeViewGeom';
import { currentApiMock } from './helpers/api-mock';
import type { BoardTodo } from '../../src/shared/boardTodo';
import type { SessionMeta } from '../../src/shared/types';

const workspaces = [
  { id: 'a', name: 'Alpha', path: 'E:/alpha', openedAt: 1 },
  { id: 'b', name: 'Beta', path: 'E:/beta', openedAt: 2 }
];
function session(id: string, name: string, workspaceId: string | undefined, extra: Partial<SessionMeta> = {}): SessionMeta {
  return { id, name, workspaceId, type: 'terminal', createdAt: 1, lastUsedAt: 1,
    launchKind: 'agent', runtime: 'pi', status: 'running', lifecycle: 'idle', ...extra };
}
beforeEach(() => { setFilterActiveWorkspace(false); setBoardFilterWorkspaceIds(null); setBoardFilterPanelIds(null); setFreeViewMode('status'); });

it('空看板使用内容自适应空态，不继承侧栏固定高度的会话行', async () => {
  const mock = currentApiMock();
  mock.override('workspaces.list', () => Promise.resolve({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('sessions.list', () => Promise.resolve({ activeId: null, sessions: [] }));
  const view = render(<StoreProvider><BoardPanel /></StoreProvider>);
  const description = await screen.findByText('所有工作区都还没有工作会话');
  const empty = description.closest('.board-empty')!;
  expect(empty.classList.contains('ui-empty')).toBe(true);
  // .session-empty is the left sidebar's 38px row. Reusing it collapses the
  // multi-line board placeholder and clips its 56px brand mark.
  expect(empty.classList.contains('session-empty')).toBe(false);
  const logo = empty.querySelector('svg')!;
  expect(logo.getAttribute('height')).toBe('56');
  expect(empty.querySelectorAll('p')).toHaveLength(2);
  expect(view.container.querySelector('[data-zone="working"]')?.contains(empty)).toBe(true);
});

it('按列和工作区分组，折叠独立且切换过滤后保留；单区仍显示文件夹', async () => {
  const user = userEvent.setup();
  const mock = currentApiMock();
  mock.override('workspaces.list', () => Promise.resolve({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('config.get', () => Promise.resolve({ workspaces, activeWorkspaceId: 'a', locale: 'zh-CN' }));
  mock.override('sessions.list', () => Promise.resolve({ activeId: null, sessions: [
    session('one', 'Alpha 工作', 'a', { lifecycle: 'working' }),
    session('two', 'Beta 空闲', 'b'),
    session('three', 'Alpha 待验收', 'a', { phase: { value: 'needs_you', source: 'model', ts: 1 } }),
    session('four', 'Beta 归档', 'b', { archived: true, status: 'exited', lifecycle: 'exited' }),
    session('five', '无归属会话', undefined)
  ] }));
  const view = render(<StoreProvider><BoardPanel /></StoreProvider>);
  const work = await waitFor(() => {
    const column = view.container.querySelector<HTMLElement>('[data-zone="working"]');
    expect(column?.textContent).toContain('Beta 空闲');
    expect(column?.querySelector('.board-workspace-group')?.textContent).toContain('Alpha 工作');
    return column!;
  }, { timeout: 5000 });
  const alpha = within(work).getByRole('button', { name: /^Alpha · \d+$/ });
  const beta = within(work).getByRole('button', { name: /^Beta · \d+$/ });
  const alphaGroup = alpha.closest('.board-workspace-group')!;
  const betaGroup = beta.closest('.board-workspace-group')!;
  expect(alphaGroup.textContent).toContain('Alpha 工作');
  expect(alphaGroup.querySelector('.board-sched-card')).toBeNull();
  expect(betaGroup.textContent).toContain('Beta 空闲');
  expect(betaGroup.textContent).not.toContain('Alpha 工作');
  expect(within(work).getByRole('button', { name: /^未归属 · \d+$/ })).toBeTruthy();
  expect(alphaGroup.querySelector('.board-card-ws')).toBeNull();
  const needs = view.container.querySelector<HTMLElement>('[data-zone="needsYou"]')!;
  expect(within(needs).getByRole('button', { name: /^Alpha · \d+$/ })).toBeTruthy();
  expect(needs.textContent).toContain('Alpha 待验收');
  const archive = view.container.querySelector<HTMLElement>('[data-zone="archived"]')!;
  expect(within(archive).getByRole('button', { name: /^Beta · \d+$/ })).toBeTruthy();
  expect(archive.textContent).toContain('Beta 归档');
  await user.click(alpha);
  expect(alpha.getAttribute('aria-expanded')).toBe('false');
  const body = document.getElementById(alpha.getAttribute('aria-controls')!)!;
  expect(body.getAttribute('aria-hidden')).toBe('true');
  expect(body.hasAttribute('inert')).toBe(true);
  expect(beta.getAttribute('aria-expanded')).toBe('true');
  await user.click(alpha);
  expect(alpha.getAttribute('aria-expanded')).toBe('true');
  expect(body.hasAttribute('inert')).toBe(false);
  await user.click(alpha);
  await waitFor(() => expect(body.textContent).not.toContain('Alpha 工作'));
  const filterButton = screen.getByRole('button', { name: '过滤' });
  await user.click(filterButton);
  const filter = await screen.findByRole('dialog', { name: '过滤' });
  expect(within(filter).getByRole('button', { name: '当前工作区' })).toBeTruthy();
  await user.click(within(filter).getByRole('button', { name: '当前工作区' }));
  const filteredAlpha = await waitFor(() => {
    expect(work.querySelectorAll('.board-workspace-group')).toHaveLength(1);
    const heading = within(work).getByRole('button', { name: 'Alpha · 1' });
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(work.textContent).not.toContain('Beta 空闲');
    return heading;
  });
  // The filter preserves the group's collapse state. Open it to verify the card.
  await user.click(filteredAlpha);
  await waitFor(() => {
    expect(work.textContent).toContain('Alpha 工作');
    expect(work.textContent).not.toContain('Beta 空闲');
  }, { timeout: 5000 });
  await user.click(filteredAlpha);
  await user.click(filterButton);
  const reopenedFilter = within(await screen.findByRole('dialog', { name: '过滤' }));
  await user.click(reopenedFilter.getByRole('button', { name: '全选工作区' }));
  const betaOption = reopenedFilter.getByRole('checkbox', { name: 'Beta' });
  expect(betaOption.closest('label')?.querySelector('.filter-color-dot')).toBeNull();
  await user.click(betaOption);
  await user.click(reopenedFilter.getByRole('checkbox', { name: '未归属' }));
  await waitFor(() => {
    expect(work.querySelectorAll('.board-workspace-group')).toHaveLength(1);
    expect(within(work).getByRole('button', { name: /^Alpha · \d+$/ }).getAttribute('aria-expanded')).toBe('false');
    expect(work.textContent).not.toContain('Beta 空闲');
  }, { timeout: 5000 });
  await user.click(reopenedFilter.getByRole('button', { name: '全选工作区' }));
  await waitFor(() => {
    const restored = within(work).getByRole('button', { name: /^Alpha · \d+$/ });
    expect(restored.getAttribute('aria-expanded')).toBe('false');
    expect(within(work).getByRole('button', { name: /^Beta · \d+$/ }).getAttribute('aria-expanded')).toBe('true');
  });
});

it('当前工作区筛选随切换更新会话与代办，且保留画布落点', async () => {
  const user = userEvent.setup();
  const mock = currentApiMock();
  const todos: BoardTodo[] = workspaces.map(({ id, name }) => ({
    id: `todo:${id}`, name: `${name} 代办`, workspaceId: id, task: '任务内容',
    runtime: '', surface: 'chat', advanced: {}, isolate: false, createdAt: 1, updatedAt: 2
  }));
  mock.override('workspaces.list', async () => ({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('config.get', async () => ({ workspaces, activeWorkspaceId: 'a', locale: 'zh-CN' }));
  mock.override('sessions.list', async () => ({ activeId: null, sessions: [
    session('session:a', 'Alpha 会话', 'a'), session('session:b', 'Beta 会话', 'b')
  ] }));
  mock.override('boardTodos.list', async () => todos);
  const view = render(<StoreProvider><BoardPanel /></StoreProvider>);
  const status = within(view.container.querySelector<HTMLElement>('.board-status-body')!);
  const canvasIds = () => Array.from(view.container.querySelectorAll('[data-cnode]'), node => node.getAttribute('data-cnode')).sort();
  const allIds = ['session:a', 'session:b', 'todo:a', 'todo:b'];
  await waitFor(() => expect(canvasIds()).toEqual(allIds));
  const positions = structuredClone(getFreeViewLayout().nodes);

  const filterButton = screen.getByRole('button', { name: '过滤' });
  await user.click(filterButton);
  const menu = within(await screen.findByRole('dialog', { name: '过滤' }));
  const current = menu.getByRole('button', { name: '当前工作区' });
  await user.click(current);
  expect(status.getByText('Alpha 会话')).toBeTruthy();
  expect(status.getByText('Alpha 代办')).toBeTruthy();
  expect(status.queryByText('Beta 会话')).toBeNull();
  expect(status.queryByText('Beta 代办')).toBeNull();

  act(() => mock.emit('workspaces:changed', { workspaces, activeWorkspaceId: 'b' }));
  expect(status.queryByText('Alpha 会话')).toBeNull();
  expect(status.queryByText('Alpha 代办')).toBeNull();
  expect(status.getByText('Beta 会话')).toBeTruthy();
  expect(status.getByText('Beta 代办')).toBeTruthy();
  expect(current.getAttribute('aria-pressed')).toBe('true');
  expect(menu.getByRole<HTMLInputElement>('checkbox', { name: 'Alpha' }).checked).toBe(false);
  expect(menu.getByRole<HTMLInputElement>('checkbox', { name: 'Beta' }).checked).toBe(true);
  expect(filterButton.getAttribute('data-filtered')).toBe('true');
  await waitFor(() => {
    expect(JSON.parse(localStorage.getItem('gboard.freeview.v1') ?? 'null')).toMatchObject({
      filterActiveWorkspace: true, filterWorkspaceIds: null
    });
  });

  await user.click(screen.getByRole('tab', { name: '自由' }));
  expect(canvasIds()).toEqual(['session:b', 'todo:b']);
  act(() => mock.emit('workspaces:changed', { workspaces, activeWorkspaceId: 'a' }));
  expect(canvasIds()).toEqual(['session:a', 'todo:a']);
  expect(getFreeViewLayout().nodes).toEqual(positions);

  await user.click(filterButton);
  const all = within(await screen.findByRole('dialog', { name: '过滤' })).getByRole('button', { name: '全选工作区' });
  await user.click(all);
  act(() => mock.emit('workspaces:changed', { workspaces, activeWorkspaceId: 'b' }));
  expect(canvasIds()).toEqual(allIds);
  expect(getFreeViewLayout().nodes).toEqual(positions);
  expect(all.getAttribute('aria-pressed')).toBe('true');
  expect(filterButton.hasAttribute('data-filtered')).toBe(false);
});

it('显式多选不会随当前工作区变动，手选单区也不显示为跟随模式', async () => {
  const user = userEvent.setup();
  const mock = currentApiMock();
  mock.override('workspaces.list', async () => ({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('config.get', async () => ({ workspaces, activeWorkspaceId: 'a', locale: 'zh-CN' }));
  mock.override('sessions.list', async () => ({ activeId: null, sessions: [
    session('one', 'Alpha 会话', 'a'), session('two', 'Beta 会话', 'b'), session('three', '无归属会话', undefined)
  ] }));
  const view = render(<StoreProvider><BoardPanel /></StoreProvider>);
  const status = within(view.container.querySelector<HTMLElement>('.board-status-body')!);
  await status.findByText('无归属会话');
  const filterButton = screen.getByRole('button', { name: '过滤' });
  await user.click(filterButton);
  const menu = within(await screen.findByRole('dialog', { name: '过滤' }));
  await user.click(menu.getByRole('checkbox', { name: '未归属' }));
  act(() => mock.emit('workspaces:changed', { workspaces, activeWorkspaceId: 'b' }));
  expect(status.getByText('Alpha 会话')).toBeTruthy();
  expect(status.getByText('Beta 会话')).toBeTruthy();
  expect(status.queryByText('无归属会话')).toBeNull();

  await user.click(menu.getByRole('checkbox', { name: 'Alpha' }));
  expect(status.queryByText('Alpha 会话')).toBeNull();
  expect(status.getByText('Beta 会话')).toBeTruthy();
  expect(menu.getByRole('button', { name: '当前工作区' }).getAttribute('aria-pressed')).toBe('false');
  expect(filterButton.getAttribute('data-filtered')).toBe('true');

  await user.click(menu.getByRole('button', { name: '全选工作区' }));
  expect(status.getByText('无归属会话')).toBeTruthy();
  expect(filterButton.hasAttribute('data-filtered')).toBe(false);
});

it('过滤菜单可独立多选面板，并保留工作区与面板快捷入口', async () => {
  const user = userEvent.setup();
  const mock = currentApiMock();
  mock.override('workspaces.list', () => Promise.resolve({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('config.get', () => Promise.resolve({ workspaces, activeWorkspaceId: 'a', locale: 'zh-CN' }));
  mock.override('sessions.list', () => Promise.resolve({ activeId: null, sessions: [
    session('working', '进行中', 'a', { lifecycle: 'working' }),
    session('archived', '已归档', 'a', { archived: true, status: 'exited', lifecycle: 'exited' })
  ] }));
  render(<StoreProvider><BoardPanel /></StoreProvider>);
  await screen.findByText('进行中');
  await user.click(screen.getByRole('button', { name: '过滤' }));
  const menu = await screen.findByRole('dialog', { name: '过滤' });
  expect(within(menu).getByRole('button', { name: '当前工作区' })).toBeTruthy();
  expect(within(menu).getByRole('button', { name: '全选工作区' })).toBeTruthy();
  expect(within(menu).getByRole('button', { name: '全选面板' })).toBeTruthy();
  const archived = within(menu).getByRole<HTMLInputElement>('checkbox', { name: '归档' });
  expect(archived.checked).toBe(true);
  expect(archived.closest('label')?.querySelector('.filter-color-dot')).toBeTruthy();
  archived.focus();
  await user.keyboard(' ');
  expect(archived.checked).toBe(false);
  expect(document.querySelector('[data-zone="archived"]')).toBeNull();
  await user.click(within(menu).getByRole('button', { name: '全选面板' }));
  expect(document.querySelector('[data-zone="archived"]')).toBeTruthy();
  expect(archived.checked).toBe(true);
});

it('工作流会话默认隐藏，可与工作区和面板过滤组合，关闭后保留画布位置', async () => {
  setFreeViewLayout(emptyFreeViewLayout());
  const user = userEvent.setup();
  const mock = currentApiMock();
  mock.override('workspaces.list', async () => ({ workspaces, activeWorkspaceId: 'a' }));
  mock.override('config.get', async () => ({ workspaces, activeWorkspaceId: 'a', locale: 'zh-CN' }));
  mock.override('sessions.list', async () => ({ activeId: null, sessions: [
    session('ordinary', '普通编排会话', 'a', { orchestrated: true }),
    session('workflow-alpha', 'Alpha 工作流', 'a', { meta: { workflowRunId: 'alpha-run' } }),
    session('workflow-archived', '已归档工作流会话', 'a', {
      archived: true, status: 'exited', lifecycle: 'exited', meta: { workflowGraphRunId: 'archived-run' }
    }),
    session('workflow-retained', 'Beta 历史工作流', 'b')
  ] }));
  const view = render(<StoreProvider><BoardPanel workflowSessionIds={new Set(['workflow-retained'])} /></StoreProvider>);
  const status = within(view.container.querySelector<HTMLElement>('.board-status-body')!);
  const canvasIds = () => Array.from(view.container.querySelectorAll('[data-cnode]'), node => node.getAttribute('data-cnode')).sort();
  await status.findByText('普通编排会话');
  expect(status.queryByText('Alpha 工作流')).toBeNull();
  expect(status.queryByText('已归档工作流会话')).toBeNull();
  expect(status.queryByText('Beta 历史工作流')).toBeNull();
  await waitFor(() => expect(canvasIds()).toEqual(['ordinary']));
  const positions = structuredClone(getFreeViewLayout().nodes);
  expect(positions).toHaveProperty('workflow-alpha');
  expect(positions).toHaveProperty('workflow-retained');

  await user.click(screen.getByRole('button', { name: '过滤' }));
  const menu = within(await screen.findByRole('dialog', { name: '过滤' }));
  const workflow = menu.getByRole<HTMLInputElement>('checkbox', { name: '工作流会话' });
  expect(workflow.checked).toBe(false);
  workflow.focus();
  await user.keyboard(' ');
  expect(workflow.checked).toBe(true);
  expect(status.getByText('Alpha 工作流')).toBeTruthy();
  expect(status.getByText('已归档工作流会话')).toBeTruthy();
  expect(status.getByText('Beta 历史工作流')).toBeTruthy();
  await waitFor(() => expect(JSON.parse(localStorage.getItem('gboard.freeview.v1') ?? 'null')).toMatchObject({
    includeWorkflowSessions: true
  }));

  await user.click(menu.getByRole('button', { name: '当前工作区' }));
  expect(status.queryByText('Beta 历史工作流')).toBeNull();
  expect(status.getByText('Alpha 工作流')).toBeTruthy();
  await user.click(menu.getByRole('checkbox', { name: '归档' }));
  expect(status.queryByText('已归档工作流会话')).toBeNull();
  await user.click(screen.getByRole('tab', { name: '自由' }));
  expect(canvasIds()).toEqual(['ordinary', 'workflow-alpha']);

  await user.click(screen.getByRole('button', { name: '过滤' }));
  const reopened = within(await screen.findByRole('dialog', { name: '过滤' }));
  await user.click(reopened.getByRole('checkbox', { name: '工作流会话' }));
  expect(canvasIds()).toEqual(['ordinary']);
  expect(getFreeViewLayout().nodes).toEqual(positions);
  await waitFor(() => expect(JSON.parse(localStorage.getItem('gboard.freeview.v1') ?? 'null')).toMatchObject({
    includeWorkflowSessions: false, filterActiveWorkspace: true, filterPanelIds: ['todo', 'working', 'needsYou', 'done']
  }));
});
