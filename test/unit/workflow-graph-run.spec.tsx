import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowGraphRun } from '../../src/renderer/src/agentChat/WorkflowGraphRun';
import { graphEdgeState, graphLayout, graphNodeType, graphNodeStatus } from '../../src/renderer/src/agentChat/WorkflowGraphCanvas';
import type { WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';
import { currentApiMock } from './helpers/api-mock';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { overlayDepth } from '../../src/renderer/src/keybindings/overlayStack';

function graph(): WorkflowGraphSnapshot {
  return {
    version: 'graph.v1', runId: `run-${Math.random()}`, revision: 2, input: { target: 'actual-input' }, status: 'running', startedAt: 1, updatedAt: 2,
    definition: { version: 'graph.v1', id: 'definition', name: 'actual graph', architecture: 'graph',
      nodes: [{ id: 'choose', type: 'condition', name: 'Choose path', config: { predicate: { path: 'pass', equals: true } } },
        { id: 'worker', type: 'agent', name: 'Execute work', task: 'Real task', isolate: false },
        { id: 'skip', type: 'agent', name: 'Skipped work', task: 'Other task', isolate: false }],
      edges: [{ from: 'choose', to: 'worker', condition: { path: 'pass', equals: true } }, { from: 'choose', to: 'skip', condition: { path: 'pass', equals: false } }],
      budget: { maxNodes: 10, maxConcurrency: 2, maxDurationMs: 10000, maxExpansions: 2 } },
    nodes: { choose: { id: 'choose', status: 'succeeded', attempts: [], output: { pass: true } },
      worker: { id: 'worker', status: 'running', attempts: [{ id: 'attempt', creationKey: 'key', status: 'running', startedAt: 1, sessionId: 'session' }] },
      skip: { id: 'skip', status: 'skipped', attempts: [] } }, expansions: {},
    events: [{ seq: 1, at: 1, type: 'branch-selected', nodeId: 'choose', detail: 'selected-evidence' }, { seq: 2, at: 2, type: 'agent-started', nodeId: 'worker', detail: 'worker-evidence' }]
  };
}

it('distinguishes a scheduler decision from a human approval while waiting', () => {
  expect(graphNodeStatus('waiting-input', 'decision')).toBe('等调度判断');
  expect(graphNodeStatus('waiting-input', 'approval')).toBe('待你答复');
});

it('labels a graph waiting solely for scheduler decisions without asking the user to answer', () => {
  const snapshot = graph();
  snapshot.status = 'waiting-input';
  snapshot.definition.nodes = [{ id: 'decision', name: 'Review decision', type: 'decision', config: { question: 'Pass?' } }];
  snapshot.definition.edges = [];
  snapshot.nodes = { decision: { id: 'decision', status: 'waiting-input', attempts: [] } };
  render(<WorkflowGraphRun workspaceId="ws-decision" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  expect(screen.queryByText('待你答复')).toBeNull();
  expect(screen.getAllByText('等调度判断').length).toBeGreaterThanOrEqual(1);
});

it.each([
  ['command', '执行命令', { command: 'node', args: ['build.mjs'], cwd: '.', timeoutMs: 3000 }],
  ['tool', '调用工具', { tool: 'workspace.status', params: { verbose: true } }],
  ['read', '读取文件', { path: 'README.md' }],
  ['glob', '查找文件', { pattern: 'src/**/*.ts' }],
  ['wait', '等待事件', { match: { topic: 'release-ready' }, timeoutMs: 3000 }],
  ['workflow', '子工作流', { workflow: 'child-review' }],
  ['decision', '调度决策', { question: 'Proceed?', options: ['Yes', 'No'], multi: false }]
])('labels %s nodes and exposes their actual execution config', async (type, label, config) => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.definition.nodes = [{ id: 'primitive', name: 'Primitive step', type, config }] as WorkflowGraphSnapshot['definition']['nodes'];
  snapshot.definition.edges = [];
  snapshot.nodes = { primitive: { id: 'primitive', status: 'pending', attempts: [] } };
  expect(graphNodeType(type)).toBe(label);
  render(<WorkflowGraphRun workspaceId="ws-primitives" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  await user.click(screen.getByRole('tab', { name: /Primitive step/ }));
  const details = screen.getByRole('tabpanel');
  const card = within(details);
  expect(card.getByText(`${label} · 待执行`)).toBeTruthy();
  expect(details.querySelector('pre')).toBeNull();
  await user.click(card.getByText('执行规则'));
  expect(card.getByText(JSON.stringify(config, null, 2), { exact: true, normalizer: text => text })).toBeTruthy();
});

it('opens details only after activation and releases Escape when closed', async () => {
  const user = userEvent.setup(), snapshot = graph();
  render(<KeybindingProvider><WorkflowGraphRun workspaceId="ws-overlay" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} /></KeybindingProvider>);
  expect(screen.queryByRole('tabpanel')).toBeNull();
  const trigger = screen.getByRole('tab', { name: /Execute work/ });
  const workspaceBody = trigger.closest('.workflow-workspace-body');
  await user.click(trigger);
  let card = screen.getByRole('tabpanel');
  expect(card.parentElement).toBe(workspaceBody);
  expect(card.previousElementSibling?.classList.contains('workflow-workspace-stack')).toBe(true);
  expect(within(card).queryByRole('list', { name: '运行事件' })).toBeNull();
  expect(overlayDepth()).toBe(1);
  await user.click(screen.getByRole('button', { name: '关闭节点详情' }));
  expect(overlayDepth()).toBe(0);
  expect(document.activeElement).toBe(trigger);
  expect(card.hasAttribute('inert')).toBe(true);
  await user.click(screen.getByRole('tab', { name: /Choose path/ }));
  card = screen.getByRole('tabpanel');
  expect(overlayDepth()).toBe(1);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(overlayDepth()).toBe(0);
  expect(screen.getByRole('tab', { name: /Choose path/ }).getAttribute('aria-selected')).toBe('true');
  expect(card.hasAttribute('inert')).toBe(true);
});

it('releases retained detail Escape ownership while the run view is hidden', async () => {
  const user = userEvent.setup(), snapshot = graph();
  const tree = (visible: boolean) => <WorkflowGraphRun workspaceId="ws-retained" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} visible={visible} />;
  const view = render(tree(true));
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  expect(overlayDepth()).toBe(1);
  const card = screen.getByRole('tabpanel');
  view.rerender(tree(false));
  expect(overlayDepth()).toBe(0);
  expect(card.hasAttribute('inert')).toBe(true);
  view.rerender(tree(true));
  expect(overlayDepth()).toBe(1);
  expect(screen.getByRole('tabpanel').hasAttribute('inert')).toBe(false);
});

it('dismisses node details on a blank click but keeps it open inside the card and during a canvas drag', async () => {
  const user = userEvent.setup();
  render(<WorkflowGraphRun workspaceId="ws-blank" graph={graph()} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const worker = screen.getByRole('tab', { name: /Execute work/ });
  const viewport = worker.closest('.workflow-graph-viewport')!;
  await user.click(worker);
  const details = screen.getByRole('tabpanel');
  await user.click(within(details).getByRole('heading', { name: 'Execute work' }));
  expect(details.hasAttribute('inert')).toBe(false);
  await user.pointer([
    { keys: '[MouseLeft>]', target: viewport, coords: { clientX: 10, clientY: 10 } },
    { target: viewport, coords: { clientX: 45, clientY: 45 } },
    { keys: '[/MouseLeft]' }
  ]);
  expect(details.hasAttribute('inert')).toBe(false);
  await user.click(viewport);
  expect(details.hasAttribute('inert')).toBe(true);
  expect(worker.getAttribute('aria-selected')).toBe('true');
});

it('double-clicks only agent nodes with a reachable Worker and takes the newest available attempt and session', async () => {
  const user = userEvent.setup(), snapshot = graph(), onOpenSession = vi.fn();
  const [first] = snapshot.nodes.worker.attempts;
  snapshot.nodes.worker.attempts = [
    first,
    { ...first, id: 'attempt-2', creationKey: 'key-2', sessionIds: ['second', 'third', 'missing'] },
    { ...first, id: 'attempt-3', creationKey: 'key-3', sessionId: 'missing-newest' }
  ];
  snapshot.nodes.choose.attempts = [first];
  const sessions = new Map(['session', 'second', 'third'].map(id => [
    id, { id, name: id, workspaceId: 'ws-double', createdAt: 1, type: 'terminal' as const }
  ]));
  render(<WorkflowGraphRun workspaceId="ws-double" graph={snapshot} sessions={sessions} onOpenSession={onOpenSession} onChanged={() => {}} />);
  const worker = screen.getByRole('tab', { name: /Execute work/ });
  await user.click(worker);
  expect(onOpenSession).not.toHaveBeenCalled();
  await user.dblClick(screen.getByRole('tab', { name: /Choose path/ }));
  await user.dblClick(screen.getByRole('tab', { name: /Skipped work/ }));
  expect(onOpenSession).not.toHaveBeenCalled();
  fireEvent.click(worker, { detail: 1, clientX: 80, clientY: 70 });
  fireEvent.click(worker, { detail: 2, clientX: 80, clientY: 70 });
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('third');
});

it('puts the linked Worker action first and identifies the role and its configured and session routes', async () => {
  const user = userEvent.setup(), snapshot = graph(), onOpenSession = vi.fn();
  snapshot.definition.roles = [{ id: 'lead', name: 'Build lead', responsibility: 'Resolve review findings', coordinator: true, routing: { tier: 'high' } }];
  snapshot.definition.nodes[1].roleId = 'lead';
  snapshot.definition.nodes[1].groupId = 'release';
  const config = { harnessId: 'pi', surface: 'gui' as const, runtimeId: 'pi', model: { providerId: 'custom', modelId: 'worker-model' } };
  const sessions = new Map([['session', { id: 'session', name: 'Worker A', workspaceId: 'ws-a', createdAt: 1, type: 'terminal' as const,
    workerRouting: { phase: 'idle' as const, plan: { requested: { tierId: 'high' }, scope: { workspaceId: 'ws-a', rootId: 'test', rootsRevision: 1 },
      sourceKey: 'test', controlKey: 'test', candidates: [{ config }] }, attempts: [{ config, attempt: 1, startedAt: 1, state: 'idle' as const }] }
  }]]);
  render(<WorkflowGraphRun workspaceId="ws-a" graph={snapshot} sessions={sessions} onOpenSession={onOpenSession} onChanged={() => {}} />);
  await user.click(screen.getByRole('tab', { name: /Build lead.*Execute work/ }));
  const details = within(screen.getByRole('tabpanel'));
  expect(details.getByText('Build lead · 协调者')).toBeTruthy();
  expect(details.queryByText('Resolve review findings')).toBeNull();
  expect(details.getByText('release')).toBeTruthy();
  expect(details.getByText('档位 high')).toBeTruthy();
  expect(details.getByText('pi · worker-model')).toBeTruthy();
  await user.click(details.getByText('角色职责'));
  expect(details.getByText('Resolve review findings')).toBeTruthy();
  await user.click(details.getByRole('button', { name: '打开会话 Worker A' }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('session');
  await user.click(screen.getByRole('tab', { name: /Skipped work/ }));
  expect(details.queryByRole('button', { name: /打开会话/ })).toBeNull();
});

it('opens the node once when the second native click lands on the newly visible floating card', () => {
  const onOpenSession = vi.fn(), snapshot = graph();
  render(<WorkflowGraphRun workspaceId="ws-overlap" graph={snapshot} sessions={new Map([['session', {
    id: 'session', name: 'Worker A', workspaceId: 'ws-overlap', createdAt: 1, type: 'terminal'
  }]])} onOpenSession={onOpenSession} onChanged={() => {}} />);
  const worker = screen.getByRole('tab', { name: /Execute work/ });
  const target = { clientX: 220, clientY: 116 };
  fireEvent.click(worker, { ...target, detail: 1 });
  const details = within(screen.getByRole('tabpanel'));
  expect(onOpenSession).not.toHaveBeenCalled();
  fireEvent.click(details.getByRole('button', { name: '关闭节点详情' }), { ...target, detail: 2 });
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('session');
  expect(screen.getByRole('tabpanel').hasAttribute('inert')).toBe(false);
});

it('shows each step history under its result, locates its node and opens the scoped Worker', async () => {
  const user = userEvent.setup(), snapshot = graph(), onOpenSession = vi.fn();
  snapshot.nodes.choose.startedAt = 1_000;
  snapshot.nodes.choose.endedAt = 2_000;
  snapshot.nodes.worker.attempts[0].startedAt = 4_000;
  snapshot.events = [
    { ...snapshot.events[0], at: 2_000 },
    { seq: 2, at: 3_000, type: 'run.paused' },
    { ...snapshot.events[1], seq: 3, at: 4_000 }
  ];
  expect(graphEdgeState(snapshot, snapshot.definition.edges[0])).toBe('selected');
  expect(graphEdgeState(snapshot, snapshot.definition.edges[1])).toBe('skipped');
  render(<WorkflowGraphRun workspaceId="ws-a" graph={snapshot} sessions={new Map([['session', { id: 'session', name: 'Actual worker', workspaceId: 'ws-a', createdAt: 1, type: 'terminal' }]])} onOpenSession={onOpenSession} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  const order = report.getByRole('list', { name: '执行顺序' });
  expect(Array.from(order.children).slice(0, 3).map(entry => entry.querySelector('time')?.dateTime)).toEqual(
    [1000, 3000, 4000].map(time => new Date(time).toISOString())
  );
  const choose = report.getByText('Choose path').closest('details')!;
  expect(within(choose).getByTitle(/耗时/)).toBeTruthy();
  expect(report.getByText('本次运行 · 已暂停')).toBeTruthy();
  expect(report.queryByText('selected-evidence', { exact: false })).toBeNull();
  await user.click(within(choose).getByText('Choose path'));
  await user.click(within(choose).getByText('步骤经过 · 1'));
  expect(within(choose).getByText('selected-evidence', { exact: false })).toBeTruthy();
  const worker = report.getByText('Execute work', { selector: 'strong' }).closest('details')!;
  await user.click(within(worker).getByText('Execute work'));
  expect(screen.getByRole('tab', { name: /Execute work/ }).getAttribute('aria-selected')).toBe('true');
  await user.click(within(worker).getByText('步骤经过 · 1'));
  expect(within(worker).getByText('worker-evidence', { exact: false })).toBeTruthy();
  expect(within(worker).queryByText('selected-evidence', { exact: false })).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  const panel = screen.getByRole('tabpanel');
  expect(screen.getByRole('tab', { name: /Execute work/ }).getAttribute('aria-controls')).toBe(panel.id);
  expect(screen.getByRole('tab', { name: /Choose path/ }).hasAttribute('aria-controls')).toBe(false);
  const card = within(panel);
  expect(card.queryByText(/actual-input/)).toBeNull();
  await user.click(card.getByText('运行输入'));
  expect(card.getByText(/actual-input/)).toBeTruthy();
  await user.click(card.getByRole('button', { name: '打开会话 Actual worker' }));
  expect(onOpenSession).toHaveBeenCalledWith('session');
});

it('omits routine node transitions from the report while keeping their timing and meaningful events', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.nodes.choose.output = { matched: true };
  snapshot.definition.edges[0].condition = { path: 'matched', equals: true };
  snapshot.events = [
    { seq: 1, at: 1_000, type: 'node.ready', nodeId: 'choose' },
    { seq: 2, at: 1_001, type: 'node.running', nodeId: 'choose' },
    { seq: 3, at: 1_002, type: 'node.succeeded', nodeId: 'choose' },
    { seq: 4, at: 2_000, type: 'node.ready', nodeId: 'worker' },
    { seq: 5, at: 2_001, type: 'node.running', nodeId: 'worker', detail: '检查了候选文件' },
    { seq: 6, at: 2_002, type: 'node.retry-requested', nodeId: 'worker' }
  ];
  render(<WorkflowGraphRun workspaceId="ws-activity" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  const choose = report.getByRole('button', { name: /Choose path/ });
  expect(choose.querySelector('time')?.dateTime).toBe(new Date(1_000).toISOString());
  await user.click(within(choose).getByText('Choose path'));
  expect(within(choose).getByText('条件满足')).toBeTruthy();
  expect(screen.getByRole('tab', { name: /Choose path/ }).getAttribute('aria-selected')).toBe('true');
  expect(report.queryByText('后续分支')).toBeNull();
  expect(report.queryByText(/^步骤经过/)).toBeNull();

  const worker = report.getByText('Execute work', { selector: 'strong' }).closest('details')!;
  await user.click(within(worker).getByText('Execute work'));
  await user.click(within(worker).getByText('步骤经过 · 2'));
  const events = within(within(worker).getByRole('list', { name: '运行事件' }));
  expect(events.getByText('检查了候选文件')).toBeTruthy();
  expect(events.getByText('重试节点')).toBeTruthy();
  expect(events.queryByText('节点就绪')).toBeNull();
});

it('keeps a scalar Worker result inline and leaves the report detail focused on the reply', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.nodes.worker.status = 'succeeded';
  snapshot.nodes.worker.output = { value: 4 };
  snapshot.events = [{ seq: 1, at: 2, type: 'node.session-associated', nodeId: 'worker' }];
  snapshot.definition.edges.push({ from: 'worker', to: 'skip' });
  render(<WorkflowGraphRun workspaceId="ws-inline-result" graph={snapshot}
    sessions={new Map([['session', { id: 'session', name: 'Worker A', workspaceId: 'ws-inline-result', createdAt: 1, type: 'terminal' }]])}
    report={{ turns: { attempt: [{ sessionId: 'session', messageId: 'answer', finished: true, reply: '已提交 `{"value":4}`。' }] } }}
    onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  const row = report.getByText('Execute work', { selector: 'strong' }).closest('details')!;
  await user.click(within(row).getByText('Execute work'));
  expect(within(row).queryByText('后续分支')).toBeNull();
  expect(within(row).queryByText(/^步骤经过/)).toBeNull();
  expect(row.querySelector('.workflow-output')).toBeNull();
  expect(within(row).queryByText('原始数据')).toBeNull();
  expect(row.querySelector('.workflow-report-excerpt')?.textContent).toBe('4');
  expect(within(row).getByText('本轮回复')).toBeTruthy();
  expect(within(row).getByRole('button', { name: '打开会话 Worker A' })).toBeTruthy();
});

it('puts readable results first and keeps structured payloads, dependency links and secondary details available', async () => {
  const user = userEvent.setup(), snapshot = graph();
  const payload = { status: 'ready', evidence: [{ file: 'README.md', rendered: true }] };
  snapshot.nodes.choose.output = payload;
  snapshot.nodes.worker.output = { text: '## Report\n\n**Ready**', evidence: payload.evidence };
  render(<WorkflowGraphRun workspaceId="ws-payload" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  await user.click(screen.getByRole('tab', { name: /Choose path/ }));
  const card = within(screen.getByRole('tabpanel', { name: '节点详情' }));
  const structured = card.getByRole('region', { name: '节点产物' });
  expect(within(structured).getByText('证据')).toBeTruthy();
  expect(within(structured).getByText('README.md')).toBeTruthy();
  expect(within(structured).getByText('是')).toBeTruthy();
  expect(structured.querySelector('pre.workflow-node-json')).toBeNull();
  expect(card.queryByText(/actual-input/)).toBeNull();
  await user.click(card.getByRole('button', { name: 'Execute work' }));
  const readable = within(card.getByRole('region', { name: '节点产物' }));
  expect(readable.getByRole('heading', { name: 'Report' })).toBeTruthy();
  expect(readable.getByText('Ready').tagName).toBe('STRONG');
  await user.click(readable.getByText('原始数据'));
  expect(card.getByRole('region', { name: '节点产物' }).querySelector('pre')?.textContent).toBe(JSON.stringify(snapshot.nodes.worker.output, null, 2));
  await user.click(card.getByRole('button', { name: 'Choose path' }));
  expect(within(card.getByRole('region', { name: '节点产物' })).getByText('README.md')).toBeTruthy();
});

it('adds a node to the execution report once it starts and keeps earlier attempts visible during a retry', () => {
  const snapshot = graph();
  snapshot.nodes = {
    choose: { id: 'choose', status: 'pending', attempts: [] },
    worker: { id: 'worker', status: 'pending', attempts: [] },
    skip: { id: 'skip', status: 'skipped', attempts: [], endedAt: 2 }
  };
  snapshot.events = [{ seq: 1, at: 2, type: 'node.skipped', nodeId: 'skip' }];
  const props = { workspaceId: 'ws-started-steps', sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} graph={snapshot} />);
  const record = within(screen.getByRole('region', { name: '执行记录' }));
  expect(screen.getByRole('tab', { name: /Execute work.*待执行/ })).toBeTruthy();
  expect(screen.getByRole('tab', { name: /Skipped work.*已跳过/ })).toBeTruthy();
  expect(record.queryByText('Choose path')).toBeNull();
  expect(record.queryByText('Execute work')).toBeNull();
  expect(record.queryByText('Skipped work')).toBeNull();
  expect(record.getByText('尚无执行记录')).toBeTruthy();

  const started = { ...snapshot.nodes.worker, status: 'running' as const, attempts: [
    { id: 'work:1', creationKey: 'work:1', startedAt: 3, status: 'running' as const }
  ] };
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, nodes: { ...snapshot.nodes, worker: started } }} />);
  const entry = record.getByRole('button', { name: /Execute work.*运行中/ });
  expect(entry.querySelector('time')?.dateTime).toBe(new Date(3).toISOString());
  expect(record.queryByText('Choose path')).toBeNull();
  expect(record.queryByText('尚无执行记录')).toBeNull();
  const retrying = { ...started, status: 'pending' as const, attempts: [{ ...started.attempts[0], status: 'failed' as const }] };
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, nodes: { ...snapshot.nodes, worker: retrying } }} />);
  expect(record.getByText('Execute work')).toBeTruthy();
});

it('locates the canvas on row activation and displays built-in results without JSON', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.definition.nodes.push({ id: 'timer', type: 'wait', name: 'Wait for final vote', config: { match: { topic: 'vote' } } });
  snapshot.nodes.choose.output = { matched: true };
  snapshot.definition.edges[0].condition = { path: 'matched', equals: true };
  snapshot.nodes.timer = { id: 'timer', status: 'succeeded', output: { timedOut: true }, attempts: [
    { id: 'one-attempt', creationKey: 'timer:1', status: 'succeeded', startedAt: 2, endedAt: 3 }
  ] };
  render(<WorkflowGraphRun workspaceId="ws-record" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  expect(report.getByText('条件满足')).toBeTruthy();
  expect(report.getByText('等待超时')).toBeTruthy();
  await user.click(report.getByText('Wait for final vote'));
  expect(screen.getByRole('tab', { name: /Wait for final vote/ }).getAttribute('aria-selected')).toBe('true');
  expect(report.queryByRole('button', { name: '在图上定位' })).toBeNull();
  expect(report.queryByText(/第 1 次尝试/)).toBeNull();
  expect(report.queryByText(/"timedOut"/)).toBeNull();
  expect(report.queryByText('原始数据')).toBeNull();
  expect(report.queryByText('Skipped work')).toBeNull();
  await user.click(report.getByText('Choose path', { selector: 'strong' }));
  const timer = report.getByRole('button', { name: /Wait for final vote/ });
  timer.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('tab', { name: /Wait for final vote/ }).getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(timer);
  expect(screen.queryByRole('tabpanel', { name: '节点详情' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Wait for final vote/ }));
  const inspector = within(screen.getByRole('tabpanel', { name: '节点详情' }));
  await user.click(inspector.getByText('原始数据'));
  expect(inspector.getByText(/"timedOut": true/)).toBeTruthy();
});

it('routes pause, resume, retry and cancellation to the actual run and reports failures', async () => {
  const user = userEvent.setup(), snapshot = graph(), onChanged = vi.fn();
  const props = { workspaceId: 'ws-a', graph: snapshot, sessions: new Map(), onOpenSession: vi.fn(), onChanged };
  const view = render(<WorkflowGraphRun {...props} />);
  await user.click(screen.getByRole('button', { name: /^运行详情/ }));
  await user.click(screen.getByRole('button', { name: '暂停运行' }));
  expect(currentApiMock().mockOf('workflow.graphControl')).toHaveBeenCalledWith('ws-a', snapshot.runId, 'pause', undefined);
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, status: 'paused' }} />);
  await user.click(screen.getByRole('button', { name: '继续运行' }));
  expect(currentApiMock().mockOf('workflow.graphControl')).toHaveBeenLastCalledWith('ws-a', snapshot.runId, 'resume', undefined);
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, status: 'failed', nodes: { ...snapshot.nodes, worker: { ...snapshot.nodes.worker, status: 'failed', attempts: [] } } }} />);
  currentApiMock().override('workflow.graphControl', () => Promise.reject(new Error('stale revision')));
  await user.click(screen.getByRole('button', { name: '重试节点' }));
  expect(currentApiMock().mockOf('workflow.graphControl')).toHaveBeenLastCalledWith('ws-a', snapshot.runId, 'retry', { nodeId: 'worker', revision: 2 });
  expect((await screen.findByRole('alert')).textContent).toContain('stale revision');
  await user.click(screen.getByRole('tab', { name: /Choose path/ }));
  expect(screen.queryByText('stale revision')).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  expect(screen.queryByText('stale revision')).toBeNull();
  view.rerender(<WorkflowGraphRun {...props} />);
  await user.click(screen.getByRole('button', { name: /^运行详情/ }));
  await user.click(screen.getByRole('button', { name: '取消运行' }));
  expect(currentApiMock().mockOf('workflow.graphControl').mock.calls.some(call => call[2] === 'cancel')).toBe(false);
  await user.click(within(screen.getByRole('dialog', { name: '取消运行' })).getByRole('button', { name: '确认' }));
  expect(currentApiMock().mockOf('workflow.graphControl')).toHaveBeenCalledWith('ws-a', snapshot.runId, 'cancel', undefined);
});

it('shows a blocked dependency and links to a retryable failed upstream node', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.status = 'blocked';
  snapshot.nodes.choose = { id: 'choose', status: 'failed', attempts: [] };
  snapshot.nodes.worker = { id: 'worker', status: 'blocked', error: 'Dependency delivery condition cannot be satisfied', errorCode: 'dependency_unsatisfied', attempts: [] };
  render(<WorkflowGraphRun workspaceId="ws-blocked" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  await user.click(screen.getByRole('button', { name: /^运行详情 已阻塞/ }));
  expect(screen.queryByRole('button', { name: '暂停运行' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '查看阻塞节点' }));
  const card = within(screen.getByRole('tabpanel'));
  expect(card.queryByText(snapshot.nodes.worker.error!)).toBeNull();
  await user.click(card.getByRole('button', { name: '查看失败节点 Choose path' }));
  await user.click(card.getByRole('button', { name: '重试节点' }));
  expect(currentApiMock().mockOf('workflow.graphControl')).toHaveBeenLastCalledWith('ws-blocked', snapshot.runId, 'retry', { nodeId: 'choose', revision: 2 });
});

it('bounds the mounted timeline and keeps older events accessible', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.events = Array.from({ length: 205 }, (_, index) => ({ seq: index + 1, at: index + 1, type: 'node.running', nodeId: 'choose', detail: `event ${index + 1}` }));
  render(<WorkflowGraphRun workspaceId="ws-timeline" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  await user.click(report.getByText('Choose path'));
  await user.click(report.getByText('步骤经过 · 205'));
  const list = within(screen.getByRole('list', { name: '运行事件' }));
  expect(list.getAllByRole('listitem')).toHaveLength(5);
  expect(list.getByText('event 205')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '上一页运行事件' }));
  expect(list.getAllByRole('listitem')).toHaveLength(100);
  expect(list.getByText('event 101')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '上一页运行事件' }));
  expect(list.getByText('event 1')).toBeTruthy();
  expect(list.queryByText('event 205')).toBeNull();
});

it('keeps an open step event page in place when newer events fill another page', () => {
  const snapshot = graph();
  const events = Array.from({ length: 101 }, (_, index) => ({ seq: index + 1, at: index + 1, type: 'node.running', nodeId: 'choose', detail: `event ${index + 1}` }));
  const props = { workspaceId: 'ws-live-events', sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} graph={{ ...snapshot, events: events.slice(0, 100) }} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  fireEvent.click(report.getByText('Choose path'));
  fireEvent.click(report.getByText('步骤经过 · 100'));
  const timeline = screen.getByRole('list', { name: '运行事件' });
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, events }} />);
  expect(within(timeline).getByText('event 100')).toBeTruthy();
  expect(within(timeline).queryByText('event 101')).toBeNull();
  expect(screen.getByRole('button', { name: '下一页运行事件' }).hasAttribute('disabled')).toBe(false);
});

it('keeps run-wide history accessible when it exceeds the inline event limit', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.events = Array.from({ length: 103 }, (_, index) => ({
    seq: index + 1, at: index + 1, type: 'run.paused', detail: `pause ${index + 1}`
  }));
  render(<WorkflowGraphRun workspaceId="ws-long-run" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  expect(report.getByText('pause 103')).toBeTruthy();
  expect(report.queryByText('pause 1')).toBeNull();
  await user.click(report.getByText('更早的运行事件 · 3'));
  expect(within(report.getByRole('list', { name: '运行事件' })).getByText('pause 1')).toBeTruthy();
});

it('does not offer manual run definition revision, including while paused', async () => {
  const user = userEvent.setup();
  const snapshot = graph();
  render(<WorkflowGraphRun workspaceId="ws-a" graph={{ ...snapshot, status: 'paused' }} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  await user.click(screen.getByRole('button', { name: /^运行详情/ }));
  expect(screen.queryByRole('button', { name: '调整运行计划' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '运行图定义 JSON' })).toBeNull();
  expect(screen.getByRole('button', { name: '继续运行' })).toBeTruthy();
});

it('reveals run metadata from the map toolbar and returns keyboard focus when dismissed', async () => {
  const user = userEvent.setup(), snapshot = graph();
  render(<KeybindingProvider><WorkflowGraphRun workspaceId="ws-overview" graph={snapshot} sessions={new Map()}
    report={{ turns: {}, preview: { text: 'Report result' } }} onOpenSession={() => {}} onChanged={() => {}} /></KeybindingProvider>);
  const map = screen.getByRole('region', { name: '执行地图' });
  const trigger = within(map).getByRole('button', { name: /^运行详情 运行中/ });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(snapshot.runId)).toBeNull();
  expect(screen.queryByText('Report result', { exact: false })).toBeNull();
  const matches = trigger.matches.bind(trigger);
  vi.spyOn(trigger, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
  trigger.focus();
  await user.keyboard('{Enter}');
  const card = screen.getByRole('dialog', { name: '运行详情' });
  expect(card.classList.contains('mp-panel-top')).toBe(true);
  const overview = within(card);
  expect(overview.getByText(snapshot.runId)).toBeTruthy();
  expect(overview.getByText('Report result', { exact: false })).toBeTruthy();
  expect(overview.getByText('已完成 1 / 当前已知 3')).toBeTruthy();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(overview.getByRole('button', { name: '关闭' }));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '运行详情' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('reads command results inline and keeps diagnostics available without empty output rows', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.definition.nodes = [
    { id: 'sum', type: 'command', name: '计算 4 + 6', config: { command: 'calculate' } },
    { id: 'verify', type: 'command', name: '检查结果', config: { command: 'verify' } }
  ];
  snapshot.definition.edges = [];
  snapshot.nodes = {
    sum: { id: 'sum', status: 'succeeded', attempts: [], output: { code: 0, stdout: '10\n', stderr: '' } },
    verify: { id: 'verify', status: 'succeeded', attempts: [], output: { code: 2, stdout: 'line 1\nline 2\n', stderr: 'item missing\n' } }
  };
  render(<WorkflowGraphRun workspaceId="ws-command" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const report = within(screen.getByRole('region', { name: '执行记录' }));
  const sum = report.getByText('计算 4 + 6').closest('details')!;
  expect(sum.querySelector('summary')?.textContent).toContain('10');
  expect(sum.textContent).not.toContain('退出码');
  await user.click(within(sum).getByText('计算 4 + 6'));
  expect(screen.getByRole('tab', { name: /计算 4 \+ 6/ }).getAttribute('aria-selected')).toBe('true');
  expect(sum.querySelector('pre')?.textContent).toBe('10');
  expect(within(sum).queryByText('标准错误')).toBeNull();
  expect(within(sum).queryByText('标准输出')).toBeNull();
  expect(within(sum).queryByText('退出码')).toBeNull();
  await user.click(within(sum).getByText('命令详情'));
  expect(within(sum).getByText('退出码')).toBeTruthy();
  expect(within(sum).getByText('0')).toBeTruthy();
  expect(within(sum).queryByText('原始数据')).toBeNull();
  expect(within(sum).queryByText(/"stdout"/)).toBeNull();

  const failed = report.getByText('检查结果').closest('details')!;
  expect(failed.querySelector('summary')?.textContent).toContain('退出码 2 · item missing');
  await user.click(within(failed).getByText('检查结果'));
  expect([...failed.querySelectorAll('pre')].map(pre => pre.textContent)).toEqual(['line 1\nline 2', 'item missing']);
  expect(within(failed).getByText('标准错误')).toBeTruthy();
});

it('collapses large native groups with summaries and removes their member focus targets', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.definition.nodes = Array.from({ length: 5 }, (_, i) => ({ id: `member${i}`, type: 'agent', name: `Member ${i}`, task: 'Task', isolate: false, groupId: 'Team' }));
  snapshot.definition.edges = [];
  snapshot.nodes = Object.fromEntries(snapshot.definition.nodes.map(node => [node.id, { id: node.id, status: 'pending', attempts: [] }]));
  snapshot.nodes.member0.status = 'succeeded';
  snapshot.nodes.member4.status = 'failed';
  render(<WorkflowGraphRun workspaceId="ws-a" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  expect(screen.getAllByRole('tab')).toHaveLength(1);
  expect(screen.getByRole('tab').getAttribute('data-status')).toBe('failed');
  const group = screen.getByRole('button', { name: /Team · 5/ });
  expect(group.getAttribute('aria-expanded')).toBe('false');
  await user.click(group);
  expect(screen.getAllByRole('tab')).toHaveLength(5);
  expect(group.getAttribute('aria-expanded')).toBe('true');
});

it('bounds large graph DOM and locates a new dynamic node without stealing focus', async () => {
  const user = userEvent.setup(), snapshot = graph();
  snapshot.definition.nodes = Array.from({ length: 90 }, (_, i) => ({ id: `n${i}`, type: 'agent', name: `Node ${i}`, task: 'Task', isolate: false }));
  snapshot.definition.edges = [];
  snapshot.definition.budget.maxNodes = 100;
  snapshot.nodes = Object.fromEntries(snapshot.definition.nodes.map(node => [node.id, { id: node.id, status: 'pending', attempts: [] }]));
  const props = { workspaceId: 'ws-a', graph: snapshot, sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} />);
  expect(screen.getAllByRole('tab')).toHaveLength(80);
  await user.click(screen.getByRole('button', { name: '全图概览' }));
  const overview = screen.getByRole('img', { name: '全图概览' });
  expect(overview.querySelectorAll('rect')).toHaveLength(90);
  await user.click(screen.getByRole('button', { name: '返回节点视图' }));
  expect(screen.getAllByRole('tab')).toHaveLength(80);
  await user.click(screen.getByRole('button', { name: '下一组节点' }));
  expect(screen.getAllByRole('tab')).toHaveLength(10);
  const next = structuredClone(snapshot);
  next.definition.nodes.push({ id: 'new', name: 'Dynamic new', type: 'agent', task: 'Task', isolate: false });
  next.nodes.new = { id: 'new', status: 'pending', attempts: [], expansionDepth: 1 };
  view.rerender(<WorkflowGraphRun {...props} graph={next} />);
  const locator = screen.getByRole('button', { name: /定位新增/ });
  await user.click(locator);
  expect(screen.getByRole('tab', { name: /Dynamic new/ }).getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(locator);
  expect(screen.getAllByRole('tab').length).toBeLessThanOrEqual(80);
});

it('starts with the execution record expanded, centers the selected node at 100%, and keeps the view on return', async () => {
  const user = userEvent.setup(), snapshot = graph();
  const props = { workspaceId: 'ws-centered-run', graph: snapshot, sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} />);
  const collapse = screen.getByRole('button', { name: '还原执行记录' });
  await user.click(collapse);
  await user.click(screen.getByRole('button', { name: '展开执行记录' }));
  expect(screen.getByText('100%', { exact: true })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '放大' })).toBeNull();
  const node = screen.getByRole('tab', { name: /Execute work/ });
  Object.defineProperties(node, {
    offsetLeft: { value: 272 }, offsetTop: { value: 28 }, offsetWidth: { value: 204 }, offsetHeight: { value: 88 }
  });
  const viewport = node.closest<HTMLElement>('.workflow-graph-viewport')!;
  const entry = within(screen.getByRole('region', { name: '执行记录' })).getByText('Execute work');
  await user.click(entry);
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([374, 72]);
  expect(document.activeElement).toBe(entry.closest('summary') ?? entry.closest('button'));
  viewport.scrollLeft = 25;
  await user.click(node);
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([374, 72]);
  fireEvent.scroll(viewport);
  view.unmount();
  render(<WorkflowGraphRun {...props} />);
  const restored = screen.getByRole('tab', { name: /Execute work/ });
  expect(restored.getAttribute('aria-selected')).toBe('true');
  expect(restored.closest('.workflow-graph-viewport')?.scrollLeft).toBe(374);
  const previous = graphLayout(snapshot);
  snapshot.definition.nodes.push({ id: 'new', type: 'agent', name: 'New task', isolate: false, task: 'Task' });
  snapshot.definition.edges.push({ from: 'choose', to: 'new' });
  expect(graphLayout(snapshot).slice(0, 3)).toEqual(previous);
});

it('uses live geometry for directional navigation and preserves native scrolling at a boundary', () => {
  const snapshot = graph();
  render(<WorkflowGraphRun workspaceId="ws-a" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  const first = screen.getByRole('tab', { name: /Choose path/ }), next = screen.getByRole('tab', { name: /Execute work/ });
  first.getBoundingClientRect = () => ({ left: 24, right: 228, top: 28, bottom: 116, width: 204, height: 88 } as DOMRect);
  next.getBoundingClientRect = () => ({ left: 272, right: 476, top: 28, bottom: 116, width: 204, height: 88 } as DOMRect);
  const viewport = next.closest('.workflow-graph-viewport') as HTMLElement;
  Object.defineProperties(next, { offsetLeft: { value: 272 }, offsetWidth: { value: 204 } });
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(next);
  expect(viewport.scrollLeft).toBe(374);
  expect(screen.queryByRole('tabpanel')).toBeNull();
  fireEvent.click(next, { detail: 0 });
  expect(screen.getByRole('tabpanel')).toBeTruthy();
  const boundary = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  next.dispatchEvent(boundary);
  expect(boundary.defaultPrevented).toBe(false);
});

it('shows actual trigger metadata and jumps directly from the toolbar to the failed step', async () => {
  const snapshot = graph();
  snapshot.status = 'blocked';
  snapshot.nodes.worker = { id: 'worker', status: 'failed', attempts: [] };
  render(<WorkflowGraphRun workspaceId="ws-trigger" graph={snapshot} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}}
    run={{ runId: snapshot.runId, name: 'daily', trigger: 'schedule', status: 'running', startedAt: 1, updatedAt: 2, delegates: '', activeMinutes: 0, log: [] }} />);
  expect(screen.getByText('定时触发')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '定位当前步骤' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '定位失败节点' }));
  expect(screen.getByRole('tab', { selected: true }).textContent).toContain('Execute work');
  expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: '重试节点' })).toBeTruthy();
});
