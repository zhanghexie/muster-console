import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { useScopedState } from '../../src/renderer/src/hooks/useScopedState';

test('a changed identity initializes new state in its first commit and a rerender keeps edits', () => {
  const committed: string[] = [];
  const { rerender, result } = renderHook(({ id, initial }) => {
    const [value, setValue] = useScopedState([id], initial);
    useLayoutEffect(() => { committed.push(value); }, [id, value]);
    return { value, setValue };
  }, { initialProps: { id: 'one', initial: 'first' } });
  act(() => result.current.setValue(value => value + ' edited'));
  rerender({ id: 'one', initial: 'ignored' });
  expect(result.current.value).toBe('first edited');
  rerender({ id: 'two', initial: 'second' });
  rerender({ id: 'one', initial: 'first' });
  expect(committed).toEqual(['first', 'first edited', 'second', 'first']);
});
