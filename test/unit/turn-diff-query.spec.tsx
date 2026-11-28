import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TurnDiffView } from '../../src/renderer/src/chatSurface/TurnDiffView';
import { currentApiMock } from './helpers/api-mock';

vi.mock('../../src/renderer/src/panels/FileDiffView', () => ({ FileDiffView: ({ diffText }: { diffText: string }) => <pre>{diffText}</pre> }));

it('文件切换后旧请求失败不会覆盖新结果或触发错误回调', async () => {
  let rejectOld!: (error: Error) => void;
  const api = currentApiMock();
  api.mockOf('turnChanges.diff').mockImplementation((_target, file) => file === 'old'
    ? new Promise((_resolve, reject) => { rejectOld = reject; })
    : Promise.resolve({ ok: true, diff: 'new diff' }));
  const target = { kind: 'gui' as const, id: 'session', messageId: 'message' };
  const onError = vi.fn();
  const view = render(<TurnDiffView target={target} file="old" onError={onError} />);
  await waitFor(() => expect(rejectOld).toBeTypeOf('function'));
  view.rerender(<TurnDiffView target={target} file="new" onError={onError} />);
  await screen.findByText('new diff');
  await act(async () => rejectOld(new Error('old failure')));
  expect(onError).not.toHaveBeenCalled();
  expect(screen.getByText('new diff')).toBeTruthy();
});
