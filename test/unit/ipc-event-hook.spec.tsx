import { act, renderHook } from '@testing-library/react';
import { useIpcEvent } from '../../src/renderer/src/hooks/useIpcEvent';
import { currentApiMock } from './helpers/api-mock';

test('an IPC subscription uses the committed handler and stops at a channel change or unmount', () => {
  const first = vi.fn();
  const next = vi.fn();
  const api = currentApiMock();
  const subscribe = vi.spyOn(api.api, 'on');
  type Channel = 'workspaces:changed' | 'sessions:changed';
  const hook = renderHook(({ channel, listener }) => useIpcEvent(channel, listener), {
    initialProps: { channel: 'workspaces:changed' as Channel | null, listener: first }
  });
  hook.rerender({ channel: 'workspaces:changed', listener: next });
  act(() => api.emit('workspaces:changed', { workspaces: [], activeWorkspaceId: null }));
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledTimes(1);

  hook.rerender({ channel: 'sessions:changed', listener: next });
  act(() => api.emit('workspaces:changed', { workspaces: [], activeWorkspaceId: null }));
  expect(next).toHaveBeenCalledTimes(1);
  act(() => api.emit('sessions:changed', { sessions: [], activeId: null }));
  expect(next).toHaveBeenCalledTimes(2);

  hook.rerender({ channel: null, listener: next });
  act(() => api.emit('sessions:changed', { sessions: [], activeId: null }));
  expect(next).toHaveBeenCalledTimes(2);
  hook.rerender({ channel: 'workspaces:changed', listener: next });
  hook.unmount();
  act(() => api.emit('workspaces:changed', { workspaces: [], activeWorkspaceId: null }));
  expect(next).toHaveBeenCalledTimes(2);
  subscribe.mockRestore();
});
