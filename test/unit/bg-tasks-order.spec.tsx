import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { useBgTasks } from '../../src/renderer/src/agentChat/useBgTasks';
import { currentApiMock } from './helpers/api-mock';

it('keeps a newer push when the initial session snapshot arrives late', async () => {
  const api = currentApiMock();
  let finish!: (value: unknown) => void;
  api.override('bgTasks.list', () => new Promise(resolve => { finish = resolve; }));
  function View() { const state = useBgTasks('one', false); return <output>{JSON.stringify(state.tasks)}</output>; }
  render(<View/>);
  act(() => api.emit('agentSession:bgTask', { sessionId: 'one', kind: 'snapshot', tasks: [{ id: 'new' }] } as never));
  await act(async () => finish({ tasks: [{ id: 'old' }], messages: {} }));
  expect(screen.getByText(/new/)).toBeTruthy();
  expect(screen.queryByText(/old/)).toBeNull();
});

it('fetches the latest messages when the task panel reopens', async () => {
  const api = currentApiMock();
  const list = api.mockOf('bgTasks.list');
  list.mockResolvedValueOnce({ tasks: [], messages: { task: [{ id: 'before-close' }] } });
  function View({ open }: { open: boolean }) {
    const state = useBgTasks('one', open);
    return <output>{state.messagesByTask.task?.map(message => message.id).join(',')}</output>;
  }
  const { rerender } = render(<View open={false} />);
  await screen.findByText('before-close');
  list.mockResolvedValueOnce({ tasks: [], messages: { task: [{ id: 'while-closed' }] } });
  rerender(<View open />);
  expect(await screen.findByText('while-closed')).toBeTruthy();
  expect(api.mockOf('bgTasks.subscribeMessages')).toHaveBeenCalledWith('one', true);
  rerender(<View open={false} />);
  expect(api.mockOf('bgTasks.subscribeMessages')).toHaveBeenLastCalledWith('one', false);
});
