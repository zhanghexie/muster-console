import { useEffect, useLayoutEffect, useRef } from 'react';

type Subscribe<T> = (listener: (event: T) => void) => () => void;

/** Subscribe to a push event from a renderer service with a stable registration. */
export function useExternalEvent<T>(subscribe: Subscribe<T> | null, listener: (event: T) => void): void {
  const committed = useRef({ subscribe, listener });
  useLayoutEffect(() => { committed.current = { subscribe, listener }; }, [subscribe, listener]);
  useEffect(() => subscribe?.(event => {
    if (committed.current.subscribe === subscribe) committed.current.listener(event);
  }), [subscribe]);
}
