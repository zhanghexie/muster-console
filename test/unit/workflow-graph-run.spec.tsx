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

it('shows actual conditional edges, filters events, selects nodes and opens the scoped Worker', async () => {
  const user = userEvent.setup(), snapshot = graph(), onOpenSession = vi.fn();
  expect(graphEdgeState(snapshot, snapshot.definition.edges[0])).toBe('selected');
  expect(graphEdgeState(snapshot, snapshot.definition.edges[1])).toBe('skipped');
  render(<WorkflowGraphRun workspaceId="ws-a" graph={snapshot} sessions={new Map([['session', { id: 'session', name: 'Actual worker', workspaceId: 'ws-a', createdAt: 1, type: 'terminal' }]])} onOpenSession={onOpenSession} onChanged={() => {}} />);
  expect(screen.getByText('selected-evidence')).toBeTruthy();
  expect(screen.getByText('worker-evidence')).toBeTruthy();
  const filter = screen.getByRole('button', { name: '仅选中节点', pressed: false });
  await user.click(filter);
  expect(filter.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByText('worker-evidence')).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  expect(screen.queryByText('selected-evidence')).toBeNull();
  expect(screen.getByText('worker-evidence')).toBeTruthy();
  const panel = screen.getByRole('tabpanel');
  expect(screen.getByRole('tab', { name: /Execute work/ }).getAttribute('aria-controls')).toBe(panel.id);
  expect(screen.getByRole('tab', { name: /Choose path/ }).hasAttribute('aria-controls')).toBe(false);
  const card = within(panel);
  expect(card.queryByText(/actual-input/)).toBeNull();
  await user.click(card.getByText('运行输入'));
  expect(card.getByText(/actual-input/)).toBeTruthy();
  await user.click(card.getByRole('button', { name: '打开会话 Actual worker' }));
  expect(onOpenSession).toHaveBeenCalledWith('session');
  await user.click(filter);
  expect(filter.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByText('selected-evidence')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /branch-selected/ }));
  expect(screen.getByRole('tab', { name: /Choose path/ }).getAttribute('aria-selected')).toBe('true');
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
  expect(structured.querySelector('pre.workflow-node-json')?.textContent).toBe(JSON.stringify(payload, null, 2));
  expect(card.queryByText(/actual-input/)).toBeNull();
  await user.click(card.getByRole('button', { name: 'Execute work' }));
  const readable = within(card.getByRole('region', { name: '节点产物' }));
  expect(readable.getByRole('heading', { name: 'Report' })).toBeTruthy();
  expect(readable.getByText('Ready').tagName).toBe('STRONG');
  await user.click(readable.getByText('原始数据'));
  expect(card.getByRole('region', { name: '节点产物' }).querySelector('pre')?.textContent).toBe(JSON.stringify(snapshot.nodes.worker.output, null, 2));
  await user.click(card.getByRole('button', { name: 'Choose path' }));
  expect(card.getByRole('region', { name: '节点产物' }).querySelector('pre')?.textContent).toBe(JSON.stringify(payload, null, 2));
});

it('routes pause, resume, retry and cancellation to the actual run and reports failures', async () => {
  const user = userEvent.setup(), snapshot = graph(), onChanged = vi.fn();
  const props = { workspaceId: 'ws-a', graph: snapshot, sessions: new Map(), onOpenSession: vi.fn(), onChanged };
  const view = render(<WorkflowGraphRun {...props} />);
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

it('keeps a scrolled timeline page in place when newer events fill another page', () => {
  const snapshot = graph();
  const events = Array.from({ length: 101 }, (_, index) => ({ seq: index + 1, at: index + 1, type: 'node.running', nodeId: 'choose', detail: `event ${index + 1}` }));
  const props = { workspaceId: 'ws-live-events', sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} graph={{ ...snapshot, events: events.slice(0, 100) }} />);
  const timeline = screen.getByRole('list', { name: '运行事件' });
  fireEvent.scroll(timeline, { target: { scrollTop: 500 } });
  view.rerender(<WorkflowGraphRun {...props} graph={{ ...snapshot, events }} />);
  expect(timeline.scrollTop).toBe(500);
  expect(within(timeline).getByText('event 100')).toBeTruthy();
  expect(within(timeline).queryByText('event 101')).toBeNull();
  expect(screen.getByRole('button', { name: '下一页运行事件' }).hasAttribute('disabled')).toBe(false);
});

it('does not offer manual run definition revision, including while paused', () => {
  const snapshot = graph();
  render(<WorkflowGraphRun workspaceId="ws-a" graph={{ ...snapshot, status: 'paused' }} sessions={new Map()} onOpenSession={() => {}} onChanged={() => {}} />);
  expect(screen.queryByRole('button', { name: '调整运行计划' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '运行图定义 JSON' })).toBeNull();
  expect(screen.getByRole('button', { name: '继续运行' })).toBeTruthy();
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

it('keeps the selected node and zoom on Worker return, and never moves existing siblings when a branch is appended', async () => {
  const user = userEvent.setup(), snapshot = graph();
  const props = { workspaceId: 'ws-a', graph: snapshot, sessions: new Map(), onOpenSession: vi.fn(), onChanged: vi.fn() };
  const view = render(<WorkflowGraphRun {...props} />);
  await user.click(screen.getByRole('tab', { name: /Execute work/ }));
  await user.click(screen.getByRole('button', { name: '放大' }));
  view.unmount();
  render(<WorkflowGraphRun {...props} />);
  expect(screen.getByRole('tab', { name: /Execute work/ }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('button', { name: '重置缩放' }).textContent).toContain('110%');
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
  next.scrollIntoView = () => { viewport.scrollLeft = 200; };
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(next);
  expect(viewport.scrollLeft).toBe(200);
  expect(screen.queryByRole('tabpanel')).toBeNull();
  fireEvent.click(next, { detail: 0 });
  expect(screen.getByRole('tabpanel')).toBeTruthy();
  const boundary = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  next.dispatchEvent(boundary);
  expect(boundary.defaultPrevented).toBe(false);
});
