import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { initialRightWorkspace } from '../../src/shared/rightWorkspace';
import { backgroundPanelContent } from '../../src/shared/panelState';
import { prepareWorkspaceFileClose, registerWorkspaceFileClose } from '../../src/renderer/src/workspaceFileClose';
import { panelRequestCurrent, readRightPanelState, focusAgentRightTab } from '../../src/renderer/src/rightPanelState';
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

it('rejects stale panel requests during transitions, root replacement and pending workspace close', async () => {
  const request = { workspaceId: 'one', rootsRevision: 1 };
  const view = { panelRootsRevision: 1, switching: false, wsTransit: null };
  expect(panelRequestCurrent(request, 'one', view)).toBe(true);
  expect(panelRequestCurrent(request, 'two', view)).toBe(false);
  expect(panelRequestCurrent(request, 'one', { ...view, panelRootsRevision: 2 })).toBe(false);
  expect(panelRequestCurrent(request, 'one', { ...view, switching: true })).toBe(false);
  expect(panelRequestCurrent(request, 'one', { ...view, wsTransit: {} })).toBe(false);
  const unregister = registerWorkspaceFileClose(async () => ({ commit() {}, rollback() {} }));
  try {
    const close = await prepareWorkspaceFileClose('one');
    try { expect(panelRequestCurrent(request, 'one', view)).toBe(false); }
    finally { close.rollback(); }
    expect(panelRequestCurrent(request, 'one', view)).toBe(true);
  } finally { unregister(); }
});

it('binds a reused background tab to its content and pin state', () => {
  const target = { kind: 'utility', sel: 'center-file:t' } as const;
  const file = { sel: target.sel, tabId: 't', content: 'a', centerOnly: true, pinned: false };
  const original = backgroundPanelContent(target, undefined, file);
  expect(JSON.parse(original)).toEqual({ kind: 'center-background', target, file });
  expect(backgroundPanelContent(target, undefined, { ...file, content: 'b' })).not.toBe(original);
  expect(backgroundPanelContent(target, undefined, { ...file, pinned: true })).not.toBe(original);
});
