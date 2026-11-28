import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { initialRightWorkspace, reduceRightWorkspace } from '../../src/shared/rightWorkspace';
import { defaultWorkspaceFileConfig } from '../../src/shared/metaAgent';
import { useRightWorkspacePersistence } from '../../src/renderer/src/hooks/useRightWorkspacePersistence';

it('较新布局已保存后，旧写入失败不会误报或使新布局重复写入', async () => {
  let rejectOld!: (error: Error) => void;
  const config = defaultWorkspaceFileConfig();
  const patch = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }))
    .mockResolvedValue({ ok: true, config });
  const dispatch = vi.fn();
  const first = { ...initialRightWorkspace('ws', 's'), hydrated: ['ws'] };
  const second = reduceRightWorkspace(first, { type: 'open', content: { kind: 'utility', sel: 'tasks', title: '任务' } });
  const view = renderHook(({ model }) => useRightWorkspacePersistence({ model, workspaceId: 'ws', configWorkspaceId: 'ws',
    ready: true, config: undefined, patch, dispatch }), { initialProps: { model: first } });
  await waitFor(() => expect(rejectOld).toBeTypeOf('function'));
  view.rerender({ model: second });
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  await act(async () => rejectOld(new Error('old failure')));
  expect(view.result.current).toBeNull();
  view.rerender({ model: { ...second } });
  expect(patch).toHaveBeenCalledTimes(2);
});
