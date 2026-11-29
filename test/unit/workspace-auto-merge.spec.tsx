import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { WorkspaceAutoMergeSettings } from '../../src/renderer/src/components/WorkspaceAutoMergeSettings';
import { installApiMock } from './helpers/api-mock';

it('saves workspace consent immediately and shows earlier merge outcomes after turning it off', async () => {
  const api = installApiMock();
  let revision = 0;
  const snapshot = (enabled = false) => ({ workspaceId: 'ws-a', policy: { enabled, revision }, recent: [] });
  api.override('workspaces.getAutoMerge', async () => snapshot());
  api.override('workspaces.setAutoMerge', (_workspaceId, enabled, expectedRevision) => {
    expect(expectedRevision).toBe(revision++);
    return snapshot(enabled);
  });
  render(<WorkspaceAutoMergeSettings workspaceId="ws-a" />);
  const toggle = await screen.findByRole<HTMLInputElement>('checkbox', { name: '自动合入' });
  expect(toggle.checked).toBe(false);
  await userEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  expect(api.mockOf('workspaces.setAutoMerge')).toHaveBeenCalledWith('ws-a', true, 0);
  await userEvent.click(toggle);
  expect(toggle.checked).toBe(false);
  const prior = { sessionName: '多仓修复', sessionId: 'session-a', startedAt: Date.now(), policyVersion: 1, policyRevision: 1, repositories: [] };
  await act(async () => api.emit('workspace:autoMergeChanged', { ...snapshot(), recent: [
    { ...prior, id: 'drift', status: 'failed', reason: '目标分支已变化' },
    { ...prior, id: 'partial', status: 'partial', reason: '第二个仓库合入失败' },
    { ...prior, id: 'concern', status: 'manual', review: { verdict: 'concern', reason: '构建失败', requestId: 'review-a' } }
  ] }));
  expect(screen.getByText('第二个仓库合入失败')).toBeTruthy();
  expect(screen.getByText('部分仓库已合入')).toBeTruthy();
  expect(screen.getByText('目标分支已变化')).toBeTruthy();
  expect(screen.getByText('等待人工确认')).toBeTruthy();
  expect(screen.getByText('构建失败')).toBeTruthy();
});
