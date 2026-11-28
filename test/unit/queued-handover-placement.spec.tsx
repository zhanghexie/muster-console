import React, { useRef } from 'react';
import { render, waitFor } from '@testing-library/react';
import { rememberQueuedHandover, useQueuedHandoverPlacement } from '../../src/renderer/src/panels/freeCanvas/useQueuedHandoverPlacement';
import type { FreeCanvasHandle } from '../../src/renderer/src/panels/freeCanvas/types';

it('排队交接出队后按原落点连线，重新挂载不会重复落位', async () => {
  localStorage.clear();
  const place = vi.fn();
  expect(rememberQueuedHandover({ id: 'new', from: 'source', port: 'e', world: { x: 80, y: 120 } })).toBe(true);
  function Fixture({ ids }: { ids: string[] }) {
    const canvas = useRef({ placeSession: place } as unknown as FreeCanvasHandle);
    useQueuedHandoverPlacement(ids.map(id => ({ id })), canvas);
    return null;
  }
  const view = render(<Fixture ids={['source']} />);
  expect(place).not.toHaveBeenCalled();
  view.rerender(<Fixture ids={['source', 'new']} />);
  await waitFor(() => expect(place).toHaveBeenCalledWith('new', { x: 80, y: 120 }, { id: 'source', port: 'e', kind: 'handover' }));
  view.unmount();
  render(<Fixture ids={['source', 'new']} />);
  expect(place).toHaveBeenCalledTimes(1);
});

it('恢复已出现的会话时保留尚未出现的排队落点', async () => {
  localStorage.clear();
  const place = vi.fn();
  rememberQueuedHandover({ id: 'first', from: 'source', port: 'e', world: { x: 10, y: 20 } });
  rememberQueuedHandover({ id: 'later', from: 'source', port: 'w', world: { x: 30, y: 40 } });
  function Fixture({ ids }: { ids: string[] }) {
    const canvas = useRef({ placeSession: place } as unknown as FreeCanvasHandle);
    useQueuedHandoverPlacement(ids.map(id => ({ id })), canvas);
    return null;
  }
  const view = render(<Fixture ids={['first']} />);
  await waitFor(() => expect(place).toHaveBeenCalledTimes(1));
  view.rerender(<Fixture ids={['first', 'later']} />);
  await waitFor(() => expect(place).toHaveBeenCalledWith('later', { x: 30, y: 40 }, { id: 'source', port: 'w', kind: 'handover' }));
  expect(place).toHaveBeenCalledTimes(2);
});
