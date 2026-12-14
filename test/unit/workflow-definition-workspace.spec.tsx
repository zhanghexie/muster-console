import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowDrafts } from '../../src/renderer/src/agentChat/workflowDefinitionDraft';
import { WorkflowDefinitionWorkspace } from '../../src/renderer/src/agentChat/WorkflowDefinitionWorkspace';
import { workflowDefinitionTrustOperations, type WorkflowDefinitionDetails } from '../../src/shared/workflow';
import type { WorkflowGraphWorkerRouting } from '../../src/shared/workflowGraph';
import { currentApiMock } from './helpers/api-mock';

vi.mock('../../src/renderer/src/agentChat/WorkflowWorkerRoutingField', () => ({
  WorkflowWorkerRoutingField: ({ value, inherited, inheritLabel, onChange }: {
    value?: WorkflowGraphWorkerRouting;
    inherited?: WorkflowGraphWorkerRouting;
    inheritLabel: string;
    onChange: (value: WorkflowGraphWorkerRouting | null) => void;
  }) => <>
    {value ? <p>{JSON.stringify(value)}</p> : <p>{inheritLabel}{inherited ? ` · ${JSON.stringify(inherited)}` : ''}</p>}
    <button type="button" onClick={() => onChange({ tier: 'review' })}>设为审查档位</button>
    <button type="button" onClick={() => onChange(null)}>清除显式路由</button>
  </>
}));

const workspaceId = 'ws-a', workflowId = 'release';
const base: WorkflowDefinitionDetails = {
  definition: { name: workflowId, description: '发布检查', fingerprint: 'revision-a', trust: 'trusted', schedule: 'every 10m' },
  schedule: 'every 10m', runs: [],
  inputs: [{ name: 'target', type: 'string', default: 'current' }, { name: 'options', type: 'json', default: { retries: 1 } },
    { name: 'amount', type: 'number', default: 3 }, { name: 'confirm', type: 'boolean', default: true }]
};

const withExecution: WorkflowDefinitionDetails = {
  ...base,
  nodes: [
    { id: 'review', name: '复查候选产物', type: 'agent', task: 'Read the existing evidence.', isolate: false, roleId: 'lead', routing: { tier: 'default' } },
    { id: 'approval', name: '上线确认', type: 'approval', question: '允许上线吗？' }
  ],
  roles: [{ id: 'lead', name: '负责人', responsibility: '负责发布复查。', routing: { tier: 'strict' } }]
};

function mount(details: WorkflowDefinitionDetails = base, onOpenRun = vi.fn()) {
  currentApiMock().override('workflow.definitionDetails', () => Promise.resolve(details));
  return { ...render(<WorkflowDefinitionWorkspace workspaceId={workspaceId} workflowId={workflowId} onOpenRun={onOpenRun} />), onOpenRun };
}

async function workflowSettings() {
  if (!screen.queryByRole('dialog', { name: '工作流设置' })) {
    const general = screen.queryByRole('button', { name: '工作流' });
    await userEvent.click(general ?? await screen.findByRole('button', { name: '配置' }));
  }
  await screen.findByRole('region', { name: '工作流设置' });
  return within(screen.getByRole('form', { name: '配置' }));
}

async function openNodeConfiguration(user = userEvent.setup()) {
  await workflowSettings();
  await user.click(await screen.findByRole('button', { name: '节点与角色' }));
  return within(await screen.findByRole('dialog', { name: '节点与角色' }));
}

async function choose(user: ReturnType<typeof userEvent.setup>, control: HTMLElement, option: string) {
  if (control.getAttribute('role') === 'group') return user.click(within(control).getByRole('button', { name: option }));
  await user.click(control);
  await user.click(await screen.findByRole('option', { name: option }));
}

it('lets a runless definition save typed defaults, schedule and display name with its original fingerprint', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  mount();
  expect(await screen.findByRole('heading', { name: '发布检查' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  const form = await workflowSettings();
  await user.clear(form.getByLabelText('显示名称'));
  await user.type(form.getByLabelText('显示名称'), '改名后的检查');
  await choose(user, form.getByLabelText('定时频率'), '每天');
  await choose(user, form.getByLabelText('执行小时'), '02');
  await user.click(form.getByRole('button', { name: '清除 target' }));
  await user.clear(form.getByLabelText('options'));
  await user.type(form.getByLabelText('options'), '{{"retries":2}');
  await user.click(form.getByLabelText('confirm'));
  await user.click(await screen.findByRole('option', { name: '否' }));
  await user.click(form.getByRole('button', { name: '保存全部' }));
  expect(currentApiMock().mockOf('workflow.updateDefinition')).toHaveBeenCalledWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '改名后的检查', schedule: 'daily 02:00',
    inputDefaults: { target: { remove: true }, options: { value: { retries: 2 } }, confirm: { value: false } }
  });
});

it('requires a weekday, accepts keyboard selection and saves per-node session continuation with the schedule', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  mount();
  const form = await workflowSettings();
  const update = currentApiMock().mockOf('workflow.updateDefinition');
  const frequency = form.getByLabelText('定时频率');
  expect(form.getByLabelText('定时会话').textContent).toContain('每次新建会话');
  await choose(user, frequency, '每周');
  await choose(user, form.getByLabelText('执行小时'), '06');
  await choose(user, form.getByLabelText('执行分钟'), '17');
  const save = form.getByRole('button', { name: '保存全部' });
  await user.click(save);
  const monday = form.getByRole<HTMLInputElement>('checkbox', { name: '周一' });
  expect(document.activeElement).toBe(monday);
  expect(form.getByRole('alert').textContent).toBe('请至少选择一个星期几。');
  expect(update).not.toHaveBeenCalled();
  await user.keyboard('[Space]');
  expect(monday.checked).toBe(true);
  expect(form.queryByRole('alert')).toBeNull();
  await user.click(form.getByRole('checkbox', { name: '周五' }));
  await choose(user, form.getByLabelText('定时会话'), '继续上次会话');
  expect(form.getByText('每个智能体节点接续自己的上次定时会话，首次运行时新建。需要能恢复会话的 GUI Harness。')).toBeTruthy();
  await user.click(save);
  expect(update).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '发布检查', schedule: 'weekly 1,5 06:17', scheduleSessionMode: 'reuse', inputDefaults: {}
  });
});

it('shows the saved continuation and validates interval edits before saving their selected unit', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  mount({ ...base, schedule: 'every 2h', scheduleSessionMode: 'reuse' });
  const form = await workflowSettings();
  const interval = form.getByLabelText<HTMLInputElement>('间隔时长');
  const update = currentApiMock().mockOf('workflow.updateDefinition');
  expect(interval.value).toBe('2');
  expect(form.getByLabelText('时间单位').textContent).toContain('小时');
  expect(form.getByLabelText('定时会话').textContent).toContain('继续上次会话');
  await choose(user, form.getByLabelText('时间单位'), '分钟');
  const save = form.getByRole('button', { name: '保存全部' });
  await user.click(save);
  expect(update).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(interval);
  expect(form.getByRole('alert').textContent).toBe('请输入不小于 5 的整数。');
  await user.clear(interval);
  await user.type(interval, '25');
  await choose(user, form.getByLabelText('定时会话'), '每次新建会话');
  await user.click(save);
  expect(update).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '发布检查', schedule: 'every 25m', scheduleSessionMode: 'new', inputDefaults: {}
  });
});

it('removes only the time schedule when the frequency switches off', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  mount({ ...base, scheduleSessionMode: 'reuse' });
  const form = await workflowSettings();
  await choose(user, form.getByLabelText('定时频率'), '不定时');
  expect(form.queryByLabelText('定时会话')).toBeNull();
  expect(form.queryByLabelText('间隔时长')).toBeNull();
  await user.click(form.getByRole('button', { name: '保存全部' }));
  expect(currentApiMock().mockOf('workflow.updateDefinition')).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '发布检查', schedule: '', inputDefaults: {}
  });
});

it('keeps an unrecognized stored rule during unrelated edits', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  mount({ ...base, schedule: 'unrecognized rule' });
  const form = await workflowSettings();
  expect(form.getByText('现有规则无法识别，请重新选择定时频率。')).toBeTruthy();
  await user.type(form.getByLabelText('显示名称'), ' v2');
  await user.click(form.getByRole('button', { name: '保存全部' }));
  expect(currentApiMock().mockOf('workflow.updateDefinition')).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '发布检查 v2', schedule: 'unrecognized rule', inputDefaults: {}
  });
});

it('keeps the draft and exposes a rejected save alongside the fixed submit action', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.reject(new Error('验证未通过')));
  mount();
  const form = await workflowSettings();
  const name = form.getByLabelText<HTMLInputElement>('显示名称');
  await user.type(name, ' 新草稿');
  const save = form.getByRole<HTMLButtonElement>('button', { name: '保存全部' });
  await user.click(save);
  const error = await form.findByRole('alert');
  expect(error.textContent).toBe('验证未通过');
  expect(error.closest('section')).toBe(save.closest('section'));
  expect(name.value).toBe('发布检查 新草稿');
  expect(save.disabled).toBe(false);
});

it('groups workflow settings and node settings while saving both groups in one revision', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  const update = currentApiMock().mockOf('workflow.updateDefinition');
  mount(withExecution);
  const dock = await workflowSettings();
  expect(dock.getByLabelText('定时频率').textContent).toContain('固定间隔');
  expect(dock.getByLabelText<HTMLInputElement>('间隔时长').value).toBe('10');
  expect(dock.getByRole('button', { name: '停用触发' })).toBeTruthy();
  expect(dock.queryByLabelText('任务提示词')).toBeNull();
  await user.type(dock.getByLabelText('显示名称'), ' v2');
  const defaults = within(dock.getByRole('group', { name: '默认参数' }));
  await user.click(defaults.getByRole('button', { name: '清除 target' }));
  const executionSettings = await openNodeConfiguration(user);
  expect(executionSettings.queryByLabelText('显示名称')).toBeNull();
  expect(executionSettings.queryByLabelText('定时频率')).toBeNull();
  expect(executionSettings.queryByRole('group', { name: '默认参数' })).toBeNull();
  const select = async (name: string) => {
    await user.click(executionSettings.getByLabelText('编辑对象'));
    await user.click(await screen.findByRole('option', { name }));
  };
  const task = executionSettings.getByLabelText<HTMLTextAreaElement>('任务提示词');
  expect(task.value).toBe('Read the existing evidence.');
  await user.clear(task);
  await user.type(task, 'Inspect logs.{enter}Report a decision.');
  await user.click(executionSettings.getByRole('checkbox', { name: '使用隔离工作树' }));
  await user.click(executionSettings.getByRole('button', { name: '清除显式路由' }));
  expect(executionSettings.getByText('继承角色 负责人 · {"tier":"strict"}')).toBeTruthy();

  await select('负责人');
  const responsibility = executionSettings.getByLabelText<HTMLTextAreaElement>('角色职责');
  expect(responsibility.value).toBe('负责发布复查。');
  await user.clear(responsibility);
  await user.type(responsibility, '检查证据质量。');
  await user.click(executionSettings.getByRole('button', { name: '设为审查档位' }));
  await select('上线确认');
  const question = executionSettings.getByLabelText<HTMLTextAreaElement>('审批问题');
  expect(question.value).toBe('允许上线吗？');
  expect(executionSettings.queryByRole('checkbox', { name: '使用隔离工作树' })).toBeNull();
  await user.clear(question);
  await user.type(question, '验收通过后是否上线？');
  await select('复查候选产物');
  expect(executionSettings.getByLabelText<HTMLTextAreaElement>('任务提示词').value).toBe('Inspect logs.\nReport a decision.');
  expect(executionSettings.getByText('继承角色 负责人 · {"tier":"review"}')).toBeTruthy();
  await user.click(dock.getByRole('button', { name: '保存全部' }));
  expect(update).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, {
    fingerprint: 'revision-a', displayName: '发布检查 v2', schedule: 'every 10m', inputDefaults: { target: { remove: true } },
    nodeEdits: { review: { task: 'Inspect logs.\nReport a decision.', isolate: true, routing: null }, approval: { question: '验收通过后是否上线？' } },
    roleEdits: { lead: { responsibility: '检查证据质量。', routing: { tier: 'review' } } }
  });
});

it('uses the authored topology to select a node configuration without adding run statuses', async () => {
  const user = userEvent.setup();
  mount({ ...withExecution, topology: {
    nodes: [
      { id: 'review', name: '复查候选产物', type: 'agent', roleId: 'lead' },
      { id: 'approval', name: '上线确认', type: 'approval' },
      { id: 'publish', name: '执行发布', type: 'condition' }
    ],
    edges: [{ from: 'review', to: 'approval' }, { from: 'approval', to: 'publish' }],
    roles: [{ id: 'lead', name: '负责人' }]
  } });
  const topology = await screen.findByRole('region', { name: '工作流结构' });
  const graph = within(topology);
  const review = graph.getByRole('tab', { name: /负责人.*复查候选产物/, selected: true });
  const approval = graph.getByRole('tab', { name: /上线确认/ });
  const publish = graph.getByRole('tab', { name: /执行发布/ });
  expect(topology.querySelectorAll('.workflow-graph-edges g > path')).toHaveLength(2);
  expect(graph.queryByText('待执行')).toBeNull();
  expect(screen.queryByRole('dialog', { name: '节点与角色' })).toBeNull();
  await user.click(review);
  expect(review.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: '复查候选产物' }).id);

  await user.type(screen.getByLabelText('任务提示词'), ' Keep this draft.');
  await user.click(approval);
  expect(approval.getAttribute('aria-selected')).toBe('true');
  expect(within(screen.getByRole('tabpanel', { name: '上线确认' })).getByLabelText<HTMLTextAreaElement>('审批问题').value).toBe('允许上线吗？');

  await user.click(publish);
  expect(within(screen.getByRole('tabpanel', { name: '执行发布' })).getByRole('status').textContent).toBe('此节点没有可编辑的设置');
  expect(screen.queryByLabelText('任务提示词')).toBeNull();

  await user.click(screen.getByRole('button', { name: '关闭配置' }));
  expect(screen.queryByRole('dialog', { name: '节点与角色' })).toBeNull();
  review.focus();
  await user.keyboard('{Enter}');
  expect(review.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByLabelText<HTMLTextAreaElement>('任务提示词').value).toBe('Read the existing evidence. Keep this draft.');

  await user.click(screen.getByRole('button', { name: '配置角色 负责人' }));
  const responsibility = screen.getByLabelText<HTMLTextAreaElement>('角色职责');
  expect(responsibility.value).toBe('负责发布复查。');
  expect(document.activeElement).toBe(responsibility);
  await user.click(screen.getByRole('button', { name: '返回节点 复查候选产物' }));
  const prompt = screen.getByLabelText<HTMLTextAreaElement>('任务提示词');
  expect(review.getAttribute('aria-selected')).toBe('true');
  expect(prompt.value).toBe('Read the existing evidence. Keep this draft.');
  expect(document.activeElement).toBe(prompt);
});

it('leaves the full canvas available and uses one inspector for the two scopes', async () => {
  mount({ ...withExecution, topology: { nodes: [{ id: 'review', name: '复查候选产物', type: 'agent' }], roles: [], edges: [] },
    runs: [{ runId: 'done', workflowId, name: '发布检查', status: 'completed', startedAt: 1000, needsInput: false }] });
  const overview = await screen.findByRole('region', { name: '工作流配置' });
  const topology = await within(overview).findByRole('region', { name: '工作流结构' });
  expect(within(overview).queryByRole('region', { name: '工作流设置' })).toBeNull();
  expect(within(overview).queryByRole('region', { name: '运行记录' })).toBeNull();
  expect(within(overview).queryByRole('button', { name: /^查看运行/ })).toBeNull();
  expect(overview.querySelector('.workflow-workspace-bottom')).toBeNull();
  expect(within(overview).queryByRole('dialog')).toBeNull();
  await userEvent.click(within(topology).getByRole('tab', { name: /复查候选产物/ }));
  const card = within(overview).getByRole('dialog', { name: '节点与角色' });
  expect(card.parentElement).toBe(topology.parentElement);
  expect(within(card).queryByLabelText('显示名称')).toBeNull();
  expect(within(overview).queryByRole('button', { name: '保存全部' })).toBeNull();
  await userEvent.click(within(card).getByRole('button', { name: '工作流' }));
  expect(within(card).getByLabelText('显示名称')).toBeTruthy();
  expect(within(overview).getAllByRole('dialog')).toHaveLength(1);
});

it('explains when a graph definition response only provides basic settings', async () => {
  mount({ ...base, definition: { ...base.definition!, graphArchitecture: 'team' } });
  const form = await workflowSettings();
  expect(form.getByRole('status').textContent).toBe('缺少工作流结构和节点配置数据，请更新应用后重新打开。');
  expect(form.getByLabelText<HTMLInputElement>('显示名称').value).toBe('发布检查');
});

it('selects and focuses an invalid prompt draft even after moving on to another editing object', async () => {
  const user = userEvent.setup();
  mount(withExecution);
  const form = await openNodeConfiguration(user);
  await user.clear(form.getByLabelText('任务提示词'));
  await user.click(form.getByLabelText('编辑对象'));
  await user.click(await screen.findByRole('option', { name: '负责人' }));
  expect(form.getByLabelText('角色职责')).toBeTruthy();
  await user.click(form.getByRole('button', { name: '关闭配置' }));
  expect(screen.queryByRole('dialog', { name: '节点与角色' })).toBeNull();
  const dock = await workflowSettings();
  await user.click(dock.getByRole('button', { name: '保存全部' }));
  const reopened = within(await screen.findByRole('dialog', { name: '节点与角色' }));
  const prompt = reopened.getByLabelText('任务提示词');
  expect(document.activeElement).toBe(prompt);
  expect(prompt.getAttribute('aria-invalid')).toBe('true');
  expect(reopened.getByRole('alert').textContent).toBe('内容不能为空');
  expect(currentApiMock().mockOf('workflow.updateDefinition')).not.toHaveBeenCalled();
  await user.type(prompt, 'Updated task');
  expect(prompt.getAttribute('aria-invalid')).toBeNull();
});

it('focuses a default parameter with the same name as the node prompt label', async () => {
  const user = userEvent.setup();
  mount({ ...withExecution, inputs: [{ name: '任务提示词', type: 'json' }] });
  await openNodeConfiguration(user);
  const form = await workflowSettings();
  const defaults = within(form.getByRole('group', { name: '默认参数' }));
  const parameter = defaults.getByLabelText('任务提示词');
  await user.type(parameter, 'not JSON');
  await user.click(form.getByRole('button', { name: '保存全部' }));
  expect(document.activeElement).toBe(parameter);
  expect(parameter.getAttribute('aria-invalid')).toBe('true');
  expect(currentApiMock().mockOf('workflow.updateDefinition')).not.toHaveBeenCalled();
});

it('rejects malformed run parameters, focuses their labeled field and opens the actual returned run', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.start', () => Promise.resolve('next-run'));
  const start = currentApiMock().mockOf('workflow.start');
  const { onOpenRun } = mount();
  await user.click(await screen.findByRole('button', { name: '启动运行' }));
  const dialog = within(screen.getByRole('dialog', { name: '启动运行' }));
  await user.type(dialog.getByLabelText('options'), 'invalid');
  await user.click(dialog.getByRole('button', { name: '确认启动' }));
  const options = dialog.getByLabelText('options');
  expect(document.activeElement).toBe(options);
  expect(options.getAttribute('aria-invalid')).toBe('true');
  expect(dialog.getByText('请输入有效 JSON')).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  await user.clear(options);
  const amount = dialog.getByLabelText('amount');
  await user.type(amount, '1e');
  await user.click(dialog.getByRole('button', { name: '确认启动' }));
  expect(document.activeElement).toBe(amount);
  expect(dialog.getByText('请输入有效数字')).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  await user.clear(amount);
  await user.type(amount, '0');
  await user.click(dialog.getByRole('button', { name: '确认启动' }));
  expect(start).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, { amount: 0 }, 'revision-a');
  expect(onOpenRun).toHaveBeenCalledExactlyOnceWith('next-run');
});

it('releases the launch dialog while the host reviews a changed version and restores the draft on cancel', async () => {
  const user = userEvent.setup();
  let finishReview!: (result: string | null) => void;
  currentApiMock().override('workflow.start', () => new Promise<string | null>(resolve => { finishReview = resolve; }));
  const launch = currentApiMock().mockOf('workflow.start');
  const { onOpenRun } = mount({ ...base, definition: { ...base.definition!, trust: 'changed' } });
  await user.click(await screen.findByRole('button', { name: '启动运行' }));
  const dialog = () => screen.getByRole('dialog', { name: '启动运行' });
  await user.type(within(dialog()).getByLabelText('target'), 'review-this');
  await user.click(within(dialog()).getByRole('button', { name: '确认启动' }));
  expect(launch).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, { target: 'review-this' }, 'revision-a');
  expect(screen.queryByRole('dialog', { name: '启动运行' })).toBeNull();

  await act(async () => finishReview(null));
  expect(within(dialog()).getByLabelText<HTMLInputElement>('target').value).toBe('review-this');
  expect(onOpenRun).not.toHaveBeenCalled();
  await user.click(within(dialog()).getByRole('button', { name: '关闭' }));
  expect(screen.queryByRole('dialog', { name: '启动运行' })).toBeNull();
});

it('keeps a local draft when the definition changes and requires discarding it before writing the newer revision', async () => {
  const user = userEvent.setup();
  mount();
  await workflowSettings();
  await user.type(await screen.findByLabelText('显示名称'), ' local');
  currentApiMock().override('workflow.definitionDetails', () => Promise.resolve({ ...base, definition: { ...base.definition!, fingerprint: 'new', description: '外部名称' } }));
  act(() => currentApiMock().emit('workflow:changed', { workspaceId }));
  expect(await screen.findByText('配置版本已变化，请放弃当前修改后再编辑。')).toBeTruthy();
  const save = screen.getByRole<HTMLButtonElement>('button', { name: '保存全部' });
  expect(save.disabled).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>('显示名称').value).toBe('发布检查 local');
  await user.click(screen.getByRole('button', { name: '放弃修改' }));
  await user.click(within(screen.getByRole('dialog', { name: '放弃所有未保存的修改？' })).getByRole('button', { name: '放弃修改' }));
  expect(screen.getByLabelText<HTMLInputElement>('显示名称').value).toBe('外部名称');
  expect(currentApiMock().mockOf('workflow.updateDefinition')).not.toHaveBeenCalled();
});

it('keeps trust and trigger controls usable and shows an actual failure in the delete confirmation', async () => {
  const user = userEvent.setup();
  mount({ ...base, definition: { ...base.definition!, trust: 'changed', triggersDisabled: true } });
  currentApiMock().override('workflow.trust', () => Promise.resolve(true));
  await user.click(await screen.findByRole('button', { name: '信任' }));
  const trust = within(await screen.findByRole('dialog', { name: '信任工作流版本' }));
  expect(currentApiMock().mockOf('workflow.trust')).not.toHaveBeenCalled();
  await user.click(trust.getByRole('button', { name: '确认信任' }));
  expect(currentApiMock().mockOf('workflow.trust')).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, 'revision-a');
  currentApiMock().override('workflow.setTriggers', () => Promise.resolve(true));
  await workflowSettings();
  await user.click(screen.getByRole('button', { name: '启用触发' }));
  expect(currentApiMock().mockOf('workflow.setTriggers')).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId, true);
  currentApiMock().override('workflow.delete', () => Promise.reject(new Error('仍有运行中的实例')));
  expect(screen.queryByText('删除工作流')).toBeNull();
  await user.click(screen.getByRole('button', { name: '更多操作' }));
  await user.click(await screen.findByText('删除工作流'));
  const dialog = within(screen.getByRole('dialog', { name: '确认删除' }));
  await user.click(dialog.getByRole('button', { name: '确认' }));
  expect(currentApiMock().mockOf('workflow.delete')).toHaveBeenCalledExactlyOnceWith(workspaceId, workflowId);
  await waitFor(() => expect(dialog.getByRole('alert').textContent).toBe('仍有运行中的实例'));
});

it('shows the version and operations being trusted, and disables confirmation when the reviewed version changes', async () => {
  const user = userEvent.setup();
  const definition = { ...base.definition!, trust: 'never' as const };
  const trustOperations = workflowDefinitionTrustOperations([
    { id: 'build', name: '构建', type: 'command', config: {
      command: 'node', args: ['build.js'], cwd: 'packages/release', bindings: { 'args.1': 'input.target' }
    } },
    { id: 'report', name: '读取状态', type: 'tool', config: { tool: 'host.sessions.observe', params: { view: 'minimal' } } },
    { id: 'child', name: '子流程', type: 'workflow', config: { workflow: 'release-checks' } },
    { id: 'worker', name: '整理记录', type: 'agent', task: 'Summarize', isolate: false }
  ]);
  mount({ ...base, definition, trustOperations });
  await user.click(await screen.findByRole('button', { name: '信任' }));
  const dialog = within(screen.getByRole('dialog', { name: '信任工作流版本' }));
  expect(dialog.getByText('revision-a')).toBeTruthy();
  expect(dialog.getByText('node', { exact: true })).toBeTruthy();
  expect(dialog.getByText(/build\.js/)).toBeTruthy();
  expect(dialog.getByText('packages/release')).toBeTruthy();
  expect(dialog.getByText('host.sessions.observe')).toBeTruthy();
  expect(dialog.getByText('release-checks')).toBeTruthy();
  expect(dialog.queryByText('整理记录')).toBeNull();
  expect(currentApiMock().mockOf('workflow.trust')).not.toHaveBeenCalled();
  currentApiMock().override('workflow.definitionDetails', () => Promise.resolve({
    ...base, definition: { ...definition, fingerprint: 'revision-b' }, trustOperations: []
  }));
  act(() => currentApiMock().emit('workflow:changed', { workspaceId }));
  expect((await dialog.findByRole('alert')).textContent).toBe('工作流定义已变化，请刷新后重试');
  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: '确认信任' });
  expect(confirm.disabled).toBe(true);
  await user.click(confirm);
  expect(currentApiMock().mockOf('workflow.trust')).not.toHaveBeenCalled();
  await user.click(dialog.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '信任工作流版本' })).toBeNull());
});

it('retains drafts across navigation, runs the saved version and clears a reverted edit', async () => {
  const user = userEvent.setup();
  const drafts = new WorkflowDrafts();
  currentApiMock().override('workflow.definitionDetails', () => Promise.resolve(base));
  currentApiMock().override('workflow.start', () => Promise.resolve('run'));
  const page = <WorkflowDefinitionWorkspace workspaceId={workspaceId} workflowId={workflowId} drafts={drafts} onOpenRun={vi.fn()} />;
  const view = render(page);
  await user.click(await screen.findByRole('button', { name: '默认参数 4 项' }));
  expect(document.activeElement).toBe(screen.getByLabelText('target'));
  await user.type(screen.getByLabelText('target'), '-draft');
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: '启动运行' }));
  await user.click(screen.getByRole('button', { name: '使用已保存版本' }));
  await user.click(screen.getByRole('button', { name: '确认启动' }));
  expect(currentApiMock().mockOf('workflow.start')).toHaveBeenCalledWith(workspaceId, workflowId, {}, 'revision-a');
  view.unmount();
  render(page);
  const form = await workflowSettings();
  const input = form.getByLabelText<HTMLInputElement>('target');
  expect(input.value).toBe('current-draft');
  await user.clear(input);
  await user.type(input, 'current');
  expect(form.queryByText('保存全部')).toBeNull();
});

it('uses the post-save fingerprint and new defaults when the user saves and starts', async () => {
  const user = userEvent.setup();
  mount();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(true));
  currentApiMock().override('workflow.start', () => Promise.resolve('run'));
  const form = await workflowSettings();
  await user.type(form.getByLabelText('target'), '-new');
  currentApiMock().override('workflow.definitionDetails', () => Promise.resolve({
    ...base, definition: { ...base.definition!, fingerprint: 'revision-b' }, inputs: [{ name: 'target', type: 'string', default: 'current-new' }]
  }));
  await user.click(form.getByRole('button', { name: '启动运行' }));
  await user.click(screen.getByRole('button', { name: '保存全部并继续' }));
  const dialog = within(await screen.findByRole('dialog', { name: '启动运行' }));
  expect(dialog.getByText('默认值 current-new')).toBeTruthy();
  await user.click(dialog.getByRole('button', { name: '确认启动' }));
  expect(currentApiMock().mockOf('workflow.start')).toHaveBeenCalledWith(workspaceId, workflowId, {}, 'revision-b');
});

it('keeps the saved version on a normalized no-op and can still confirm the run', async () => {
  const user = userEvent.setup();
  mount();
  currentApiMock().override('workflow.updateDefinition', () => Promise.resolve(false));
  currentApiMock().override('workflow.start', () => Promise.resolve('same-version-run'));
  const form = await workflowSettings();
  await user.type(form.getByLabelText('amount'), '.0');
  await user.click(form.getByRole('button', { name: '启动运行' }));
  await user.click(screen.getByRole('button', { name: '保存全部并继续' }));
  expect(currentApiMock().mockOf('workflow.updateDefinition')).toHaveBeenCalledWith(workspaceId, workflowId,
    expect.objectContaining({ inputDefaults: { amount: { value: 3 } } }));
  await user.click(await screen.findByRole('button', { name: '确认启动' }));
  expect(currentApiMock().mockOf('workflow.start')).toHaveBeenCalledWith(workspaceId, workflowId, {}, 'revision-a');
  expect(form.queryByText('保存全部')).toBeNull();
});
