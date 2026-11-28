import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { defaultWorkspaceFileConfig } from '../../src/shared/metaAgent';
import { useGitPreferenceWriter } from '../../src/renderer/src/hooks/useGitPreferenceWriter';

it('切换工作区后旧偏好写入失败不污染新工作区', async () => {
  let reject!: (reason: Error) => void;
  const cfgRef = { current: defaultWorkspaceFileConfig() };
  const patchWorkspaceFile = vi.fn(() => new Promise<never>((_resolve, fail) => { reject = fail; }));
  const view = renderHook(({ workspaceId }) => useGitPreferenceWriter({ workspaceId, prefsWorkspaceId: workspaceId,
    prefsReady: true, cfgRef, patchWorkspaceFile }), { initialProps: { workspaceId: 'old' } });
  let write!: Promise<unknown>;
  act(() => { write = view.result.current.patch({ git: { hiddenView: 'only' } }); });
  view.rerender({ workspaceId: 'new' });
  await act(async () => { reject(new Error('old failure')); await write; });
  expect(view.result.current.prefsError).toBeNull();
});
