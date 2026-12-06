import React from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SetModelConfigurationInput, SetModelConfigurationResult } from '../../src/shared/harnessPicker';
import { ComposerModelCluster } from '../../src/renderer/src/components/agentComposer/ComposerModelCluster';
import { useComposerMenus } from '../../src/renderer/src/components/agentComposer/useComposerMenus';
import { dismissTip, getTipSnapshot } from '../../src/renderer/src/tips';
import { currentApiMock } from './helpers/api-mock';
import { pickerCatalog } from './helpers/picker-catalog';
import { renderTask } from './helpers/task-editor';

const core = { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui' } as const;
const qwen = { harnessId: 'qwen-code', runtimeId: 'acp', acpPresetId: 'qwen', surface: 'gui' } as const;
const cli = { harnessId: 'claude', runtimeId: 'claude-code', surface: 'cli' } as const;
const model = { providerId: 'acp', modelId: 'qwen-next', label: 'Fixture Qwen Next' };
const updateModel = vi.fn<(input: Omit<SetModelConfigurationInput, 'sessionId'>) => Promise<SetModelConfigurationResult>>();

function ChatPicker({ busy = false, dispatch = false, active = true }: { busy?: boolean; dispatch?: boolean; active?: boolean }) {
  const menus = useComposerMenus(undefined);
  return <ComposerModelCluster interactionActive={active} statusModel="Fixture Core" harnessId={core.harnessId}
    chatStatus={{ modelPickerTarget: dispatch ? { dispatch: { workspaceId: 'ws', selectHarness: true } } : { sessionId: 'source', selectHarness: true },
      pickerHarness: dispatch ? core : undefined, onModelConfiguration: updateModel, harnessSwitchBusy: busy }}
    {...menus} />;
}

const getSwitchDialog = () => screen.findByRole('dialog', { name: '切换到 Qwen Code？' });

beforeEach(() => {
  dismissTip();
  updateModel.mockReset().mockResolvedValue({ ok: true, applied: 'immediate' });
  currentApiMock().override('agentSession.listHarnessPickerChoices', async () => ({ checkedAt: 1, choices: [
    { ...core, label: 'Muster Core', available: true, status: 'available' as const },
    { ...qwen, label: 'Qwen Code', available: true, status: 'available' as const },
    { ...cli, label: 'Claude Code', available: true, status: 'available' as const }
  ] }));
  currentApiMock().override('agentSession.readHarnessPickerCatalog', async request => {
    const isQwen = request.harness?.acpPresetId === 'qwen';
    return pickerCatalog(request, {
      harness: core, commitStamp: isQwen ? 'target-model-token' : 'current-model-token', expected: 'stable-source',
      ...(isQwen ? { models: [model], controls: [
        { descriptor: { id: 'reasoning', semantic: 'reasoning', label: '思考强度', apply: 'reconnect', supportsDefault: true,
          options: [{ value: 'high', label: '高' }] }, override: null, effectiveValue: null, source: 'engine' }
      ] } : {})
    });
  });
});

it.each([false, true])('saves a same-Harness model during a turn without an extra confirmation (dispatch=%s)', async dispatch => {
  renderTask(<ChatPicker busy dispatch={dispatch} />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  expect(await picker.findByRole('tab', { name: 'Muster Core', selected: true })).toBeTruthy();
  const confirm = await picker.findByRole<HTMLButtonElement>('button', { name: '确认配置' });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(updateModel).toHaveBeenCalledWith({ expected: 'current-model-token', model: null, parameters: {},
    ...(dispatch ? { harness: core } : {}) }));
  expect(screen.queryByText(/上下文缓存会失效/)).toBeNull();
});

it('submits the target Harness to the current session and returns focus to the same picker button', async () => {
  const view = renderTask(<ChatPicker busy />);
  const trigger = screen.getByRole('button', { name: '模型与参数' });
  fireEvent.click(trigger);
  const picker = within(screen.getByRole('dialog', { name: '模型与参数' }));
  fireEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const confirm = await picker.findByRole<HTMLButtonElement>('button', { name: '切换 Harness' });
  await picker.findByRole('option', { name: model.label });
  expect(confirm.disabled).toBe(true);
  expect(picker.queryByRole('tab', { name: 'Claude Code' })).toBeNull();
  fireEvent.click(confirm);
  expect(updateModel).not.toHaveBeenCalled();

  view.rerender(<ChatPicker />);
  fireEvent.click(picker.getByRole('option', { name: model.label }));
  const reasoning = await picker.findByRole<HTMLButtonElement>('radio', { name: '高' });
  await waitFor(() => expect(reasoning.disabled).toBe(false));
  fireEvent.click(reasoning);
  fireEvent.click(confirm);
  const dialog = await getSwitchDialog();
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('上下文缓存会失效');
  expect(updateModel).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole('button', { name: '继续切换' }));
  await waitFor(() => expect(updateModel).toHaveBeenCalledWith({ expected: 'target-model-token', harness: qwen,
    model: { providerId: model.providerId, modelId: model.modelId }, parameters: { reasoning: 'high' } }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(trigger);
  expect(currentApiMock().mockOf('sessions.canvasHandover')).not.toHaveBeenCalled();
  expect(currentApiMock().mockOf('sessions.delegate')).not.toHaveBeenCalled();
});

it('keeps the selected Harness and reports an unsuccessful switch in the same picker', async () => {
  updateModel.mockResolvedValue({ ok: false, error: 'The previous engine is still closing.' });
  renderTask(<ChatPicker />);
  const trigger = screen.getByRole('button', { name: '模型与参数' });
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: '模型与参数' });
  const picker = within(dialog);
  fireEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const confirm = await picker.findByRole<HTMLButtonElement>('button', { name: '切换 Harness' });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await userEvent.click(within(await getSwitchDialog()).getByRole('button', { name: '继续切换' }));
  await waitFor(() => expect(getTipSnapshot()?.text).toBe('The previous engine is still closing.'));
  expect(picker.getByRole('tab', { name: 'Qwen Code', selected: true })).toBeTruthy();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(trigger);
});

it('lets the scheduler cancel, keeps its draft selection, and only applies a confirmed Harness switch', async () => {
  renderTask(<ChatPicker dispatch />);
  await userEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(await screen.findByRole('dialog', { name: '模型与参数' }));
  await userEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const apply = await picker.findByRole<HTMLButtonElement>('button', { name: '切换 Harness' });
  await waitFor(() => expect(apply.disabled).toBe(false));
  await userEvent.click(apply);
  const dialog = await getSwitchDialog();
  const cancel = within(dialog).getByRole('button', { name: '取消' });
  expect(document.activeElement).toBe(cancel);
  await userEvent.click(cancel);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '切换到 Qwen Code？' })).toBeNull());
  expect(document.activeElement).toBe(apply);
  expect(picker.getByRole('tab', { name: 'Qwen Code', selected: true })).toBeTruthy();
  expect(updateModel).not.toHaveBeenCalled();
  await userEvent.click(apply);
  await userEvent.click(within(await getSwitchDialog()).getByRole('button', { name: '继续切换' }));
  await waitFor(() => expect(updateModel).toHaveBeenCalledExactlyOnceWith({ expected: 'target-model-token', harness: qwen, model: null, parameters: {} }));
});

it('discards an outstanding confirmation when its chat stops being active', async () => {
  const view = renderTask(<ChatPicker />);
  fireEvent.click(screen.getByRole('button', { name: '模型与参数' }));
  const picker = within(await screen.findByRole('dialog', { name: '模型与参数' }));
  fireEvent.click(await picker.findByRole('tab', { name: 'Qwen Code' }));
  const apply = await picker.findByRole<HTMLButtonElement>('button', { name: '切换 Harness' });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  const continueSwitch = within(await getSwitchDialog()).getByRole('button', { name: '继续切换' });
  view.rerender(<ChatPicker active={false} />);
  fireEvent.click(continueSwitch);
  expect(updateModel).not.toHaveBeenCalled();
});
