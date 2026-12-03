import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowWorkerRoutingField } from '../../src/renderer/src/agentChat/WorkflowWorkerRoutingField';
import type { WorkerTargetConfig } from '../../src/shared/workerRouting';
import { currentApiMock } from './helpers/api-mock';

const fixture = vi.hoisted(() => ({
  target: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui', model: { providerId: 'fixture', modelId: 'review' },
    modelParameters: { reasoning: 'focused' } } as WorkerTargetConfig
}));

vi.mock('../../src/renderer/src/components/workerRouting/WorkerTargetDialog', () => ({
  WorkerTargetDialog: ({ request, title, onClose, onSelect }: {
    request: unknown; title: string; onClose: () => void;
    onSelect: (reference: { targetRef: string; config: WorkerTargetConfig }, label: string, config: WorkerTargetConfig) => void;
  }) => request && <div role="dialog" aria-label={title}>
    <button onClick={onClose}>取消</button>
    <button onClick={() => onSelect({ targetRef: 'transient-ref', config: { ...fixture.target, modelParameters: { reasoning: 'high' } } },
      'Muster Core', fixture.target)}>确认配置</button>
  </div>
}));

const tier = { tierId: 'analysis', name: '分析', kind: 'high', description: '', enabledCandidates: 0 };

beforeEach(() => {
  currentApiMock().override('workspaces.list', async () => ({ workspaces: [{ id: 'ws-a', name: 'A', path: '/repo' }] }));
  currentApiMock().override('workerRouting.tiers', async () => [tier]);
});

it('only applies an exact configuration after confirmation and retains the concrete selection without a transient reference', async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<WorkflowWorkerRoutingField workspaceId="ws-a" value={{ tier: 'analysis' }} inheritLabel="继承角色" onChange={change} />);
  await screen.findByText('档位 分析', { exact: true });
  await user.click(screen.getByRole('button', { name: 'Worker 路由' }));
  await user.click(await screen.findByRole('option', { name: '指定 Harness 和模型' }));
  expect(await screen.findByRole('dialog', { name: '选择 Harness 和模型' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(change).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Worker 路由' }));
  await user.click(await screen.findByRole('option', { name: '指定 Harness 和模型' }));
  await user.click(screen.getByRole('button', { name: '确认配置' }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ target: fixture.target });
});

it('refreshes workspace tiers and displays an inherited exact route without saving any change', async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<WorkflowWorkerRoutingField workspaceId="ws-a" inherited={{ target: fixture.target }}
    inheritLabel="继承角色" onChange={change} />);
  expect(await screen.findByText('Muster Core · GUI · review')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Worker 路由' }));
  expect(await screen.findByRole('option', { name: '档位 分析' })).toBeTruthy();
  currentApiMock().override('workerRouting.tiers', async () => [{ ...tier, tierId: 'economy', name: '经济' }]);
  act(() => currentApiMock().emit('workerRouting:changed', { kind: 'workspace', workspaceId: 'ws-a' }));
  await user.click(await screen.findByRole('option', { name: '档位 经济' }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ tier: 'economy' });
});
