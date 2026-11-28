import { useCallback, useEffect } from 'react';
import { useScopedState } from './useScopedState';

type Decision<Result> = { resolve(result: Result): void };

/** Own a dialog's outstanding decision and settle it when its scope closes. */
export function usePendingDecision<Value, Result>(scope: unknown, dismissed: Result): {
  value: Value | null;
  request(value: Value): Promise<Result>;
  settle(result: Result): void;
} {
  const [owner] = useScopedState([scope, dismissed], () => ({ active: false, pending: null as Decision<Result> | null }));
  const [value, setValue] = useScopedState<Value | null>([owner], null);
  const settle = useCallback((result: Result) => {
    const decision = owner.pending;
    if (!decision) return;
    owner.pending = null;
    if (owner.active) setValue(null);
    decision.resolve(result);
  }, [owner, setValue]);
  const request = useCallback((next: Value): Promise<Result> => {
    if (!owner.active) return Promise.resolve(dismissed);
    owner.pending?.resolve(dismissed);
    return new Promise(resolve => {
      owner.pending = { resolve };
      setValue(next);
    });
  }, [owner, dismissed, setValue]);

  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
      settle(dismissed);
    };
  }, [owner, dismissed, settle]);

  return { value, request, settle };
}
