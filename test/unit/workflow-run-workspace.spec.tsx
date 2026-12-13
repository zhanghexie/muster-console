import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowRunWorkspace } from '../../src/renderer/src/agentChat/WorkflowRunWorkspace';
import { currentApiMock } from './helpers/api-mock';
import type { WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';

const dialogPrototype = HTMLDialogElement.prototype;
const showModalDescriptor = Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal');
const closeDescriptor = Object.getOwnPropertyDescriptor(dialogPrototype, 'close');
beforeAll(() => Object.defineProperties(dialogPrototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } }
}));
afterAll(() => {
  if (showModalDescriptor) Object.defineProperty(dialogPrototype, 'showModal', showModalDescriptor);
  else Reflect.deleteProperty(dialogPrototype, 'showModal');
  if (closeDescriptor) Object.defineProperty(dialogPrototype, 'close', closeDescriptor);
  else Reflect.deleteProperty(dialogPrototype, 'close');
});

const baseRun = { runId: 'r1', name: 'actual-run', status: 'waiting', phase: 'review', waiting: 'worker-result', delegates: '1/2', activeMinutes: 1, startedAt: 1, updatedAt: 2, log: [{ ts: 1, text: 'actual-event' }] };
const parentGraph: WorkflowGraphSnapshot = {
  version: 'graph.v1', runId: 'r1', revision: 1, status: 'running', startedAt: 1, updatedAt: 2, input: {}, expansions: {}, events: [{ seq: 1, at: 1, type: 'node-completed', detail: 'actual-event' }],
  definition: { version: 'graph.v1', id: 'parent', name: 'Parent graph', architecture: 'graph',
    nodes: [{ id: 'step', name: 'Launch child', type: 'workflow', config: { workflow: 'child' } }], edges: [],
    budget: { maxNodes: 2, maxConcurrency: 1, maxDurationMs: 1000, maxExpansions: 0 } },
  nodes: { step: { id: 'step', status: 'running', attempts: [{ id: 'parent-attempt', creationKey: 'parent-attempt', startedAt: 1, status: 'running' }] } }
};

const run = { ...baseRun, graph: parentGraph, graphStatus: parentGraph.status };
const childGraph: WorkflowGraphSnapshot = { ...parentGraph, runId: 'r2', events: [{ seq: 1, at: 2, type: 'agent-started', detail: 'child-event' }],
  definition: { ...parentGraph.definition, name: 'Child graph', nodes: [{ id: 'worker', name: 'Child Worker', type: 'agent', task: 'Review', isolate: false }] },
  nodes: { worker: { id: 'worker', status: 'running', attempts: [{ id: 'a1', creationKey: 'a1', startedAt: 1, status: 'running', sessionIds: ['worker-a', 'worker-b'] }] } } };

const approvalGraph: WorkflowGraphSnapshot = {
  ...childGraph, status: 'waiting-input', input: { proposal: 'Keep drafts available offline' },
  definition: {
    ...childGraph.definition, id: 'review', name: 'Team review', architecture: 'team',
    budget: { ...childGraph.definition.budget, maxNodes: 4 },
    inputs: [{ name: 'proposal', type: 'string', required: true }],
    roles: [{ id: 'security', name: '安全审查员', responsibility: 'Review user data handling' }],
    nodes: [
      { id: 'security', name: '安全评审', type: 'agent', task: 'Review security', isolate: false, roleId: 'security' },
      { id: 'chair', name: '主持人裁决', type: 'agent', task: 'Summarize the reviews', isolate: false },
      { id: 'approval', name: '你确认裁决', type: 'approval', config: { question: '采纳主持人裁决吗？' } }
    ],
    edges: [{ from: 'security', to: 'chair' }, { from: 'chair', to: 'approval' }]
  },
  nodes: {
    security: { id: 'security', status: 'succeeded', endedAt: 7, output: { text: '先加密本地草稿。', sessionId: 'reviewer' },
      attempts: [{ id: 'security:1', creationKey: 'r2:security:1', startedAt: 4, endedAt: 7, status: 'succeeded', sessionId: 'reviewer' }] },
    chair: { id: 'chair', status: 'succeeded', endedAt: 9, output: { verdict: '暂缓上线', summary: '**加密**前先完成安全验证。' },
      attempts: [{ id: 'chair:1', creationKey: 'r2:chair:1', startedAt: 7, endedAt: 9, status: 'succeeded' }] },
    approval: { id: 'approval', status: 'waiting-input', attempts: [{ id: 'approval:1', creationKey: 'r2:approval:1', startedAt: 9, status: 'running' }] }
  }
};
const approvalRun = {
  ...run, runId: 'r2', parentRunId: 'r1', name: 'Team review', graph: approvalGraph,
  pendingAsk: { to: 'human', nodeId: 'approval', attemptId: 'approval:1', askId: 'decision-1', question: '采纳主持人裁决吗？', options: ['批准', '拒绝'] }
};

it('keeps actual descendant navigation visible between graph parent and subgraph', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run: { ...run, graph: parentGraph }, descendants: [
    { ...run, runId: 'r2', parentRunId: 'r1', name: 'Child graph', graph: childGraph }
  ] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  const selector = await screen.findByRole('navigation', { name: '关联运行' });
  expect(within(selector).getByRole('button', { name: /Parent graph/ }).getAttribute('aria-pressed')).toBe('true');
  await user.click(within(selector).getByRole('button', { name: /Child graph/ }));
  expect(screen.getByText('child-event')).toBeTruthy();
  expect(screen.getByRole('region', { name: '图工作流运行' })).toBeTruthy();
  await user.click(within(selector).getByRole('button', { name: /Parent graph/ }));
  expect(screen.getByRole('region', { name: '图工作流运行' })).toBeTruthy();
  expect(within(selector).getByRole('button', { name: /Child graph/ })).toBeTruthy();
});

it('replaces a scheduler decision with the latest human question on workflow changes', async () => {
  const waiting = { ...run, graph: parentGraph, pendingAsk: { askId: 'decision', to: 'scheduler', question: 'Review passed?', options: ['Yes', 'No'] } };
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run: waiting, descendants: [] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText(/等调度判断.*Review passed/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run: { ...waiting,
    pendingAsk: { askId: 'approval', to: 'human', question: 'Approve release?', options: ['Approve', 'Reject'] }
  }, descendants: [] }));
  act(() => currentApiMock().emit('workflow:changed', { workspaceId: 'ws-a' }));
  expect(await screen.findByText('Approve release?')).toBeTruthy();
  expect(screen.queryByText(/Review passed/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(currentApiMock().mockOf('workflow.answer')).toHaveBeenCalledWith('ws-a', 'r1', 'approval', 'Approve');
});

it('lets the reviewer read the chair verdict, the original reviewer output and the input, then answer the exact child run question', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{ ...approvalRun,
    pendingAsk: { ...approvalRun.pendingAsk, options: ['再想想', '批准'] }
  }] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[
    { id: 'reviewer', name: 'reviewer session', type: 'terminal', workspaceId: 'ws-a', createdAt: 1 }
  ]} renderSession={() => <p>Reviewer transcript</p>} />);
  const entry = await screen.findByRole('button', { name: '查看评审材料' });
  expect(screen.queryByRole('button', { name: '批准' })).toBeNull();
  await user.click(entry);
  const review = within(await screen.findByRole('dialog', { name: '你确认裁决' }));
  const materials = review.getByRole('region', { name: '评审材料' });
  expect(within(materials).getByRole('heading', { name: '主持人裁决' })).toBeTruthy();
  expect(within(materials).getByText('暂缓上线')).toBeTruthy();
  expect(within(materials).getByText('加密').tagName).toBe('STRONG');
  expect(within(materials).queryByText('先加密本地草稿。')).toBeNull();
  await user.click(within(materials).getByText('安全评审'));
  expect(within(materials).getByText('先加密本地草稿。')).toBeTruthy();
  await user.click(within(materials).getByRole('button', { name: '打开会话 reviewer session' }));
  const conversation = await screen.findByRole('dialog', { name: 'reviewer session' });
  expect(within(conversation).getByText('Reviewer transcript')).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: '你确认裁决' })).toBeNull();
  await user.click(conversation.parentElement!);
  expect(screen.getByRole('dialog', { name: '你确认裁决' })).toBe(review.getByRole('region', { name: '评审材料' }).closest('dialog'));
  expect(within(materials).getByText('先加密本地草稿。')).toBeTruthy();
  await user.click(within(materials).getByText('运行输入'));
  expect(within(materials).getByText('Keep drafts available offline')).toBeTruthy();
  expect(within(materials).queryByRole('button', { name: '批准' })).toBeNull();
  await user.click(review.getByRole('button', { name: '拒绝' }));
  expect(currentApiMock().mockOf('workflow.answer')).toHaveBeenCalledExactlyOnceWith('ws-a', 'r2', 'decision-1', false);
  expect(screen.queryByRole('button', { name: '查看评审材料' })).toBeNull();
});

const structuredVerdict = { verdict: '暂缓上线', blockers: ['先补写入原子性检查', '验证失败后的重试'] };
const wrappedVerdict = JSON.stringify(structuredVerdict);
it.each([
  { text: JSON.stringify({ ...structuredVerdict, sessionId: 'chair-session' }), sessionId: 'chair-session' },
  { text: `\`\`\`json\n${wrappedVerdict}\n\`\`\``, sessionId: 'chair-session' },
  { ...structuredVerdict, text: wrappedVerdict, sessionId: 'chair-session' }
])('formats structured chair results without surfacing duplicate reply or session metadata', async output => {
  const user = userEvent.setup();
  const graph = { ...approvalGraph, nodes: { ...approvalGraph.nodes, chair: { ...approvalGraph.nodes.chair, output } } };
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{ ...approvalRun, graph }] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await user.click(await screen.findByRole('button', { name: '查看评审材料' }));
  const review = within(await screen.findByRole('dialog', { name: '你确认裁决' }));
  const material = within(review.getByRole('article'));
  expect(material.getByText('verdict', { exact: true })).toBeTruthy();
  expect(material.getAllByText('暂缓上线', { exact: true })).toHaveLength(1);
  expect(material.getByText('blockers', { exact: true })).toBeTruthy();
  expect(material.getAllByRole('listitem').map(item => item.textContent)).toEqual(structuredVerdict.blockers);
  expect(material.queryByText(/chair-session/)).toBeNull();
  expect(material.queryByText(wrappedVerdict)).toBeNull();
});

it('keeps a Markdown reply readable when it contains an invalid JSON code block', async () => {
  const user = userEvent.setup();
  const output = { text: '~~~json\n{需要人工核对}\n~~~' };
  const graph = { ...approvalGraph, nodes: { ...approvalGraph.nodes, chair: { ...approvalGraph.nodes.chair, output } } };
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{ ...approvalRun, graph }] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await user.click(await screen.findByRole('button', { name: '查看评审材料' }));
  const review = within(await screen.findByRole('dialog', { name: '你确认裁决' }));
  expect(review.getByText('{需要人工核对}').tagName).toBe('CODE');
});

it('explains when an open approval is replaced and never submits the stale decision', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [approvalRun] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await user.click(await screen.findByRole('button', { name: /Team review/ }));
  await user.click(screen.getByRole('tab', { name: /你确认裁决/ }));
  const initialDialog = await screen.findByRole('dialog', { name: '你确认裁决' });
  expect(within(initialDialog).getByText('暂缓上线')).toBeTruthy();
  fireEvent(initialDialog, new Event('cancel', { cancelable: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(screen.getByRole('button', { name: '查看评审材料' }));
  const dialog = await screen.findByRole('dialog', { name: '你确认裁决' });
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{
    ...approvalRun, pendingAsk: { ...approvalRun.pendingAsk, askId: 'decision-2', question: '确认新的裁决吗？' }
  }] }));
  act(() => currentApiMock().emit('workflow:changed', { workspaceId: 'ws-a' }));
  expect(await within(dialog).findByText('此审批请求已失效，请在运行页查看当前状态。')).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: '批准' })).toBeNull();
  expect(currentApiMock().mockOf('workflow.answer')).not.toHaveBeenCalled();
  await user.click(within(dialog).getAllByRole('button', { name: '关闭' })[0]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(screen.getByRole('button', { name: '查看评审材料' }));
  const currentDialog = within(await screen.findByRole('dialog', { name: '你确认裁决' }));
  expect(currentDialog.getByText('确认新的裁决吗？')).toBeTruthy();
  await user.click(currentDialog.getByRole('button', { name: '批准' }));
  expect(currentApiMock().mockOf('workflow.answer')).toHaveBeenCalledExactlyOnceWith('ws-a', 'r2', 'decision-2', true);
});

it.each([
  ['approval_rejected', '已拒绝', '本次审批已在别处处理。'],
  ['approval_expired', '审批已过期', '此审批请求已失效，请在运行页查看当前状态。']
] as const)('keeps the review open for an external %s result', async (errorCode, outcome, notice) => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [approvalRun] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await user.click(await screen.findByRole('button', { name: '查看评审材料' }));
  const review = await screen.findByRole('dialog', { name: '你确认裁决' });
  const graph: WorkflowGraphSnapshot = { ...approvalGraph, status: 'failed', nodes: { ...approvalGraph.nodes,
    approval: { ...approvalGraph.nodes.approval, status: 'failed', errorCode, error: 'renamed host diagnostic',
      attempts: [{ ...approvalGraph.nodes.approval.attempts[0], status: 'failed', endedAt: 11 }] }
  } };
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{
    ...approvalRun, status: 'failed', graph, pendingAsk: undefined
  }] }));
  act(() => currentApiMock().emit('workflow:changed', { workspaceId: 'ws-a' }));
  expect(await within(review).findByText(notice)).toBeTruthy();
  expect(within(review).getByText(outcome)).toBeTruthy();
  expect(within(review).queryByRole('button', { name: '拒绝' })).toBeNull();
  expect(currentApiMock().mockOf('workflow.answer')).not.toHaveBeenCalled();
});

it('keeps recorded material and the outcome readable from a settled approval node', async () => {
  const user = userEvent.setup();
  const doneGraph = { ...approvalGraph, status: 'succeeded', nodes: { ...approvalGraph.nodes,
    approval: { ...approvalGraph.nodes.approval, status: 'succeeded', output: true,
      attempts: [{ ...approvalGraph.nodes.approval.attempts[0], status: 'succeeded', endedAt: 10 }] }
  } };
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [{
    ...approvalRun, status: 'completed', pendingAsk: undefined, graph: doneGraph
  }] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await user.click(await screen.findByRole('button', { name: /Team review/ }));
  await user.click(screen.getByRole('tab', { name: /你确认裁决/ }));
  const review = within(await screen.findByRole('dialog', { name: '你确认裁决' }));
  expect(review.getByText('已批准')).toBeTruthy();
  expect(review.getByText('暂缓上线')).toBeTruthy();
  expect(review.queryByRole('button', { name: '批准' })).toBeNull();
  expect(currentApiMock().mockOf('workflow.answer')).not.toHaveBeenCalled();
});
it('renders graph activity without script phase or wait fallback', async () => {
  const user = userEvent.setup();
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run: { ...run, graphVersionId: 'example-version', elapsedMs: 52_702, activeMinutes: 2 }, descendants: [] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('actual-event')).toBeTruthy();
  const map = within(screen.getByRole('region', { name: '执行地图' }));
  const summary = map.getByRole('button', { name: /运行详情 运行中 · 53\s*秒/ });
  expect(screen.queryByText('example-version')).toBeNull();
  expect(screen.queryByText('1/2')).toBeNull();
  await user.click(summary);
  const overview = within(screen.getByRole('dialog', { name: '运行详情' }));
  expect(overview.getByText('example-version')).toBeTruthy();
  expect(overview.getByText('1/2')).toBeTruthy();
  expect(screen.queryByText(/worker-result/)).toBeNull();
  expect(screen.queryByText(/阶段：review/)).toBeNull();
});
it('does not expose previous workspace data after identity changes', async () => {
  currentApiMock().override('workflow.runDetails', (ws: string) => ws === 'ws-a' ? Promise.resolve({ run, descendants: [] }) : new Promise(() => {}));
  const view = render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await screen.findByText('actual-event');
  view.rerender(<WorkflowRunWorkspace workspaceId="ws-b" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(screen.queryByText('actual-event')).toBeNull();
});
it('renders a missing record explicitly', async () => {
  currentApiMock().override('workflow.runDetails', () => Promise.resolve(null));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="missing" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('运行记录不存在')).toBeTruthy();
});

it('distinguishes unreadable records from missing ones', async () => {
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ status: 'corrupt' }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('运行记录已损坏，无法读取。')).toBeTruthy();
  expect(screen.queryByText('运行记录不存在')).toBeNull();
});

it('keeps a readable parent open while identifying missing and corrupt child records', async () => {
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [], unavailableDescendants: [
    { runId: 'damaged-child', parentRunId: 'r1', reason: 'corrupt' },
    { runId: 'missing-child', parentRunId: 'r1', reason: 'missing' }
  ] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('子运行 damaged-child 的记录已损坏。')).toBeTruthy();
  expect(screen.getByText('子运行 missing-child 的记录不存在。')).toBeTruthy();
  expect(screen.getByText('actual-event')).toBeTruthy();
});

it('reloads the current run on a pane toolbar refresh', async () => {
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run, descendants: [] }));
  const view = render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  await screen.findByText('actual-event');
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({
    run: { ...run, graph: { ...parentGraph, events: [{ seq: 2, at: 2, type: 'node-completed', detail: 'refreshed-event' }] } }, descendants: []
  }));
  view.rerender(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" refreshKey={1} sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('refreshed-event')).toBeTruthy();
});

it('reads the scoped Worker report and opens the exact session over the current run', async () => {
  const user = userEvent.setup();
  const renderSession = vi.fn((session: { id: string }) => <p>{session.id} transcript</p>);
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({
    run,
    descendants: [{ ...run, runId: 'r2', parentRunId: 'r1', name: 'Child graph', graph: childGraph,
      report: { preview: { node: 'Child Worker', text: 'Waiting on validator' }, turns: { a1: [{ sessionId: 'worker-a', messageId: 'exact',
        finished: false, reply: 'Validated three records', commands: [{ id: 'check', command: 'npm test', status: 'ok', output: '3 passed' }] }] } } }]
  }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" renderSession={renderSession} sessions={[
    { id: 'worker-a', name: 'reachable-worker', type: 'terminal', workspaceId: 'ws-a', createdAt: 1 },
    { id: 'worker-b', name: 'other-workspace-worker', type: 'terminal', workspaceId: 'ws-b', createdAt: 1 }
  ]} />);
  await user.click(await screen.findByRole('button', { name: /Child graph/ }));
  expect(screen.queryByText('actual-event')).toBeNull();
  expect(screen.getByText('child-event')).toBeTruthy();
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  await user.click(report.getByText('Validated three records'));
  await user.click(report.getByText('npm test'));
  expect(await report.findByText('3 passed')).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: /Child Worker/ }));
  const details = screen.getByRole('tabpanel', { name: '节点详情' });
  expect(within(details).queryByRole('button', { name: '打开会话 other-workspace-worker' })).toBeNull();
  const openWorker = within(details).getByRole('button', { name: '打开会话 reachable-worker' });
  await user.click(openWorker);
  const dialog = await screen.findByRole('dialog', { name: 'reachable-worker' });
  const transcript = within(dialog).getByText('worker-a transcript');
  const backdrop = dialog.parentElement!;
  expect(dialog.querySelector('header, [role="toolbar"]')).toBeNull();
  expect(document.activeElement).toBe(dialog);
  await user.click(transcript);
  await user.pointer([
    { target: transcript, keys: '[MouseLeft>]' },
    { target: backdrop, keys: '[/MouseLeft]' }
  ]);
  expect(screen.getByRole('dialog', { name: 'reachable-worker' })).toBe(dialog);
  await user.click(backdrop);
  expect(screen.queryByRole('dialog', { name: 'reachable-worker' })).toBeNull();
  expect(document.activeElement).toBe(openWorker);
  expect(screen.getByRole('tab', { name: /Child Worker/ }).getAttribute('aria-selected')).toBe('true');
});


it.each([undefined, { ...parentGraph, version: 'script.v1' }])('reports a malformed graph payload as corrupt', async graph => {
  currentApiMock().override('workflow.runDetails', () => Promise.resolve({ run: { ...baseRun, graph }, descendants: [] }));
  render(<WorkflowRunWorkspace workspaceId="ws-a" runId="r1" sessions={[]} renderSession={() => null} />);
  expect(await screen.findByText('运行记录已损坏，无法读取。')).toBeTruthy();
  expect(screen.queryByText('actual-event')).toBeNull();
  expect(screen.queryByRole('region', { name: '图工作流运行' })).toBeNull();
});
