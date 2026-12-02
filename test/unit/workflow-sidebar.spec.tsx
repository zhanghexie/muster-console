import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkflowSidebar } from '../../src/renderer/src/components/WorkflowSidebar';
import type { WorkflowNavigationDefinition } from '../../src/shared/workflow';

const definition: WorkflowNavigationDefinition = { workflowId: 'review-flow', name: '发布检查', available: true, activeCount: 0, needsInput: false };
it('hides an empty category and shows each definition even before its first run', () => {
  const select = vi.fn();
  const view = render(<WorkflowSidebar workspaceId="sidebar-fixture" definitions={[]} onSelect={select} />);
  expect(screen.queryByRole('region')).toBeNull();
  view.rerender(<WorkflowSidebar workspaceId="sidebar-fixture" definitions={[definition]} activeWorkflowId={definition.workflowId} onSelect={select} />);
  const row = screen.getByRole('button', { name: /发布检查/ });
  expect(row.getAttribute('aria-current')).toBe('page');
  fireEvent.click(row);
  expect(select).toHaveBeenCalledWith('review-flow');
  view.rerender(<WorkflowSidebar workspaceId="sidebar-fixture" definitions={[{ ...definition, activeCount: 2, needsInput: true }]} activeWorkflowId={definition.workflowId} onSelect={select} />);
  expect(screen.getAllByRole('button', { name: /发布检查/ })).toHaveLength(1);
  expect(screen.getByText('待你答复')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '折叠工作流' }));
  expect(screen.queryByRole('button', { name: /发布检查/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '展开工作流' }));
  expect(screen.getByRole('button', { name: /发布检查/ }).getAttribute('aria-current')).toBe('page');
});

it('represents blocked and paused runs by their real status', () => {
  const props = { workspaceId: 'sidebar-status-fixture', onSelect: vi.fn() };
  const view = render(<WorkflowSidebar {...props} definitions={[{ ...definition, activeCount: 1, blockedCount: 1 }]} />);
  expect(screen.getByText('已阻塞')).toBeTruthy();
  expect(screen.queryByText('运行中')).toBeNull();
  view.rerender(<WorkflowSidebar {...props} definitions={[{ ...definition, activeCount: 1, pausedCount: 1 }]} />);
  expect(screen.getByText('已暂停')).toBeTruthy();
});
