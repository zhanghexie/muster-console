import { act, renderHook } from '@testing-library/react';
import { useStoredTosend } from '../../src/renderer/src/hooks/useStoredTosend';
import type { TosendItem } from '../../src/shared/composerTools';

it('does not write an old bucket after switching queues', () => {
  localStorage.removeItem('queue-a'); localStorage.removeItem('queue-b');
  const hook = renderHook(({ key }) => useStoredTosend(key, true), { initialProps: { key: 'queue-a' } });
  const oldSet = hook.result.current[1];
  hook.rerender({ key: 'queue-b' });
  act(() => oldSet([{ id: 'old', text: 'old', ts: 1 } as TosendItem]));
  expect(hook.result.current[0]).toEqual([]);
  expect(localStorage.getItem('queue-b')).toBeNull();
});
