import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useScopedState } from './useScopedState';

/** Own one replaceable timeout scheduled by events within the committed scope. */
export function useScheduledTimeout(identity: readonly unknown[] = []): {
  schedule(callback: () => void, delay: number): void;
  cancel(): void;
  isScheduled(): boolean;
} {
  const [owner] = useScopedState(identity, () => ({ pending: undefined as ReturnType<typeof setTimeout> | undefined }));
  const committed = useRef<typeof owner | null>(null);
  useLayoutEffect(() => {
    committed.current = owner;
    return () => { committed.current = null; };
  }, [owner]);

  const timer = useMemo(() => {
    const cancel = (): void => {
      clearTimeout(owner.pending);
      owner.pending = undefined;
    };
    return {
      cancel,
      isScheduled: () => owner.pending !== undefined,
      schedule(callback: () => void, delay: number) {
        if (committed.current !== owner) return;
        cancel();
        owner.pending = setTimeout(() => {
          owner.pending = undefined;
          if (committed.current === owner) callback();
        }, delay);
      }
    };
  }, [owner]);
  useEffect(() => timer.cancel, [timer]);
  return timer;
}
