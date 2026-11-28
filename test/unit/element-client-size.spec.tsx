import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { useElementClientSize } from '../../src/renderer/src/hooks/useElementClientSize';

it('tracks nonzero client dimensions and disconnects its observer', () => {
  let update!: ResizeObserverCallback;
  const disconnect = vi.fn();
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { update = callback; }
    observe() {} unobserve() {} disconnect = disconnect;
  } as unknown as typeof ResizeObserver;
  function Probe() {
    const [ref, size] = useElementClientSize<HTMLDivElement>();
    return <div ref={ref} data-testid="measured">{size ? `${size.width}x${size.height}` : 'empty'}</div>;
  }
  const view = render(<Probe/>);
  const node = screen.getByTestId('measured');
  Object.defineProperties(node, { clientWidth: { configurable: true, value: 640 }, clientHeight: { configurable: true, value: 480 } });
  act(() => update([], {} as ResizeObserver));
  expect(node.textContent).toBe('640x480');
  view.unmount(); expect(disconnect).toHaveBeenCalled();
  globalThis.ResizeObserver = original;
});
