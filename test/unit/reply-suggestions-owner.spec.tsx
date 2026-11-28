import { act, renderHook } from '@testing-library/react';
import { useReplySuggestions } from '../../src/renderer/src/components/agentComposer/useReplySuggestions';
import type { ClearReplySuggestionsResult } from '../../src/shared/replySuggestions';

it('does not hide a new scope while an earlier clear is pending', async () => {
  let finish!: (value: ClearReplySuggestionsResult) => void;
  const clear = () => new Promise<ClearReplySuggestionsResult>(resolve => { finish = resolve; });
  const first = { messageId: 'a', replies: ['first'] };
  const second = { messageId: 'b', replies: ['second'] };
  const error = vi.fn();
  const hook = renderHook(({ scope, value }) => useReplySuggestions(scope, value, clear, error), { initialProps: { scope: 'a', value: first } });
  let pending!: Promise<void>;
  act(() => { pending = hook.result.current.clear(first); });
  hook.rerender({ scope: 'b', value: second });
  expect(hook.result.current.visible).toEqual(second);
  expect(hook.result.current.clearing).toBe(false);
  await act(async () => { finish({ ok: true }); await pending; });
  expect(hook.result.current.visible).toEqual(second);
  expect(error).not.toHaveBeenCalled();
});

it('restores the original suggestions when their clear fails while another conversation is visible', async () => {
  let finish!: (value: ClearReplySuggestionsResult) => void;
  const clear = () => new Promise<ClearReplySuggestionsResult>(resolve => { finish = resolve; });
  const first = { messageId: 'a', replies: ['first'] };
  const second = { messageId: 'b', replies: ['second'] };
  const error = vi.fn();
  const hook = renderHook(({ scope, value }) => useReplySuggestions(scope, value, clear, error), { initialProps: { scope: 'a', value: first } });
  let pending!: Promise<void>;
  act(() => { pending = hook.result.current.clear(first); });
  expect(hook.result.current.visible).toBeNull();

  hook.rerender({ scope: 'b', value: second });
  await act(async () => { finish({ ok: false, error: 'offline' }); await pending; });
  expect(hook.result.current.visible).toEqual(second);
  expect(error).not.toHaveBeenCalled();

  hook.rerender({ scope: 'a', value: first });
  expect(hook.result.current.visible).toEqual(first);
  expect(hook.result.current.clearing).toBe(false);
});
