import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { FreeCanvas, type FreeCanvasItem } from '../../src/renderer/src/panels/FreeCanvas';
import { FREE_NODE_H, FREE_NODE_W, emptyFreeViewLayout } from '../../src/renderer/src/panels/freeViewGeom';
import { getFreeViewLayout, setFreeViewLayout } from '../../src/renderer/src/panels/freeViewStore';
import { currentApiMock } from './helpers/api-mock';

const { flashTip } = vi.hoisted(() => ({ flashTip: vi.fn() }));
vi.mock('../../src/renderer/src/store', () => ({ useUiStore: () => ({ flashTip }) }));

const point = { x: 500, y: 240 };
const source = { id: 'source', name: 'Source session', runtimeLabel: 'Pi', status: 'idle',
  zoneId: '', isActive: false, forkSupport: 'gui' } satisfies FreeCanvasItem;
const child = { ...source, id: 'child', name: 'Source session ·fork', createdAt: new Date(2026, 4, 1, 14, 8, 51).getTime() };
const second = { ...source, id: 'second', name: 'Second source' };
const sourcePosition = { x: 40, y: 80 };

function deferredFork() {
  let resolve!: (result: { session: { id: string } }) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<{ session: { id: string } }>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function canvas(items: FreeCanvasItem[], onSelectSession = vi.fn()) {
  return <FreeCanvas items={items} createdAtById={{ child: child.createdAt }} aliveIds={items.map(item => item.id)} zones={{}} workspaceOrder={[]}
    forkParents={new Map(items.some(item => item.id === child.id) ? [[child.id, source.id]] : [])}
    active onSelectSession={onSelectSession} onContextMenu={vi.fn()} onRequestCreate={vi.fn()} />;
}

function drag(container: HTMLElement, start: Element, from: { x: number; y: number }, to: { x: number; y: number }) {
  const viewport = container.querySelector('.fc-viewport')!;
  fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(viewport, { pointerId: 1, clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: to.x, clientY: to.y });
}

async function openForkMenu(container: HTMLElement, sourceId = source.id, drop = point) {
  const handle = container.querySelector(`[data-cnode="${sourceId}"] [data-fc-handle="e"]`)!;
  const { x, y } = getFreeViewLayout().nodes[sourceId];
  drag(container, handle, { x: x + FREE_NODE_W, y: y + FREE_NODE_H / 2 }, drop);
  return screen.findByRole('menuitemcheckbox', { name: 'Fork' });
}

function expectPending(container: HTMLElement) {
  const stub = container.querySelector<HTMLElement>('.fc-fork-stub');
  expect(stub).not.toBeNull();
  expect(stub?.textContent).toContain('fork 中');
  expect(stub?.textContent).toContain(source.name);
  const link = container.querySelector('.fc-fork-link');
  expect(link).not.toBeNull();
  expect(link?.closest('[data-fc-edge]')).toBeNull();
}

beforeEach(() => {
  flashTip.mockReset();
  Object.assign(Element.prototype, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
    releasePointerCapture: vi.fn()
  });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null });
  setFreeViewLayout({ ...emptyFreeViewLayout(), nodes: { source: sourcePosition } });
});

it('Fork 等待期间立刻显示落点卡片和线，发布后替换为选中的会话和 fork 连线', async () => {
  const api = currentApiMock();
  const fork = deferredFork();
  api.override('sessions.canvasFork', () => fork.promise);
  const onSelectSession = vi.fn();
  const view = render(canvas([source], onSelectSession));
  const { container } = view;
  fireEvent.click(await openForkMenu(container));

  expect(api.mockOf('sessions.canvasFork')).toHaveBeenCalledWith(source.id);
  expectPending(container);
  const stub = container.querySelector<HTMLElement>('.fc-fork-stub');
  expect(stub?.style.transform).toBe('translate3d(500px, 240px, 0)');
  expect(stub?.closest('[data-cnode]')).toBeNull();
  expect(container.querySelector('.fc-fork-link')?.getAttribute('d')).toMatch(
    new RegExp(`^M ${sourcePosition.x + FREE_NODE_W} ${sourcePosition.y + FREE_NODE_H / 2} C .* ${point.x} ${point.y + FREE_NODE_H / 2}$`)
  );
  expect(getFreeViewLayout().nodes).toEqual({ source: sourcePosition });
  expect(getFreeViewLayout().edges).toEqual([]);

  await act(async () => { fork.resolve({ session: { id: child.id } }); });
  view.rerender(canvas([source, second], onSelectSession));
  expect(getFreeViewLayout().nodes.child).toEqual(point);
  expectPending(container);
  expect(container.querySelector('.fc-fork-event')).toBeNull();
  view.rerender(canvas([source, second, child], onSelectSession));

  expect(screen.queryByText('fork 中')).toBeNull();
  expect(container.querySelector('.fc-fork-link')).toBeNull();
  const newCard = screen.getByText(child.name).closest<HTMLElement>('[data-cnode="child"]')!;
  expect(newCard.classList.contains('is-selected')).toBe(true);
  expect(newCard.style.transform).toBe('translate3d(500px, 240px, 0)');
  const [edge] = getFreeViewLayout().edges;
  expect(getFreeViewLayout().edges).toEqual([expect.objectContaining({
    from: source.id, to: child.id, fromPort: 'e', toPort: 'w', kind: 'fork'
  })]);
  expect(container.querySelector(`[data-fc-edge="${edge.id}"]`)).not.toBeNull();
  const branch = container.querySelector('.fc-fork-event')!;
  expect(branch.querySelector('.fc-fork-time')?.textContent).toBe('14:08');
  const beforePath = branch.querySelector('.fc-edge')?.getAttribute('d');

  drag(container, newCard, point, { x: 550, y: 280 });
  expect(getFreeViewLayout().nodes.child).toEqual({ x: 550, y: 280 });
  expect(branch.querySelector('.fc-edge')?.getAttribute('d')).not.toBe(beforePath);
  expect(branch.getAttribute('aria-label')).toContain('14:08:51');
  for (let click = 0; click < 2; click += 1) {
    fireEvent.pointerDown(newCard, { button: 0, pointerId: 1, clientX: 565, clientY: 295 });
    fireEvent.pointerUp(newCard, { pointerId: 1, clientX: 565, clientY: 295 });
  }
  expect(onSelectSession).toHaveBeenCalledWith(child.id);
});

it('会话列表先于画布 Fork 回执返回时只留一条边，并保留用户指定的落点和端口', async () => {
  const fork = deferredFork();
  currentApiMock().override('sessions.canvasFork', () => fork.promise);
  const view = render(canvas([source]));
  fireEvent.click(await openForkMenu(view.container));
  view.rerender(canvas([source, child]));
  expect(getFreeViewLayout().edges).toHaveLength(1);
  const { id } = getFreeViewLayout().edges[0];
  await act(async () => fork.resolve({ session: { id: child.id } }));
  expect(getFreeViewLayout().nodes.child).toEqual(point);
  expect(getFreeViewLayout().edges).toEqual([{ id, from: 'source', to: 'child', kind: 'fork', fromPort: 'e', toPort: 'w' }]);
});

it('Fork 失败时收起落点卡片和线，原样提示错误并保留布局', async () => {
  const fork = deferredFork();
  currentApiMock().override('sessions.canvasFork', () => fork.promise);
  const { container } = render(canvas([source]));
  fireEvent.click(await openForkMenu(container));
  expectPending(container);

  await act(async () => { fork.reject(new Error('当前回合进行中')); });
  expect(screen.queryByText('fork 中')).toBeNull();
  expect(container.querySelector('.fc-fork-link')).toBeNull();
  expect(flashTip).toHaveBeenCalledWith('当前回合进行中');
  expect(getFreeViewLayout().nodes).toEqual({ source: sourcePosition });
  expect(getFreeViewLayout().edges).toEqual([]);
});

it('同源 Fork 等待时不能重复发起，不同来源的占位独立收口', async () => {
  const api = currentApiMock();
  const firstFork = deferredFork();
  const secondFork = deferredFork();
  const secondChild = { ...second, id: 'second-child', name: 'Second source ·fork' };
  api.override('sessions.canvasFork', (id: string) => id === source.id ? firstFork.promise : secondFork.promise);
  setFreeViewLayout({ ...getFreeViewLayout(), nodes: { source: sourcePosition, second: { x: 40, y: 400 } } });
  const otherPoint = { x: 550, y: 500 };
  const view = render(canvas([source, second]));
  const { container } = view;
  fireEvent.click(await openForkMenu(container));

  const duplicate = await openForkMenu(container, source.id, { x: 500, y: 50 });
  expect(duplicate.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(duplicate);
  expect(api.mockOf('sessions.canvasFork')).toHaveBeenCalledTimes(1);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Fork' })).toBeNull();

  fireEvent.click(await openForkMenu(container, second.id, otherPoint));
  expect(api.mockOf('sessions.canvasFork').mock.calls).toEqual([[source.id], [second.id]]);
  expect(container.querySelectorAll('.fc-fork-stub')).toHaveLength(2);
  expect(container.querySelectorAll('.fc-fork-link')).toHaveLength(2);

  await act(async () => { secondFork.resolve({ session: { id: secondChild.id } }); });
  view.rerender(canvas([source, second, secondChild]));
  expectPending(container);
  expect(container.querySelectorAll('.fc-fork-link')).toHaveLength(1);
  expect(getFreeViewLayout().nodes[secondChild.id]).toEqual(otherPoint);

  await act(async () => { firstFork.reject(new Error('首个 fork 失败')); });
  expect(container.querySelectorAll('.fc-fork-stub, .fc-fork-link')).toHaveLength(0);
  expect(getFreeViewLayout().edges).toEqual([expect.objectContaining({ from: second.id, to: secondChild.id, kind: 'fork' })]);
  expect(flashTip).toHaveBeenCalledWith('首个 fork 失败');
});

it('卸载时占位随画布消失，迟到的 Fork 仍保存真实落点和边', async () => {
  const fork = deferredFork();
  currentApiMock().override('sessions.canvasFork', () => fork.promise);
  const { container, unmount } = render(canvas([source]));
  fireEvent.click(await openForkMenu(container));
  expectPending(container);
  unmount();
  expect(container.querySelectorAll('.fc-fork-stub, .fc-fork-link')).toHaveLength(0);

  await act(async () => { fork.resolve({ session: { id: child.id } }); });
  expect(getFreeViewLayout().nodes.child).toEqual(point);
  expect(getFreeViewLayout().edges).toEqual([expect.objectContaining({ from: source.id, to: child.id, kind: 'fork' })]);
  expect(flashTip).not.toHaveBeenCalled();
});
