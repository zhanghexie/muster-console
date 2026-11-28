import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { initialRightWorkspace } from '../../src/shared/rightWorkspace';
import { readRightPanelState, focusAgentRightTab } from '../../src/renderer/src/rightPanelState';
import { useAgentRightPanelControl } from '../../src/renderer/src/hooks/useAgentRightPanelControl';

it('Agent 面板注册仅暴露已水合的当前工作区，并在卸载时撤销', () => {
  const model = { current: { ...initialRightWorkspace('one', 'session'), hydrated: ['one'] } };
  const split = { current: null };
  const ready = { current: { ready: true, configWorkspaceId: 'one' as string | null } };
  const dispatch = vi.fn();
  const view = renderHook(() => useAgentRightPanelControl(model, split, ready, dispatch));
  expect(readRightPanelState('one').workspaceId).toBe('one');
  expect(() => focusAgentRightTab('other', 'tab')).toThrow(/requested workspace/);
  ready.current = { ready: false, configWorkspaceId: 'one' };
  expect(() => readRightPanelState('one')).toThrow();
  view.unmount();
  expect(() => readRightPanelState('one')).toThrow();
});
