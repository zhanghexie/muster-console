import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { WorkflowOutput } from '../../src/renderer/src/agentChat/WorkflowOutput';
import { WorkflowSidebar } from '../../src/renderer/src/components/WorkflowSidebar';
import type { WorkflowNavigationDefinition, WorkflowNavigationRun } from '../../src/shared/workflow';
import { currentApiMock } from './helpers/api-mock';

const definition: WorkflowNavigationDefinition = { workflowId: 'review-flow', name: '发布检查', available: true, activeCount: 0, needsInput: false };
const other: WorkflowNavigationDefinition = { ...definition, workflowId: 'other', name: '其他工作流', available: false };
const runs: WorkflowNavigationRun[] = [
  { runId: 'active', workflowId: definition.workflowId, name: definition.name, status: 'waiting', startedAt: 4000, needsInput: true },
  { runId: 'done', workflowId: definition.workflowId, name: definition.name, status: 'completed', startedAt: 3000, needsInput: false },
  { runId: 'other-run', workflowId: other.workflowId, name: other.name, status: 'completed', startedAt: 2000, needsInput: false }
];
const noop = () => {};

it('hides an empty category and shows each definition even before its first run', () => {
  const select = vi.fn();
  const props = { workspaceId: 'sidebar-fixture', runs: [], onSelect: select, onSelectRun: noop };
  const view = render(<WorkflowSidebar {...props} definitions={[]} />);
  expect(screen.queryByRole('region')).toBeNull();
  view.rerender(<WorkflowSidebar {...props} definitions={[definition]} activeWorkflowId={definition.workflowId} />);
  const row = screen.getByRole('button', { name: /发布检查/ });
  expect(row.getAttribute('aria-current')).toBe('page');
  fireEvent.click(row);
  expect(select).toHaveBeenCalledWith('review-flow');
  view.rerender(<WorkflowSidebar {...props} definitions={[{ ...definition, activeCount: 2, needsInput: true }]} activeWorkflowId={definition.workflowId} />);
  expect(screen.getAllByRole('button', { name: /发布检查/ })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: '展开 发布检查 的运行记录' })).toBeNull();
  expect(screen.getByText('待你答复')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '折叠工作流' }));
  expect(screen.queryByRole('button', { name: /发布检查/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '展开工作流' }));
  expect(screen.getByRole('button', { name: /发布检查/ }).getAttribute('aria-current')).toBe('page');
});

it('represents blocked and paused runs by their real status', () => {
  const props = { workspaceId: 'sidebar-status-fixture', runs: [], onSelect: noop, onSelectRun: noop };
  const view = render(<WorkflowSidebar {...props} definitions={[{ ...definition, activeCount: 1, blockedCount: 1 }]} />);
  expect(screen.getByText('已阻塞')).toBeTruthy();
  expect(screen.queryByText('运行中')).toBeNull();
  view.rerender(<WorkflowSidebar {...props} definitions={[{ ...definition, activeCount: 1, pausedCount: 1 }]} />);
  expect(screen.getByText('已暂停')).toBeTruthy();
});

it('expands a workflow branch independently and selects the exact run, including runs of a removed definition', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn(), onSelectRun = vi.fn();
  const props = { workspaceId: 'sidebar-tree', definitions: [definition, other], runs, onSelect, onSelectRun };
  const view = render(<WorkflowSidebar {...props} />);
  const expand = screen.getByRole('button', { name: '展开 发布检查 的运行记录' });
  expect(screen.queryByRole('button', { name: /^查看运行/ })).toBeNull();
  expand.focus();
  await user.keyboard('{Enter}');
  expect(expand.getAttribute('aria-expanded')).toBe('true');
  expect(onSelect).not.toHaveBeenCalled();
  const branch = within(screen.getByRole('list', { name: '发布检查 的运行记录' }));
  await user.click(branch.getByRole('button', { name: /查看运行 .*待你答复/ }));
  expect(onSelectRun).toHaveBeenCalledExactlyOnceWith('active');
  view.rerender(<WorkflowSidebar {...props} activeWorkflowId={definition.workflowId} activeRunId="active" />);
  expect(branch.getByRole('button', { name: /查看运行 .*待你答复/ }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('button', { name: '发布检查' }).getAttribute('aria-current')).toBeNull();
  await user.click(screen.getByRole('button', { name: '收起 发布检查 的运行记录' }));
  expect(screen.queryByRole('list', { name: '发布检查 的运行记录' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '展开 其他工作流 的运行记录' }));
  await user.click(within(screen.getByRole('list', { name: '其他工作流 的运行记录' })).getByRole('button', { name: /查看运行/ }));
  expect(onSelectRun).toHaveBeenLastCalledWith('other-run');
});

it('exposes cleanup from the sidebar and filters finished runs to one workflow', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.clearRuns', () => Promise.resolve(1));
  const onSelect = vi.fn();
  render(<WorkflowSidebar workspaceId="sidebar-cleanup" definitions={[definition, other]} runs={runs}
    activeWorkflowId={definition.workflowId} activeRunId="done" onSelect={onSelect} onSelectRun={noop} />);
  const waiting = screen.getByRole('button', { name: /查看运行 .*待你答复/ });
  fireEvent.contextMenu(waiting);
  expect(screen.queryByRole('menu')).toBeNull();
  const finished = screen.getByRole('button', { name: /查看运行 .*已完成/ });
  fireEvent.contextMenu(finished);
  await user.click(screen.getByRole('menuitemcheckbox', { name: '删除记录' }));
  await user.click(within(screen.getByRole('dialog', { name: '删除记录' })).getByRole('button', { name: '取消' }));
  expect(currentApiMock().mockOf('workflow.clearRuns')).not.toHaveBeenCalled();
  const parent = screen.getByRole('button', { name: '发布检查' });
  parent.focus();
  await user.keyboard('{Shift>}{F10}{/Shift}');
  await user.click(screen.getByRole('menuitemcheckbox', { name: '清空历史' }));
  await user.click(within(screen.getByRole('dialog', { name: '清空历史' })).getByRole('button', { name: '确认' }));
  expect(currentApiMock().mockOf('workflow.clearRuns')).toHaveBeenCalledExactlyOnceWith('sidebar-cleanup', ['done']);
  expect(onSelect).toHaveBeenCalledWith(definition.workflowId);
});

it('translates result fields and run state at display time without changing the evidence', () => {
  const value = { evidence: '会话产物', check: 'verify' };
  const view = () => <>
    <WorkflowSidebar workspaceId="localized-run" definitions={[definition]} runs={[runs[1]]}
      activeWorkflowId={definition.workflowId} onSelect={noop} onSelectRun={noop} />
    <WorkflowOutput type="condition" value={value} showRaw={false} />
  </>;
  const rendered = render(view());
  try {
    expect(screen.getByText('证据')).toBeTruthy();
    expect(screen.getByText('已完成')).toBeTruthy();
    act(() => { applyLocaleSetting('en'); });
    rendered.rerender(view());
    expect(screen.getByText('Evidence')).toBeTruthy();
    expect(screen.getByText('Check')).toBeTruthy();
    expect(screen.getByText('Completed')).toBeTruthy();
    expect(screen.getByText('会话产物')).toBeTruthy();
  } finally { act(() => { applyLocaleSetting('zh-CN'); }); }
});
