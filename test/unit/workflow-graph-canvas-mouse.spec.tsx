import React, { useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkflowGraphCanvas } from '../../src/renderer/src/agentChat/WorkflowGraphCanvas';
import type { WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';

const graph: WorkflowGraphSnapshot = {
  version: 'graph.v1', runId: 'mouse-run', revision: 1, input: {}, status: 'running', startedAt: 1, updatedAt: 1,
  definition: { version: 'graph.v1', id: 'mouse', name: 'Mouse', architecture: 'graph',
    nodes: [{ id: 'one', name: 'First', type: 'agent', task: 'Task', isolate: false }], edges: [],
    budget: { maxNodes: 10, maxConcurrency: 1, maxDurationMs: 10000, maxExpansions: 1 } },
  nodes: { one: { id: 'one', status: 'pending', attempts: [] } }, expansions: {}, events: [],
};

function mount(source: 'definition' | 'run' = 'run') {
  const onSelect = vi.fn(), onScroll = vi.fn();
  function Canvas() {
    const [zoom, setZoom] = useState(1);
    if (source === 'definition') return <WorkflowGraphCanvas topology={{ nodes: graph.definition.nodes, edges: [], roles: [] }} configurationId="editor"
      selectedId="one" onSelect={onSelect} zoom={zoom} onZoom={setZoom} />;
    return <WorkflowGraphCanvas graph={graph} selectedId="one" onSelect={onSelect} initialScroll={{ left: 80, top: 40 }} onScroll={onScroll} />;
  }
  const view = render(<Canvas />);
  const viewport = view.container.querySelector('.workflow-graph-viewport') as HTMLDivElement;
  viewport.getBoundingClientRect = () => ({ left: 20, top: 30, width: 400, height: 240 } as DOMRect);
  return { viewport, onSelect, onScroll };
}

function pointer(element: Element, type: string, props: Record<string, unknown>) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...props });
  Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: 'mouse' } });
  fireEvent(element, event);
}

it('zooms the definition around the pointer, prevents page scrolling and keeps toolbar reset available', () => {
  const { viewport } = mount('definition');
  viewport.scrollLeft += 80;
  viewport.scrollTop += 40;
  const initialLeft = viewport.scrollLeft, initialTop = viewport.scrollTop;
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 120, clientY: 90 });
  fireEvent(viewport, event);
  const scale = Math.exp(.2);
  expect(event.defaultPrevented).toBe(true);
  expect(viewport.scrollLeft - initialLeft).toBeCloseTo((80 + 100) * (scale - 1));
  expect(viewport.scrollTop - initialTop).toBeCloseTo((40 + 60) * (scale - 1));
  fireEvent.click(screen.getByRole('button', { name: '重置缩放' }));
  expect(screen.getByRole('button', { name: '重置缩放' }).textContent).toBe('100%');
});

it('pans blank canvas, suppresses a drag-generated click and releases cancelled drags', () => {
  const { viewport, onSelect, onScroll } = mount();
  const initialLeft = viewport.scrollLeft, initialTop = viewport.scrollTop;
  viewport.setPointerCapture = vi.fn();
  pointer(viewport, 'pointerdown', { button: 0, clientX: 120, clientY: 90 });
  pointer(viewport, 'pointermove', { clientX: 90, clientY: 70 });
  expect(viewport.scrollLeft).toBe(initialLeft + 30);
  expect(viewport.scrollTop).toBe(initialTop + 20);
  expect(viewport.classList.contains('is-panning')).toBe(true);
  fireEvent.scroll(viewport);
  expect(onScroll).toHaveBeenLastCalledWith(110, 60);
  pointer(viewport, 'pointerup', {});
  fireEvent.click(screen.getByRole('tab'), { detail: 1 });
  expect(onSelect).not.toHaveBeenCalled();
  expect(viewport.classList.contains('is-panning')).toBe(false);
  pointer(viewport, 'pointerdown', { button: 0, clientX: 100, clientY: 100 });
  pointer(viewport, 'pointercancel', {});
  pointer(viewport, 'pointermove', { clientX: 0, clientY: 0 });
  expect(viewport.scrollLeft).toBe(initialLeft + 30);
});

it('preserves primary node activation and supports middle drag over a node', () => {
  const { viewport, onSelect } = mount();
  const initialLeft = viewport.scrollLeft;
  const node = screen.getByRole('tab');
  pointer(node, 'pointerdown', { button: 0, clientX: 100, clientY: 100 });
  pointer(viewport, 'pointermove', { clientX: 50, clientY: 50 });
  expect(viewport.scrollLeft).toBe(initialLeft);
  fireEvent.click(node, { detail: 1 });
  expect(onSelect).toHaveBeenCalledWith('one');
  const centeredLeft = viewport.scrollLeft;
  onSelect.mockClear();
  pointer(node, 'pointerdown', { button: 1, clientX: 100, clientY: 100 });
  pointer(viewport, 'pointermove', { clientX: 70, clientY: 80 });
  pointer(viewport, 'pointerup', { button: 1 });
  expect(viewport.scrollLeft).toBe(centeredLeft + 30);
  fireEvent.click(node, { detail: 1 });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(node, { detail: 0 });
  expect(onSelect).toHaveBeenCalledWith('one');
});

it('finishes a Worker double-click over the sibling inspector opened by the first click', () => {
  const openSession = vi.fn();
  const cardClick = vi.fn();
  function Run() {
    const scope = useRef<HTMLElement>(null);
    const [open, setOpen] = useState(false);
    return <section ref={scope}>
      <WorkflowGraphCanvas graph={graph} selectedId="one" onSelect={() => setOpen(true)}
        workerSessions={new Map([['one', 'worker']])} onOpenSession={openSession} sessionClickScope={scope} />
      {open && <button type="button" onClick={cardClick}>Card action</button>}
    </section>;
  }
  render(<Run />);
  const point = { clientX: 120, clientY: 90 };
  fireEvent.click(screen.getByRole('tab'), { ...point, detail: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Card action' }), { ...point, detail: 2 });
  expect(openSession).toHaveBeenCalledExactlyOnceWith('worker');
  expect(cardClick).not.toHaveBeenCalled();
});
