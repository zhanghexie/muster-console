import React, { useRef, useState } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AgentRuntimeEntry, SessionMeta, WorkspaceInfo } from '../../src/shared/types';
import { useSessionHarnessHandover } from '../../src/renderer/src/chatSurface/sessionHarnessHandover';
import { ComposerModelCluster } from '../../src/renderer/src/components/agentComposer/ComposerModelCluster';
import { usePresence, MOTION } from '../../src/renderer/src/components/motion';
import { currentApiMock } from './helpers/api-mock';
import { pickerCatalog } from './helpers/picker-catalog';
import { renderTask } from './helpers/task-editor';

const session: SessionMeta = { id: 'source', type: 'terminal', runtime: 'pi', workspaceId: 'ws', name: '源会话', createdAt: 1 };
const workspace = { id: 'ws', name: 'Fixture', defaultRootId: 'a', rootsRevision: 1,
  path: 'E:/Fixture', roots: [{ id: 'a', path: 'E:/Fixture' }], openedAt: 1 } as WorkspaceInfo;
const runtimes = [{ id: 'pi', enabled: true, label: 'Muster Core', surface: 'chat' },
  { id: 'acp', enabled: true, label: 'ACP', surface: 'chat' },
  { id: 'claude-code', enabled: true, label: 'Claude Code', surface: 'pty' }] as AgentRuntimeEntry[];
const draft = { id: 'reserved', sourceId: 'source', workspaceId: 'ws', name: '源会话 ·交接',
  sourceRoot: { rootId: 'a', path: 'E:/Fixture' }, lockedTask: 'Host-prepared handover', documentPath: 'E:/handover/history.md' };
const core = { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui' } as const;
const qwen = { harnessId: 'qwen-code', runtimeId: 'acp', acpPresetId: 'qwen', surface: 'gui' } as const;
const cli = { harnessId: 'claude', runtimeId: 'claude-code', surface: 'cli' } as const;
const model = { providerId: 'acp', modelId: 'qwen-next', label: 'Fixture Qwen Next' };
const updateModel = vi.fn(async () => ({ ok: true, applied: 'immediate' } as const));

function Handover({ busy = false, active = true }: { busy?: boolean; active?: boolean }) {
  const flow = useSessionHarnessHandover({ session, workspace, runtimes, busy, active });
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLDivElement | null>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const presence = usePresence(open, MOTION.menuMs);
  return <>
    <ComposerModelCluster interactionActive={active} statusModel="Fixture Core" harnessId={core.harnessId}
      chatStatus={{ modelPickerTarget: { sessionId: session.id }, onModelConfiguration: updateModel, harnessHandover: flow.action }}
      showModelMenu={open} setShowModelMenu={setOpen} toggleModelMenu={() => setOpen(value => !value)}
      modelMenuPresence={presence} modelMenuRef={trigger} modelPopupRef={popup} />
    {flow.node}
  </>;
}

beforeEach(() => {
  updateModel.mockClear();
  currentApiMock().override('runtimes.availability', async () => ({ runtimes, acpAgents: [{ id: 'qwen', name: 'Qwen Code' }], checkedAt: 1 }));
  currentApiMock().override('sessions.precheck', async () => ({ isolate: false, dirty: false }));
  currentApiMock().override('sessions.canvasHandover', async () => draft);
  currentApiMock().override('sessions.canvasHandoverCancel', async () => ({ ok: true as const }));
  currentApiMock().override('agentSession.listHarnessPickerChoices', async () => ({ checkedAt: 1, choices: [
    { ...core, label: 'Muster Core', available: true, status: 'available' as const },
    { ...qwen, label: 'Qwen Code', available: true, status: 'available' as const },
    { ...cli, label: 'Claude Code', available: true, status: 'available' as const }
  ] }));
  currentApiMock().override('agentSession.readHarnessPickerCatalog', async request => pickerCatalog(request, {
    harness: core, source: { workspaceId: workspace.id, rootId: 'a', rootsRevision: 1, cwd: 'E:/Fixture' },
    commitStamp: 'current-model-token', expected: 'stable-source',
    ...(request.harness?.acpPresetId === 'qwen' ? { models: [model], controls: [
      { descriptor: { id: 'reasoning', semantic: 'reasoning', label: '思考强度', apply: 'reconnect', supportsDefault: true,
        options: [{ value: 'high', label: '高' }] }, override: null, effectiveValue: null, source: 'engine' }
    ] } : request.harness?.surface === 'cli'
      ? { models: [{ providerId: 'claude', modelId: 'opaque-model', label: 'Sonnet', nativeLaunchModel: 'sonnet' }] } : {})
  }));
});

it('saves the current model configuration from the shared Harness picker even during a turn', async () => {
  renderTask(<Handover busy />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  expect(await picker.findByRole('tab', { name: 'Muster Core', selected: true })).toBeTruthy();
  const confirm = await picker.findByRole<HTMLButtonElement>('button', { name: '确认配置' });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(updateModel).toHaveBeenCalledWith({ expected: 'current-model-token', model: null, parameters: {} }));
  expect(currentApiMock().mockOf('sessions.canvasHandover')).not.toHaveBeenCalled();
});

it('passes the selected Harness, model and parameters to the handover form without a second picker', async () => {
  const api = currentApiMock();
  api.override('sessions.delegate', async () => ({ notified: false, queued: true }));
  const view = renderTask(<Handover busy />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  fireEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const blocked = await picker.findByRole<HTMLButtonElement>('button', { name: '继续交接' });
  expect(blocked.disabled).toBe(true);
  expect(api.mockOf('sessions.canvasHandover')).not.toHaveBeenCalled();
  view.rerender(<Handover />);
  fireEvent.click(await picker.findByRole('option', { name: model.label }));
  const reasoning = await picker.findByRole<HTMLButtonElement>('radio', { name: '高' });
  await waitFor(() => expect(reasoning.disabled).toBe(false));
  fireEvent.click(reasoning);
  fireEvent.click(picker.getByRole('button', { name: '继续交接' }));
  const dialog = within(await screen.findByRole('dialog', { name: '新建任务' }));
  expect(dialog.getByRole('textbox', { name: '本次任务' })).toBeTruthy();
  expect(dialog.getByText('GUI · Qwen Code · Fixture Qwen Next · 高')).toBeTruthy();
  expect(dialog.queryByRole('button', { name: '选择 Harness 和模型' })).toBeNull();
  expect(updateModel).not.toHaveBeenCalled();
  expect(api.mockOf('sessions.canvasHandover')).toHaveBeenCalledWith('source', 'switch-harness');
  const begin = dialog.getByRole<HTMLButtonElement>('button', { name: '开始任务' });
  await waitFor(() => expect(begin.disabled).toBe(false));
  fireEvent.click(begin);
  await waitFor(() => expect(api.mockOf('sessions.delegate')).toHaveBeenCalledWith(expect.objectContaining({
    handoverDraftId: 'reserved', handoverSupplement: '', workspaceId: 'ws', task: 'Host-prepared handover', runtime: 'acp',
    piModeId: 'qwen', model: { providerId: 'acp', modelId: 'qwen-next' }, modelParameters: { reasoning: 'high' }
  })));
  view.unmount();
  expect(api.mockOf('sessions.canvasHandoverCancel')).not.toHaveBeenCalled();
});

it('keeps the same picker open when selecting a CLI handover and passes the native model id', async () => {
  const api = currentApiMock();
  api.override('sessions.delegate', async () => ({ notified: false, queued: true }));
  renderTask(<Handover />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  fireEvent.click(picker.getByRole('tab', { name: 'CLI' }));
  fireEvent.click(await picker.findByRole('tab', { name: 'Claude Code' }));
  fireEvent.click(await picker.findByRole('option', { name: 'Sonnet' }));
  const confirm = await picker.findByRole<HTMLButtonElement>('button', { name: '继续交接' });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  const form = within(await screen.findByRole('dialog', { name: '新建任务' }));
  expect(form.getByText('CLI · Claude Code · Sonnet')).toBeTruthy();
  const begin = form.getByRole<HTMLButtonElement>('button', { name: '开始任务' });
  await waitFor(() => expect(begin.disabled).toBe(false));
  fireEvent.click(begin);
  await waitFor(() => expect(api.mockOf('sessions.delegate')).toHaveBeenCalledWith(expect.objectContaining({
    handoverDraftId: 'reserved', runtime: 'claude-code', cliLaunchOptions: { model: 'sonnet' }
  })));
});

it.each(['close picker', 'leave session'] as const)('cleans a late snapshot after %s', async dismissal => {
  const api = currentApiMock();
  let returnDraft!: (value: typeof draft) => void;
  api.override('sessions.canvasHandover', () => new Promise(resolve => { returnDraft = resolve; }));
  const view = renderTask(<Handover />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  fireEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const proceed = await picker.findByRole<HTMLButtonElement>('button', { name: '继续交接' });
  await waitFor(() => expect(proceed.disabled).toBe(false));
  fireEvent.click(proceed);
  if (dismissal === 'close picker') fireEvent.click(picker.getByRole('button', { name: '取消' }));
  else view.rerender(<Handover active={false} />);
  returnDraft(draft);
  await waitFor(() => expect(api.mockOf('sessions.canvasHandoverCancel')).toHaveBeenCalledWith('reserved'));
  expect(screen.queryByRole('textbox', { name: '本次任务' })).toBeNull();
});
