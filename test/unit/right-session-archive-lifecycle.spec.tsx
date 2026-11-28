import { renderHook } from '@testing-library/react';
import { initialRightWorkspace } from '../../src/shared/rightWorkspace';
import type { SessionMeta } from '../../src/shared/types';
import { useRightSessionArchiveLifecycle } from '../../src/renderer/src/hooks/useRightSessionArchiveLifecycle';

it('会话列表首次为空不删除未知会话，之后归档只移除已知目标', () => {
  const model = initialRightWorkspace('ws', 'current');
  const modelRef = { current: model };
  const sessions = { current: [] as SessionMeta[] };
  const flushers = { current: new Map<string, () => Promise<void>>() };
  const dispatch = vi.fn(), flashTip = vi.fn();
  const view = renderHook(() => useRightSessionArchiveLifecycle(model, modelRef, sessions, flushers, dispatch, flashTip));
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'sessions', titles: [], removed: [] });
  sessions.current = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] as SessionMeta[];
  view.rerender();
  sessions.current = [{ id: 'one', name: 'One', archived: true }, { id: 'two', name: 'Two' }] as SessionMeta[];
  view.rerender();
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'sessions', titles: [{ id: 'two', title: 'Two' }], removed: ['one'] });
  view.unmount();
});
