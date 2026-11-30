import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { WorkspaceAutoMergeSettings } from '../../src/renderer/src/components/WorkspaceAutoMergeSettings';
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
  const reviewReason = `内部审核详情：${'核对提交差异、测试结果和目标仓库路径。'.repeat(120)}`;
  await act(async () => api.emit('workspace:autoMergeChanged', { ...snapshot(true), recent: [
    { ...prior, id: 'drift', status: 'failed', reason: failureReason },
    { ...prior, id: 'partial', status: 'partial', reason: '第二个仓库合入失败' },
    { ...prior, id: 'reviewed', status: 'manual-merged', review: { verdict: 'concern', reason: reviewReason, requestId: 'review-a' } }
  ] }));
  expect(screen.queryByText(/^内部审核详情：/)).toBeNull();
  expect(screen.queryByText(failureReason)).toBeNull();
  const recent = screen.getByRole('list', { name: '最近合入记录' });
  expect(within(recent).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    '合入失败 · 多仓修复',
    '部分仓库已合入 · 多仓修复',
    '人工确认后合入 · 多仓修复'
  ]);
});
