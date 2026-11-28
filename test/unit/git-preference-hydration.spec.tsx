import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { defaultWorkspaceFileConfig } from '../../src/shared/metaAgent';
import { useGitPreferenceHydration } from '../../src/renderer/src/hooks/useGitPreferenceHydration';

it('旧工作区的水合微任务不能开启新工作区的写回屏障', () => {
  const tasks: Array<() => void> = [];
  const queued = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(task => { tasks.push(task); });
  try {
    const cfgRef = { current: { ...defaultWorkspaceFileConfig(), git: { selectedRepo: '/one' } } };
    const patch = vi.fn(async () => ({ ok: true } as never));
    const hook = renderHook(({ ready, historyWsId }) => useGitPreferenceHydration({ ready, cfgRef, patch, historyWsId }),
      { initialProps: { ready: true, historyWsId: 'one' } });
    expect(hook.result.current.repoNavBaselineRef.current).toEqual({ wsId: 'one', path: '/one' });
    cfgRef.current = { ...defaultWorkspaceFileConfig(), git: { selectedRepo: '/two' } };
    hook.rerender({ ready: true, historyWsId: 'two' });
    expect(hook.result.current.repoNavBaselineRef.current).toEqual({ wsId: 'two', path: '/two' });
    act(() => tasks[0]());
    expect(hook.result.current.prefsAppliedRef.current).toBe(false);
    act(() => tasks[1]());
    expect(hook.result.current.prefsAppliedRef.current).toBe(true);
    hook.unmount();
    expect(hook.result.current.prefsAppliedRef.current).toBe(false);
  } finally { queued.mockRestore(); }
});

it('资源面板选仓在偏好水合后优先于保存的仓库', () => {
  const cfgRef = { current: { ...defaultWorkspaceFileConfig(), git: { selectedRepo: '/saved' } } };
  const patch = vi.fn(async () => ({ ok: true } as never));
  const view = renderHook(({ ready }) => useGitPreferenceHydration({ ready, cfgRef, patch, historyWsId: 'ws', resourceRepo: '/resource' }),
    { initialProps: { ready: false } });
  view.rerender({ ready: true });
  expect(view.result.current.selectedPath).toBe('/resource');
  expect(view.result.current.repoNavBaselineRef.current).toEqual({ wsId: 'ws', path: '/saved' });
});
