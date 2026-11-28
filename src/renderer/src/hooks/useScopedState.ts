import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

/** Local state owned by an identity such as a workspace, request, or selected item. */
export function useScopedState<T>(
  identity: readonly unknown[],
  initial: T | (() => T)
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState(() => ({ identity, value: initialValue(initial) }));
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(update => {
    setState(previous => {
      const value = typeof update === 'function' ? (update as (value: T) => T)(previous.value) : update;
      return Object.is(value, previous.value) ? previous : { identity: previous.identity, value };
    });
  }, []);

  const changed = identity.length !== state.identity.length ||
    identity.some((value, index) => !Object.is(value, state.identity[index]));
  if (changed) {
    const value = initialValue(initial);
    setState({ identity, value });
    return [value, setValue];
  }
  return [state.value, setValue];
}

function initialValue<T>(initial: T | (() => T)): T {
  return typeof initial === 'function' ? (initial as () => T)() : initial;
}
