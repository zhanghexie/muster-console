import React, { useRef } from 'react';
import { render } from '@testing-library/react';
import { useReturnFocusAfterExit } from '../../src/renderer/src/hooks/useReturnFocusAfterExit';

it('restores focus only after the exiting overlay unmounts', () => {
  const button = document.createElement('button');
  document.body.append(button);
  function Probe({ mounted }: { mounted: boolean }) {
    const target = useRef<HTMLElement | null>(button);
    useReturnFocusAfterExit(mounted, true, target);
    return <div/>;
  }
  const view = render(<Probe mounted/>);
  expect(document.activeElement).not.toBe(button);
  view.rerender(<Probe mounted={false}/>);
  expect(document.activeElement).toBe(button);
  view.unmount(); button.remove();
});
