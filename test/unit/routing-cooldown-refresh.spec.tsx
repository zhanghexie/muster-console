import React from 'react';
import { act, render } from '@testing-library/react';
import { useRoutingCooldownRefresh } from '../../src/renderer/src/hooks/useRoutingCooldownRefresh';
import type { WorkerRoutingMemberStatus } from '../../src/shared/workerRouting';

it('refreshes at the first cooldown deadline and cancels after unmount', () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const now = Date.now();
  const statuses = [{ state: 'cooldown', retryAt: now + 1000 }] as WorkerRoutingMemberStatus[];
  function Probe() { useRoutingCooldownRefresh(true, statuses, refresh); return null; }
  const view = render(<Probe/>);
  act(() => vi.advanceTimersByTime(1001));
  expect(refresh).toHaveBeenCalledTimes(1);
  view.unmount();
  act(() => vi.advanceTimersByTime(2000));
  expect(refresh).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
