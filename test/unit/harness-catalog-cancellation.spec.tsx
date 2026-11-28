import { renderHook, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { useHarnessCatalogCancellation } from '../../src/renderer/src/hooks/useHarnessCatalogCancellation';
import { currentApiMock } from './helpers/api-mock';

it('cancels the old native catalog request when its scope changes', async () => {
  const api = currentApiMock();
  api.override('agentSession.cancelHarnessModels', async () => ({ ok: true }));
  const hook = renderHook(({ identity }) => {
    const request = useRef<string | null>('probe-1');
    useHarnessCatalogCancellation(identity, request);
    return request;
  }, { initialProps: { identity: 'old' } });
  hook.rerender({ identity: 'new' });
  await waitFor(() => expect(api.mockOf('agentSession.cancelHarnessModels')).toHaveBeenCalledWith('probe-1'));
  expect(hook.result.current.current).toBeNull();
  hook.unmount();
});
