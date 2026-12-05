import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { StoreProvider } from '../../src/renderer/src/store';
import { setFilterActiveWorkspace, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { currentApiMock } from './helpers/api-mock';
import type { WorkerRouteState, WorkerTargetConfig } from '../../src/shared/workerRouting';

it('keeps routed Worker cards focused on task status and reply, without model or attempt disclosures', async () => {
  const initial: WorkerTargetConfig = { harnessId: 'codex', runtimeId: 'codex-gui', surface: 'gui',
    model: { providerId: 'codex-gui', modelId: 'first' } };
  const next: WorkerTargetConfig = { harnessId: 'claude', runtimeId: 'claude', surface: 'gui',
    model: { providerId: 'claude', modelId: 'second' } };
  const routing: WorkerRouteState = {
    phase: 'running', plan: {
      requested: { tierId: 'deep' }, requestedTierName: '攻坚',
      scope: { workspaceId: 'workspace', rootId: 'root', rootsRevision: 3 },
      sourceKey: 'source', controlKey: 'control', candidates: [{ config: initial }, { config: next }]
    },
    attempts: [
      { attempt: 1, state: 'failed', reason: 'quota', config: initial, startedAt: 1, tierName: '攻坚' },
      { attempt: 2, state: 'running', config: next, startedAt: 2, tierName: '攻坚', nativeConfirmed: { modelId: 'native-second' } }
    ]
  };
  setFreeViewMode('status'); setFilterActiveWorkspace(false);
  const api = currentApiMock();
  const workspaces = [{ id: 'workspace', name: '工作区', path: '/fixture', openedAt: 1 }];
  api.override('workspaces.list', async () => ({ workspaces, activeWorkspaceId: 'workspace' }));
  api.override('config.get', async () => ({ workspaces, activeWorkspaceId: 'workspace', locale: 'zh-CN' }));
  api.override('sessions.list', async () => ({ sessions: [{
    id: 'worker', name: '派活任务', type: 'terminal', runtime: 'claude', launchKind: 'agent',
    workspaceId: 'workspace', createdAt: 1, status: 'running', lifecycle: 'working',
    workerRouting: routing, boardReplyPreview: '任务的最新回复。'
  }], activeId: null }));
  render(<StoreProvider><BoardPanel active /></StoreProvider>);
  const name = await screen.findByRole('button', { name: '派活任务' });
  const card = name.closest('.board-card')!;
  expect(card.textContent).toContain('任务的最新回复。');
  expect(card.querySelector('.session-state-slot')).toBeTruthy();
  expect(card.querySelector('.board-worker-routing')).toBeNull();
  expect(card.querySelector('details, summary')).toBeNull();
  for (const text of ['second', '指定档位', '第 1 次尝试', '额度耗尽', 'native-second']) {
    expect(card.textContent).not.toContain(text);
  }
});

it('shows saved handoff mail beside a final turn timeout and opens the exact report', async () => {
  setFreeViewMode('status');
  setFilterActiveWorkspace(false);
  const api = currentApiMock();
  const workspaces = [{ id: 'workspace', name: '工作区', path: '/fixture', openedAt: 1 }];
  api.override('workspaces.list', async () => ({ workspaces, activeWorkspaceId: 'workspace' }));
  api.override('config.get', async () => ({ workspaces, activeWorkspaceId: 'workspace', locale: 'zh-CN' }));
  api.override('sessions.list', async () => ({ sessions: [{
    id: 'report', name: '汇总任务', type: 'terminal', runtime: 'pi', launchKind: 'agent', workspaceId: 'workspace',
    createdAt: 1, lifecycle: 'blocked', meta: { workerCompletionNotice: 'enabled' },
    workerDelivery: { assignmentId: 'worker:report', mail: { messageId: 'mail-report', mailboxWorkspaceId: 'workspace', storedAt: 2 },
      turn: { status: 'timed-out', finishedAt: 3 } }
  }], activeId: null }));
  api.override('sessions.readWorkerDeliveryReport', async (id: string, messageId: string) => {
    expect([id, messageId]).toEqual(['report', 'mail-report']);
    return { subject: '交付报告', text: '完整报告正文' };
  });
  render(<StoreProvider><BoardPanel active /></StoreProvider>);
  const open = await screen.findByRole('button', { name: '交付邮件已保存' });
  expect(within(open.closest('.board-card') as HTMLElement).getByText('回合收尾超时')).toBeTruthy();
  open.focus();
  fireEvent.click(open);
  const report = await screen.findByRole('dialog', { name: '交付报告' });
  expect(within(report).getByText('完整报告正文')).toBeTruthy();
  const close = within(report).getAllByRole('button', { name: '关闭' });
  expect(close[0]).toBe(document.activeElement);
  fireEvent.click(close[0]);
  await waitFor(() => expect(document.activeElement).toBe(open));
});
