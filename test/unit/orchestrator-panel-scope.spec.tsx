import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useOrchestratorPanelScope } from '../../src/renderer/src/hooks/useOrchestratorPanelScope';

const calls = vi.hoisted(() => ({ history: vi.fn(), fallback: vi.fn() }));
vi.mock('../../src/renderer/src/chatSurface/orchestratorSurface', () => ({
  ensureOrchestratorHistory: calls.history, setOrchestratorFallbackWs: calls.fallback
}));

it('切换工作区和概览时保持历史加载与回退归属', () => {
  calls.history.mockClear(); calls.fallback.mockClear();
  const view = renderHook(({ shown, active, overview }) => useOrchestratorPanelScope(shown, active, overview),
    { initialProps: { shown: 'one', active: 'one', overview: false } });
  expect(calls.history).toHaveBeenCalledWith('one');
  expect(calls.fallback).toHaveBeenLastCalledWith('one');
  view.rerender({ shown: 'two', active: 'two', overview: false });
  expect(calls.history).toHaveBeenLastCalledWith('two');
  expect(calls.fallback).toHaveBeenLastCalledWith('two');
  view.rerender({ shown: 'two', active: 'two', overview: true });
  expect(calls.fallback).toHaveBeenLastCalledWith(null);
  view.unmount();
  expect(calls.fallback).toHaveBeenLastCalledWith(null);
});
