import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { useElementSize } from '../../src/renderer/src/hooks/useElementSize';

it('measures on attachment and resize, and disconnects on removal', () => {
  let notify: ResizeObserverCallback;
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { notify = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  let width = 400;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width, height: 20 } as DOMRect));
  function Fixture() {
    const [ref, size] = useElementSize<HTMLDivElement>();
    return <div ref={ref}>{size?.width}</div>;
  }
  const view = render(<Fixture />);
  expect(screen.getByText('400')).toBeTruthy();
  expect(observe).toHaveBeenCalledOnce();
  width = 700;
  act(() => notify([], {} as ResizeObserver));
  expect(screen.getByText('700')).toBeTruthy();
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  rect.mockRestore();
  vi.unstubAllGlobals();
});
