import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAsyncQuery } from '../../src/renderer/src/hooks/useAsyncQuery';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('useAsyncQuery', () => {
  it('ignores stale results after changing identity or disabling', async () => {
    const first = deferred<string>(), second = deferred<string>();
    const load = vi.fn((id: string) => id === 'a' ? first.promise : second.promise);
    function View({ id }: { id: string | null }) {
      const query = useAsyncQuery(id === null ? null : [id], () => load(id!));
      return <div>{query.loading ? 'loading' : query.data ?? 'empty'}</div>;
    }
    const view = render(<View id="a" />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    view.rerender(<View id="b" />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => first.resolve('old'));
    expect(screen.getByText('loading')).toBeTruthy();
    view.rerender(<View id={null} />);
    await act(async () => second.resolve('late'));
    expect(screen.getByText('empty')).toBeTruthy();
  });

  it('retains data and error through refresh, then clears error on success', async () => {
    const next = deferred<string>();
    function View({ version }: { version: number }) {
      const query = useAsyncQuery([version], () => version === 0 ? Promise.resolve('saved') : version === 1 ? Promise.reject(new Error('failed')) : next.promise);
      return <div>{`${query.data ?? '-'}:${query.error ? 'error' : 'ok'}:${query.loading}`}</div>;
    }
    const view = render(<View version={0} />);
    await screen.findByText('saved:ok:false');
    view.rerender(<View version={1} />);
    await screen.findByText('saved:error:false');
    view.rerender(<View version={2} />);
    expect(screen.getByText('saved:error:true')).toBeTruthy();
    await act(async () => next.resolve('new'));
    await screen.findByText('new:ok:false');
  });
});
