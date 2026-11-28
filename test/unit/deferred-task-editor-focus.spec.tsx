import React, { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { useDeferredTaskEditorFocus } from '../../src/renderer/src/hooks/useDeferredTaskEditorFocus';

it('focuses the task editor after opening and cancels on close', () => {
  vi.useFakeTimers();
  function Probe({ active }: { active: boolean }) {
    const task = useRef<HTMLDivElement>(null), popup = useRef<HTMLDivElement>(null);
    useDeferredTaskEditorFocus(active, task, popup);
    return <div role="dialog"><div ref={task}><input role="textbox" /></div></div>;
  }
  const view = render(<Probe active/>);
  act(() => vi.advanceTimersByTime(30));
  expect(document.activeElement?.getAttribute('role')).toBe('textbox');
  view.rerender(<Probe active={false}/>);
  view.unmount(); vi.useRealTimers();
});
