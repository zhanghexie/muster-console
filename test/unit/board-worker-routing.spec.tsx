import React from 'react';
import { render, screen } from '@testing-library/react';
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
