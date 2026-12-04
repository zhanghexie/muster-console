import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { WorkspaceAutoMergeSettings } from '../../src/renderer/src/components/WorkspaceAutoMergeSettings';
import type { AutoMergeAttempt } from '../../src/shared/workspaceAutoMerge';
import { installApiMock } from './helpers/api-mock';

it('saves consent immediately and shows only the status and task name of recent integrations', async () => {
  const api = installApiMock();
  let revision = 0;
  const snapshot = (enabled: boolean) => ({ workspaceId: 'ws-a', policy: { enabled, revision }, recent: [] });
  api.override('workspaces.getAutoMerge', async () => snapshot(true));
  api.override('workspaces.setAutoMerge', (_workspaceId, enabled, expectedRevision) => {
    expect(expectedRevision).toBe(revision++);
    return snapshot(enabled);
  });
  render(<WorkspaceAutoMergeSettings workspaceId="ws-a" />);
  expect(screen.getByText('允许调度自动合入已交付的隔离任务。设置即时生效，关闭后每次合入都需确认。')).toBeTruthy();
  const toggle = await screen.findByRole<HTMLInputElement>('checkbox', { name: '自动合入' });
  await waitFor(() => expect(toggle.checked).toBe(true));
  await userEvent.click(toggle);
  expect(toggle.checked).toBe(false);
  expect(api.mockOf('workspaces.setAutoMerge')).toHaveBeenCalledWith('ws-a', false, 0);
  await userEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  expect(api.mockOf('workspaces.setAutoMerge')).toHaveBeenLastCalledWith('ws-a', true, 1);
  const prior = { sessionName: '多仓修复', sessionId: 'session-a', startedAt: Date.now(), policyVersion: 1, policyRevision: 1, repositories: [] };
  const failureReason = '目标分支已变化';
  await act(async () => api.emit('workspace:autoMergeChanged', { ...snapshot(true), recent: [
    { ...prior, id: 'drift', status: 'failed', reason: failureReason },
    { ...prior, id: 'partial', status: 'partial', reason: '第二个仓库合入失败' },
    { ...prior, id: 'manual', status: 'manual-merged' }
  ] }));
  expect(screen.queryByText(failureReason)).toBeNull();
  const recent = screen.getByRole('list', { name: '最近合入记录' });
  expect(within(recent).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    '合入失败 · 多仓修复',
    '部分仓库已合入 · 多仓修复',
    '人工确认后合入 · 多仓修复'
  ]);
});

it.each([
  ['pending', '准备合入'],
  ['manual', '等待人工确认'],
  ['merged', '已自动合入'],
  ['manual-merged', '人工确认后合入'],
  ['failed', '合入失败'],
  ['partial', '部分仓库已合入']
] satisfies Array<[AutoMergeAttempt['status'], string]>)('renders integration status %s without independent review', async (status, label) => {
  const api = installApiMock();
  api.override('workspaces.getAutoMerge', async () => ({ workspaceId: 'ws-a', policy: { enabled: true, revision: 1 }, recent: [{
    id: status, sessionId: 'session-a', sessionName: '已交付任务', startedAt: 1, policyVersion: 1, policyRevision: 1,
    status, repositories: []
  }] }));
  render(<WorkspaceAutoMergeSettings workspaceId="ws-a" />);
  const recent = await screen.findByRole('list', { name: '最近合入记录' });
  expect(within(recent).getByRole('listitem').textContent).toBe(`${label} · 已交付任务`);
  expect(screen.queryByText('审核中')).toBeNull();
});
