import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { usePendingDecision } from '../../src/renderer/src/hooks/usePendingDecision';

it('settles replaced and detached dialog requests without clearing a new scope', async () => {
  const decision = renderHook(({ scope }) => usePendingDecision<string, boolean>(scope, false), { initialProps: { scope: 'first' } });
  let first!: Promise<boolean>, second!: Promise<boolean>, current!: Promise<boolean>;
  act(() => { first = decision.result.current.request('old'); });
  const oldSettle = decision.result.current.settle;
  act(() => { second = decision.result.current.request('replace'); });
  await expect(first).resolves.toBe(false);
  decision.rerender({ scope: 'next' });
  await expect(second).resolves.toBe(false);
  act(() => { current = decision.result.current.request('current'); oldSettle(true); });
  expect(decision.result.current.value).toBe('current');
  act(() => decision.result.current.settle(true));
  await expect(current).resolves.toBe(true);
});
