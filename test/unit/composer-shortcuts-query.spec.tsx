import { renderHook, waitFor } from '@testing-library/react';
import { useSystemShortcuts } from '../../src/renderer/src/components/agentComposer/useSystemShortcuts';
import { currentApiMock } from './helpers/api-mock';

it('loads shortcut settings when opened and reports a read failure', async () => {
  const api = currentApiMock();
  api.override('config.get', async () => { throw new Error('shortcut unavailable'); });
  const hook = renderHook(({ open }) => useSystemShortcuts(open, () => {}), { initialProps: { open: false } });
  expect(api.mockOf('config.get')).not.toHaveBeenCalled();
  hook.rerender({ open: true });
  await waitFor(() => expect(hook.result.current.error).toContain('shortcut unavailable'));
});
