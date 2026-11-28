import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { useConnectedNode } from '../../src/renderer/src/hooks/useConnectedNode';

it('detects removal of an ancestor and disconnects on unmount', async () => {
  const parent = document.createElement('div'), child = document.createElement('span');
  parent.appendChild(child); document.body.appendChild(parent);
  const removed = vi.fn();
  function View() { useConnectedNode(child, removed); return null; }
  const view = render(<View/>);
  act(() => parent.remove());
  await waitFor(() => expect(removed).toHaveBeenCalledOnce());
  view.unmount();
});
