import { renderHook } from '@testing-library/react';
import { usePendingComposerInsert } from '../../src/renderer/src/hooks/usePendingComposerInsert';

it('consumes each pending insert once and waits until enabled', () => {
  const insert = vi.fn(), consumed = vi.fn();
  const hook = renderHook(({ text, disabled }) => usePendingComposerInsert(text, disabled, insert, consumed),
    { initialProps: { text: 'file', disabled: true } });
  expect(insert).not.toHaveBeenCalled();
  hook.rerender({ text: 'file', disabled: false });
  hook.rerender({ text: 'file', disabled: false });
  expect(insert).toHaveBeenCalledTimes(1); expect(consumed).toHaveBeenCalledTimes(1);
  hook.rerender({ text: '', disabled: false });
  hook.rerender({ text: 'file', disabled: false });
  expect(insert).toHaveBeenCalledTimes(2);
});
