import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAgentSessionSurface } from '../../src/renderer/src/chatSurface/agentSessionSurface';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { setSessionMessageJump } from '../../src/renderer/src/chatSurface/sessionMessageJump';
import { dismissTip, getTipSnapshot } from '../../src/renderer/src/tips';
import { resolveChatHistoryWindow } from '../../src/shared/chatHistory';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { GlobalBoard } from '../../src/renderer/src/panels/GlobalBoard';
import { emptyFreeViewLayout, type FreeEdge } from '../../src/renderer/src/panels/freeViewGeom';
import { getFreeViewLayout, setBoardFilterWorkspaceIds, setFreeViewLayout } from '../../src/renderer/src/panels/freeViewStore';
import { StoreProvider } from '../../src/renderer/src/store';
import type { SessionMeta } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';

const start = new Date(2025, 11, 31, 23, 59, 42).getTime();
const next = new Date(2026, 0, 1, 0, 5, 7).getTime();
const session = (id: string, name: string, createdAt: number): SessionMeta => ({
  id, name, createdAt, lastUsedAt: next + 600_000, type: 'terminal', launchKind: 'agent',
  runtime: 'pi', status: 'running', lifecycle: 'idle', workspaceId: 'project'
});
const sessions: SessionMeta[] = [
  session('root', '原始方案', start - 3600_000),
  { ...session('a', '第一版', start), forkOrigin: { sessionId: 'root', messageId: 'first-cut' } },
  { ...session('b', '第二版', next), forkOrigin: { sessionId: 'root', messageId: 'second-cut' } },
  { ...session('c', '第三版', next + 4000), forkOrigin: { sessionId: 'root', messageId: 'third-cut' } },
  session('d', '交接任务', next + 6000)
];
const edges: FreeEdge[] = [
  { id: 'third', from: 'root', to: 'c', kind: 'fork', fromPort: 'e', toPort: 'w' },
  { id: 'handoff', from: 'root', to: 'd', kind: 'handover' },
  { id: 'first', from: 'root', to: 'a', kind: 'fork', fromPort: 'e', toPort: 'w', label: '保留方案' },
  { id: 'reference', from: 'd', to: 'b' },
  { id: 'second', from: 'root', to: 'b', kind: 'fork', fromPort: 'e', toPort: 'w' }
];

async function board(rows = sessions) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const list = { workspaces: [{ id: 'project', name: 'Project', path: '/project' }], activeWorkspaceId: 'project' };
  currentApiMock().override('workspaces.list', async () => list);
  currentApiMock().override('config.get', async () => ({ ...list, locale: 'zh-CN' }));
  currentApiMock().override('sessions.list', async () => ({ sessions: rows, activeId: 'b' }));
  setFreeViewLayout({
    ...emptyFreeViewLayout(), edges, zoom: 1, pan: { x: 70, y: 90 },
    nodes: { root: { x: 0, y: 0 }, a: { x: 312, y: 0 }, b: { x: 312, y: 170 },
      c: { x: 312, y: 340 }, d: { x: 312, y: 510 } }
  });
  render(<StoreProvider><KeybindingProvider>
    <GlobalBoard open onOpen={vi.fn()} onClose={vi.fn()} />
  </KeybindingProvider></StoreProvider>);
  fireEvent.click(await screen.findByRole('tab', { name: '自由' }));
  await screen.findByText('第一版', { selector: '.fc-node .board-card-name' });
  const viewport = document.querySelector<HTMLElement>('.fc-viewport')!;
  viewport.setPointerCapture = vi.fn();
  return { viewport };
}

afterEach(() => {
  dismissTip();
  setSessionMessageJump(null);
  vi.unstubAllGlobals();
});

function History({ id = 'root', visible = true }: { id?: string; visible?: boolean }) {
  const surface = useAgentSessionSurface({ sessionId: id, visible, runtimeId: 'pi' });
  return <ChatSurfaceView surface={surface} findEnabled={false} interactionActive={visible} />;
}

function histories(ids: Record<string, string[]>) {
  const range = currentApiMock().mockOf('agentSession.historyRange');
  range.mockImplementation(async (id: string, before?: number, limit?: number, target?: string) => {
    const rows = (ids[id] ?? []).map((mid, i) => ({
      id: mid, role: 'assistant', ts: i + 1, parts: [{ kind: 'text', text: mid }]
    }));
    const { start, end } = resolveChatHistoryWindow(rows, before, limit, target);
    return { messages: rows.slice(start, end), mode: 'auto', busy: false, before: start,
      total: rows.length, hasEarlier: start > 0 };
  });
  return range;
}

async function expectMessage(id: string) {
  await waitFor(() => expect(document.activeElement?.getAttribute('data-mid')).toBe(id));
  expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
}

function branch(id: string) {
  return document.querySelector<SVGGElement>(`.fc-fork-event[data-fc-edge="${id}"]`)!;
}

it('同一来源的 Fork 在连线层共用横向主线，时间和圆点直接随分支显示，无独立面板', async () => {
  const { viewport } = await board();
  expect(viewport.querySelector('.fc-fork-toggle, .fc-fork-chip')).toBeNull();
  expect(viewport.querySelectorAll('svg .fc-fork-rail')).toHaveLength(1);
  expect(viewport.querySelectorAll('svg .fc-fork-event')).toHaveLength(3);
  expect(viewport.querySelector('.fc-fork-rail[stroke], .fc-fork-event[color]')).toBeNull();
  expect(branch('first').querySelector('.fc-fork-time')?.textContent).toBe('23:59');
  expect(branch('first').getAttribute('aria-label')).toContain('2025年12月31日 23:59:42');
  expect(branch('second').querySelector('.fc-fork-time')?.textContent).toBe('00:05:07');
  expect(branch('third').querySelector('.fc-fork-time')?.textContent).toBe('00:05:11');
  expect(branch('second').getAttribute('aria-label')).toContain('原始方案 → 第二版');
  expect(branch('second').getAttribute('aria-label')).toContain('2026年1月1日');
  expect(branch('second').querySelector('.fc-fork-date')).toBeTruthy();
  expect(branch('handoff')).toBeNull();
  expect(branch('reference')).toBeNull();
  expect(viewport.querySelector('.fc-edge-chip.is-kind')?.textContent).toBe('交接');
  expect(screen.getByText('保留方案')).toBeTruthy();
});

it('手动颠倒目标卡片位置时，主线上的点仍从左到右依时间排序，各支线连接自己的会话', async () => {
  await board();
  const before = getFreeViewLayout();
  const originalPath = branch('first')?.querySelector('.fc-edge')?.getAttribute('d');
  const nodes = { ...before.nodes, a: before.nodes.c, c: before.nodes.a };
  act(() => setFreeViewLayout({ ...before, nodes }));
  const dots = ['first', 'second', 'third'].map(id => branch(id).querySelector('circle.fc-fork-dot')!);
  expect(new Set(dots.map(d => d.getAttribute('cy'))).size).toBe(1);
  const x = dots.map(d => Number(d.getAttribute('cx')));
  expect(x[0]).toBeLessThan(x[1]);
  expect(x[1]).toBeLessThan(x[2]);
  expect(branch('first').querySelector('.fc-edge')?.getAttribute('d')).not.toBe(originalPath);
  expect(branch('first').querySelector('.fc-arrow')?.getAttribute('transform')).toContain('translate(312 375)');
  expect(branch('third').querySelector('.fc-arrow')?.getAttribute('transform')).toContain('translate(312 35)');
  expect(getFreeViewLayout().nodes).toEqual(nodes);
});

it('无论边的保存顺序如何，点击优先命中分叉点，其次是主线，最后是贴近主线的弧线热区', async () => {
  const { viewport } = await board();
  const ordered = ['first', 'second', 'third'].map(id => edges.find(e => e.id === id)!);
  for (const order of [ordered, [...ordered].reverse()]) {
    act(() => setFreeViewLayout({ ...getFreeViewLayout(), edges: order }));
    const firstDot = viewport.querySelector('.fc-fork-dot')!;
    const firstLead = viewport.querySelector('.fc-fork-lead')!;
    expect(firstLead).toBeTruthy();
    for (const edge of order) {
      const target = viewport.querySelector(`path.fc-edge-hit[data-fc-edge="${edge.id}"]`)!;
      const lead = viewport.querySelector(`.fc-fork-lead[data-fc-edge="${edge.id}"]`)!;
      expect(target.compareDocumentPosition(firstLead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(lead.compareDocumentPosition(firstDot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(lead.getAttribute('d')).toMatch(/^M [^C]+ L /);
      expect(target.getAttribute('d')).toContain(branch(edge.id).querySelector('.fc-edge')!.getAttribute('d'));
    }
  }
  const hit = viewport.querySelector('path.fc-edge-hit[data-fc-edge="second"]')!;
  fireEvent.pointerEnter(hit);
  expect(branch('second').classList.contains('is-hovered')).toBe(true);
  fireEvent.pointerLeave(hit);
  expect(branch('second').classList.contains('is-hovered')).toBe(false);
  fireEvent.pointerDown(hit, { button: 0, pointerId: 1 });
  expect(branch('second').classList.contains('is-selected')).toBe(true);
  fireEvent.pointerDown(viewport.querySelector('.fc-fork-lead[data-fc-edge="third"]')!, { button: 0, pointerId: 2 });
  expect(branch('third').classList.contains('is-selected')).toBe(true);
  fireEvent.click(branch('first').querySelector('.fc-fork-dot')!);
  await waitFor(() => expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root'));
  expect(viewport.querySelector('.fc-node.is-selected')).toBeNull();
});

it('点击分叉圆点打开原会话，等聊天挂载后按实际截点补旧页，不移动或选中画布卡片', async () => {
  const { viewport } = await board();
  const layout = getFreeViewLayout();
  const range = histories({ root: ['first-cut', 'second-cut', 'third-cut', ...Array.from({ length: 180 }, (_, i) => 'after-' + i)] });
  const jump = screen.getByRole('button', { name: '回到「原始方案」中分叉出「第二版」的消息' });
  const dot = jump.querySelector('.fc-fork-dot')!;
  fireEvent.pointerDown(dot, { button: 0, pointerId: 1 });
  expect(viewport.setPointerCapture).not.toHaveBeenCalled();
  fireEvent.click(dot);
  await waitFor(() => expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root'));
  expect(range).not.toHaveBeenCalled();
  expect(getFreeViewLayout()).toEqual(layout);
  expect(viewport.querySelector('.fc-node.is-selected')).toBeNull();
  fireEvent.doubleClick(dot);
  expect(viewport.querySelector('.fc-edge-label-input')).toBeNull();
  render(<StoreProvider><History /></StoreProvider>);
  await expectMessage('second-cut');
  expect(range).toHaveBeenCalledWith('root', undefined, 120, 'second-cut');
  expect(range.mock.calls.every(([id]) => id === 'root')).toBe(true);
  expect(currentApiMock().mockOf('agentSession.getHistory')).not.toHaveBeenCalled();
  const focused = document.activeElement as HTMLElement;
  act(() => focused.blur());
  expect(focused.hasAttribute('tabindex')).toBe(false);
});

it('同一原会话的多个分支可用 Enter、空格或点击热区分别跳回各自的消息', async () => {
  const { viewport } = await board();
  histories({ root: ['first-cut', 'second-cut', 'third-cut', 'after'] });
  render(<StoreProvider><History /></StoreProvider>);
  await screen.findByText('after');
  const first = branch('first').querySelector('.fc-fork-jump')!;
  const third = branch('third').querySelector('.fc-fork-jump')!;
  expect(Array.from(viewport.querySelectorAll('.fc-fork-jump'), el => el.closest('[data-fc-edge]')?.getAttribute('data-fc-edge')))
    .toEqual(['first', 'second', 'third']);
  fireEvent.keyDown(first, { key: 'Enter', code: 'Enter' });
  await expectMessage('first-cut');
  fireEvent.keyDown(third, { key: ' ', code: 'Space' });
  expect(viewport.classList.contains('is-space')).toBe(false);
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledTimes(1);
  fireEvent.keyUp(third, { key: ' ', code: 'Space' });
  await expectMessage('third-cut');
  fireEvent.click(first.querySelector('.fc-fork-hit')!);
  await expectMessage('first-cut');
  expect(currentApiMock().mockOf('sessions.select').mock.calls).toEqual([['root'], ['root'], ['root']]);
});

it('旧版连线在两端都续聊后按共享前缀的末条 ID 跳转，只按需读取单条范围', async () => {
  await board(sessions.map(row => row.id === 'b' ? { ...row, forkOrigin: undefined } : row));
  const common = ['earlier', 'fork-here'];
  const range = histories({ root: [...common, 'next', 'latest'], b: [...common, 'child', 'child-next', 'child-end'] });
  expect(range).not.toHaveBeenCalled();
  fireEvent.click(branch('second').querySelector('.fc-fork-dot')!);
  await waitFor(() => expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root'));
  expect(range.mock.calls.length).toBeGreaterThan(1);
  expect(range.mock.calls.every(([, , limit]) => limit === 1)).toBe(true);
  render(<StoreProvider><History /></StoreProvider>);
  await expectMessage('fork-here');
});

it('嵌套 Fork 只定位直接来源，即使更早的会话里也有相同消息 ID', async () => {
  await board(sessions.map(row => row.id === 'b' ? { ...row, forkOrigin: { sessionId: 'a', messageId: 'shared' } } : row));
  act(() => setFreeViewLayout({ ...getFreeViewLayout(), edges: edges.map(edge => edge.id === 'second' ? { ...edge, from: 'a' } : edge) }));
  histories({ root: ['shared', 'other'], a: ['shared', 'later'] });
  render(<StoreProvider><History /><History id="a" /></StoreProvider>);
  fireEvent.click(branch('second').querySelector('.fc-fork-dot')!);
  await expectMessage('shared');
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('a');
  expect(document.activeElement?.closest('.chat-list')?.textContent).toContain('later');
});

it('原消息已清空时提示历史缺失，不按时间或子会话里的同名消息误跳', async () => {
  await board();
  const range = histories({ root: ['new-message'], b: ['second-cut'] });
  render(<StoreProvider><History /></StoreProvider>);
  await screen.findByText('new-message');
  fireEvent.click(branch('second').querySelector('.fc-fork-hit')!);
  await waitFor(() => expect(getTipSnapshot()?.text).toBe('无法打开这条历史消息'));
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root');
  expect(range.mock.calls.every(([id]) => id === 'root')).toBe(true);
  expect(document.activeElement?.hasAttribute('data-mid')).toBe(false);
});

it.each(['pi', 'claude-code'])('没有可用消息的 %s 分叉仍打开原会话并给出提示', async runtime => {
  await board(sessions.map(row => ({ ...row, runtime, forkOrigin: undefined })));
  const range = histories({ root: ['after'], a: ['other'] });
  fireEvent.click(branch('first').querySelector('.fc-fork-hit')!);
  await waitFor(() => expect(getTipSnapshot()?.text).toBe('已打开原会话，找不到对应的分叉消息'));
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root');
  if (runtime === 'claude-code') expect(range).not.toHaveBeenCalled();
});

it('旧记录读取失败时仍打开原会话并说明原因', async () => {
  await board(sessions.map(row => row.id === 'b' ? { ...row, forkOrigin: undefined } : row));
  currentApiMock().override('agentSession.historyRange', async () => { throw new Error('history unavailable'); });
  fireEvent.click(branch('second').querySelector('.fc-fork-hit')!);
  await waitFor(() => expect(getTipSnapshot()?.text).toBe('已打开原会话，分叉记录读取失败：history unavailable'));
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('root');
});

it('旧记录查询未完成时再点其他分支，只响应最后一次点击', async () => {
  await board(sessions.map(row => row.id === 'b' ? { ...row, forkOrigin: undefined } : row));
  let finish!: () => void;
  const loading = new Promise<void>(resolve => { finish = resolve; });
  currentApiMock().override('agentSession.historyRange', async () => {
    await loading;
    return { messages: [{ id: 'old' }], before: 0, total: 1 };
  });
  fireEvent.click(branch('second').querySelector('.fc-fork-hit')!);
  fireEvent.click(branch('first').querySelector('.fc-fork-hit')!);
  await act(async () => finish());
  expect(currentApiMock().mockOf('sessions.select').mock.calls).toEqual([['root']]);
  histories({ root: ['first-cut', 'old'] });
  render(<StoreProvider><History /></StoreProvider>);
  await expectMessage('first-cut');
});

it('点击时间只选择对应边，双击保留标签编辑，Delete 只删选中边', async () => {
  const { viewport } = await board();
  const layout = getFreeViewLayout();
  const time = branch('second').querySelector('.fc-fork-time')!;
  fireEvent.pointerDown(time, { button: 0, pointerId: 1 });
  expect(branch('second').classList.contains('is-selected')).toBe(true);
  expect(getFreeViewLayout()).toEqual(layout);
  const stamp = branch('first').querySelector('.fc-fork-time')!;
  fireEvent.pointerDown(stamp, { button: 0, pointerId: 2 });
  expect(branch('first').classList.contains('is-selected')).toBe(true);
  expect(branch('second').classList.contains('is-selected')).toBe(false);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  try {
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => stamp });
    fireEvent.doubleClick(stamp);
  } finally {
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
  const input = screen.getByRole('textbox', { name: '连线标签' });
  fireEvent.change(input, { target: { value: '验证分支' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByText('验证分支')).toBeTruthy();
  expect(branch('first').querySelector('.fc-fork-time')?.textContent).toBe('23:59');
  fireEvent.keyDown(document.body, { key: 'Delete' });
  expect(getFreeViewLayout().edges).toEqual(edges.filter(edge => edge.id !== 'first'));
  expect(viewport.querySelectorAll('[data-cnode]')).toHaveLength(sessions.length);
  expect(currentApiMock().mockOf('sessions.select')).not.toHaveBeenCalled();
});

it('缺失创建时间时不伪造日期，过滤后不残留主线，恢复时不改布局', async () => {
  const { viewport } = await board(sessions.map(row => row.id === 'a' ? { ...row, createdAt: 9e15 } : row));
  expect(branch('first').getAttribute('aria-label')).toContain('时间未知');
  expect(branch('first').querySelector('.fc-fork-time')?.textContent).toBe('fork');
  act(() => setBoardFilterWorkspaceIds(['another-project']));
  expect(viewport.querySelector('.fc-fork-event, .fc-fork-rail')).toBeNull();
  expect(getFreeViewLayout().edges).toEqual(edges);
  act(() => setBoardFilterWorkspaceIds(null));
  expect(viewport.querySelectorAll('.fc-fork-event')).toHaveLength(3);
});

it('从聊天消息新建的分支首次落位就能点回原消息，手动删线后不会在下次同步时恢复', async () => {
  const { viewport } = await board();
  const child = { ...session('new', '聊天中分叉', next + 12000), forkOrigin: { sessionId: 'a', messageId: 'seed-id' } };
  act(() => currentApiMock().emit('sessions:changed', { sessions: [...sessions, child], activeId: child.id }));
  const edge = getFreeViewLayout().edges.find(e => e.to === child.id)!;
  expect(edge).toMatchObject({ kind: 'fork', from: 'a', to: child.id });
  histories({ a: ['before', 'seed-id', 'after'] });
  render(<StoreProvider><History id="a" /></StoreProvider>);
  fireEvent.click(branch(edge.id).querySelector('.fc-fork-hit')!);
  await expectMessage('seed-id');
  expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('a');
  const hit = viewport.querySelector(`.fc-edge-hit[data-fc-edge="${edge.id}"]`)!;
  fireEvent.pointerDown(hit, { button: 0, pointerId: 3 });
  fireEvent.keyDown(document.body, { key: 'Delete' });
  expect(branch(edge.id)).toBeNull();
  act(() => currentApiMock().emit('sessions:changed', {
    sessions: [...sessions, child, session('another', '其他会话', next + 20000)], activeId: 'another'
  }));
  expect(getFreeViewLayout().edges.some(e => e.to === child.id)).toBe(false);
});

it('自动布局按子会话创建时间排列同层同源分支，撤销保留原坐标和端口', async () => {
  await board(sessions.map(row => row.id === 'c' ? { ...row, createdAt: start - 10000 } : row));
  // 排除会把 b 单独推进下一层的依赖 d → b。
  const mixedPorts = edges.filter(e => e.id !== 'reference').map((e): FreeEdge =>
    e.id === 'third' ? { ...e, fromPort: 'n', toPort: 's' } : e);
  act(() => setFreeViewLayout({ ...getFreeViewLayout(), edges: mixedPorts }));
  const before = getFreeViewLayout();
  expect(document.querySelectorAll('.fc-fork-rail')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '自动布局' }));
  const { nodes, edges: arranged } = getFreeViewLayout();
  expect(nodes.c.y).toBeLessThan(nodes.a.y);
  expect(nodes.a.y).toBeLessThan(nodes.b.y);
  expect(arranged.filter(e => e.kind === 'fork').every(e => e.fromPort === 'e' && e.toPort === 'w')).toBe(true);
  expect(document.querySelectorAll('.fc-fork-rail')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  expect(getFreeViewLayout().nodes).toEqual(before.nodes);
  expect(getFreeViewLayout().edges).toEqual(before.edges);
  expect(document.querySelectorAll('.fc-fork-rail')).toHaveLength(2);
});
