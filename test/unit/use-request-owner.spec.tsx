import React, { StrictMode } from 'react';
import { act, render } from '@testing-library/react';
import { useRequestOwner } from '../../src/renderer/src/hooks/useRequestOwner';

type Owner = ReturnType<typeof useRequestOwner>;

describe('useRequestOwner', () => {
  it('rejects late results after scope changes and unmount, including StrictMode', async () => {
    let owner!: Owner;
    function Probe({ scope }: { scope: string }) {
      owner = useRequestOwner(scope);
      return null;
    }
    const view = render(<StrictMode><Probe scope="a" /></StrictMode>);
    const first = owner.begin();
    let resolve!: () => void;
    const late = new Promise<void>(r => { resolve = r; }).then(() => owner.isCurrent(first));
    view.rerender(<StrictMode><Probe scope="b" /></StrictMode>);
    const second = owner.begin();
    expect(owner.isCurrent(first)).toBe(false);
    expect(owner.isCurrent(second)).toBe(true);
    view.unmount();
    expect(owner.isCurrent(second)).toBe(false);
    await act(async () => { resolve(); });
    expect(await late).toBe(false);
  });
});
