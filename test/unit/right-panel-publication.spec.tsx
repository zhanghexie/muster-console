import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { initialRightWorkspace, reduceRightWorkspace } from '../../src/shared/rightWorkspace';
import { rightPinsSnapshot } from '../../src/renderer/src/rightDock';
import { useRightPanelPublication } from '../../src/renderer/src/hooks/useRightPanelPublication';

it('切换工作区时按新作用域发布右侧固定项', () => {
  const one = reduceRightWorkspace(initialRightWorkspace('one', 's'), {
    type: 'open', content: { kind: 'utility', sel: 'tasks', title: '任务' }
  });
  const two = initialRightWorkspace('two', 's');
  const view = renderHook(({ model, workspaceId }) => useRightPanelPublication(model, workspaceId),
    { initialProps: { model: one, workspaceId: 'one' } });
  expect(rightPinsSnapshot().workspaceId).toBe('one');
  expect(rightPinsSnapshot().keys.has('utility:tasks')).toBe(true);
  view.rerender({ model: two, workspaceId: 'two' });
  expect(rightPinsSnapshot().workspaceId).toBe('two');
  expect(rightPinsSnapshot().keys.has('utility:tasks')).toBe(false);
});

it('延迟停靠的 agent 目标不提前发布为已固定', () => {
  const model = reduceRightWorkspace(initialRightWorkspace('one', 's'), { type: 'openOwned', workspaceId: 'one', sessionId: 's',
    content: { kind: 'utility', sel: 'tasks', title: '任务' }, focus: false, origin: 'agent' });
  renderHook(() => useRightPanelPublication(model, 'one'));
  expect(rightPinsSnapshot().keys.has('utility:tasks')).toBe(false);
});
