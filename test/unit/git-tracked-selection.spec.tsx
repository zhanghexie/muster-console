import { act, renderHook } from '@testing-library/react';
import { useRef, useState } from 'react';
import { vi } from 'vitest';
import { useTrackedRepoSelection } from '../../src/renderer/src/panels/gitpanel/useTrackedRepoSelection';

it('记录仓库导航并保留水合基线和工作区隔离', () => {
  const push = vi.fn();
  const { result, rerender } = renderHook(({ workspaceId, unified }) => {
    const [selected, setSelected] = useState<string | null>('/a');
    const applied = useRef(false);
    const baseline = useRef<{ wsId: string; path: string | null } | null>({ wsId: 'one', path: '/a' });
    const select = useTrackedRepoSelection(selected, setSelected, applied, baseline, workspaceId, unified, push);
    return { selected, applied, baseline, select };
  }, { initialProps: { workspaceId: 'one', unified: false } });
  act(() => result.current.select('/restored'));
  expect(push).not.toHaveBeenCalled();
  result.current.baseline.current = { wsId: 'one', path: '/restored' };
  result.current.applied.current = true;
  act(() => result.current.select('/b'));
  expect(push).toHaveBeenCalledWith('one', { kind: 'repo', path: '/restored' });
  act(() => result.current.select(previous => previous));
  expect(push).toHaveBeenCalledTimes(1);
  rerender({ workspaceId: 'two', unified: false });
  act(() => result.current.select('/two'));
  expect(push).toHaveBeenCalledTimes(1);
  rerender({ workspaceId: 'two', unified: true });
  act(() => result.current.select('/three'));
  expect(push).toHaveBeenCalledTimes(1);
});
