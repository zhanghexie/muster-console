import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useGitRepoRequestLifetime } from '../../src/renderer/src/hooks/useGitRepoRequestLifetime';

it('切仓或隐藏使三类请求代次失效，卸载标记所有者不可用', () => {
  const view = renderHook(({ scope, active }) => useGitRepoRequestLifetime(scope, active),
    { initialProps: { scope: 'one', active: true } });
  const initial = [view.result.current.list.current, view.result.current.status.current, view.result.current.diff.current];
  view.rerender({ scope: 'two', active: true });
  const next = [view.result.current.list.current, view.result.current.status.current, view.result.current.diff.current];
  expect(next.every((value, index) => value > initial[index]!)).toBe(true);
  view.rerender({ scope: 'two', active: false });
  expect(view.result.current.list.current).toBeGreaterThan(next[0]!);
  expect(view.result.current.status.current).toBeGreaterThan(next[1]!);
  expect(view.result.current.diff.current).toBeGreaterThan(next[2]!);
  view.unmount();
  expect(view.result.current.mounted.current).toBe(false);
});
