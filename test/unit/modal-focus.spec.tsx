import React, { useRef } from 'react';
import { render } from '@testing-library/react';
import { useModalFocus } from '../../src/renderer/src/hooks/useModalFocus';

describe('useModalFocus', () => {
  it('isolates the background, focuses search, then restores focus and inert state', () => {
    const background = document.createElement('div');
    const trigger = document.createElement('button');
    document.body.append(background, trigger);
    function Probe({ open }: { open: boolean }) {
      const ref = useRef<HTMLInputElement>(null);
      useModalFocus(open, background, ref, trigger);
      return <div><input ref={ref} type="search" /></div>;
    }
    const view = render(<Probe open />);
    expect(background.inert).toBe(true);
    expect(document.activeElement?.tagName).toBe('INPUT');
    view.rerender(<Probe open={false} />);
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(trigger);
    view.unmount(); background.remove(); trigger.remove();
  });
});
