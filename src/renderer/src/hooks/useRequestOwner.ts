import { useLayoutEffect, useRef } from 'react';

/** Owns asynchronous results for one committed scope and invalidates them on teardown. */
export function useRequestOwner(scope: unknown): {
  begin(): number;
  isCurrent(token: number): boolean;
  invalidate(): void;
} {
  const state = useRef({ generation: 0, mounted: false });
  const owner = useRef({
    begin: () => ++state.current.generation,
    isCurrent: (token: number) => state.current.mounted && state.current.generation === token,
    invalidate: () => { ++state.current.generation; }
  });
  useLayoutEffect(() => {
    state.current.mounted = true;
    return () => {
      state.current.mounted = false;
      ++state.current.generation;
    };
  }, [scope]);
  return owner.current;
}
