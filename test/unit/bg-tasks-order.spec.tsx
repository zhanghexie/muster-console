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
