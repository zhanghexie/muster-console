import { act, renderHook } from '@testing-library/react';
import { resetSchedulerReplyReadForTest, useSchedulerReplyRead } from '../../src/renderer/src/panels/schedulerReplyRead';

it('仅可见调度会话自动读最新回复，工作区及新消息各自独立', () => {
  resetSchedulerReplyReadForTest();
  const view = renderHook(({ workspace, message, visible }) => useSchedulerReplyRead(workspace, message, visible), {
    initialProps: { workspace: 'a', message: 'one', visible: false }
  });
  expect(view.result.current.isUnread('a', 'one')).toBe(true);
  view.rerender({ workspace: 'a', message: 'one', visible: true });
  expect(view.result.current.isUnread('a', 'one')).toBe(false);
  view.rerender({ workspace: 'b', message: 'two', visible: false });
  expect(view.result.current.isUnread('b', 'two')).toBe(true);
  view.rerender({ workspace: 'b', message: 'two', visible: true });
  expect(view.result.current.isUnread('b', 'two')).toBe(false);
  act(() => view.result.current.markUnread('b', 'two'));
  expect(view.result.current.isUnread('b', 'two')).toBe(false);
  view.rerender({ workspace: 'b', message: 'three', visible: false });
  expect(view.result.current.isUnread('b', 'three')).toBe(true);
});
