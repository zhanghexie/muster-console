import React, { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { useWorkspaceFormFocus } from '../../src/renderer/src/hooks/useWorkspaceFormFocus';

it('focuses the workspace name after opening and cancels pending focus on close', () => {
  vi.useFakeTimers();
  function Probe({ open }: { open: boolean }) {
    const ref = useRef<HTMLInputElement>(null);
    useWorkspaceFormFocus(open, 'workspace', ref);
    return <input ref={ref} aria-label="workspace name"/>;
  }
  const view = render(<Probe open/>);
  view.rerender(<Probe open={false}/>);
  act(() => vi.advanceTimersByTime(30));
  expect(document.activeElement).not.toBe(view.getByLabelText('workspace name'));
  view.rerender(<Probe open/>);
  act(() => vi.advanceTimersByTime(30));
  expect(document.activeElement).toBe(view.getByLabelText('workspace name'));
  view.unmount(); vi.useRealTimers();
});
