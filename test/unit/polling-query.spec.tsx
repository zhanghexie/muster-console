import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { usePollingQuery } from '../../src/renderer/src/hooks/usePollingQuery';

describe('usePollingQuery', () => {
  it('discards an old read after identity change and unmount', async () => {
    const pending: Array<(value: string) => void> = [];
    const read = () => new Promise<string>(resolve => pending.push(resolve));
    function Probe({ id }: { id: string }) {
      const result = usePollingQuery([id], read, () => null);
      return <span>{result.data}</span>;
    }
    const view = render(<Probe id="a" />);
    view.rerender(<Probe id="b" />);
    await act(async () => pending[0]('old'));
    expect(screen.queryByText('old')).toBeNull();
    await act(async () => pending[1]('new'));
    expect(screen.getByText('new')).toBeTruthy();
    view.unmount();
  });
});
