import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type QueryResult<T> = { data: T | undefined; error: unknown; loading: boolean };
type QueryKey = readonly unknown[] | null;

/** Fetch the resource identified by the key and discard results from superseded requests. */
export function useAsyncQuery<T>(
  identity: QueryKey,
  loader: (signal: AbortSignal) => T | PromiseLike<T>,
  onError?: (error: unknown) => void
): QueryResult<T> {
  const [key, setKey] = useState(identity);
  const changed = key === null ? identity !== null : identity === null ||
    key.length !== identity.length || key.some((value, index) => !Object.is(value, identity[index]));
  if (changed) setKey(identity);
  const currentKey = changed ? identity : key;

  const committed = useRef({ key: currentKey, loader, onError });
  useLayoutEffect(() => {
    committed.current = { key: currentKey, loader, onError };
  }, [currentKey, loader, onError]);

  const [result, setResult] = useState<QueryResult<T> & { key: QueryKey }>({
    key: currentKey, data: undefined, error: null, loading: currentKey !== null
  });
  useEffect(() => {
    if (currentKey === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = committed.current.loader;
    const isCurrent = (): boolean => !signal.aborted && committed.current.key === currentKey;
    setResult(previous => ({ ...previous, key: currentKey, loading: true }));
    const fail = (error: unknown): void => {
      if (!isCurrent()) return;
      setResult(previous => ({ ...previous, key: currentKey, error, loading: false }));
      committed.current.onError?.(error);
    };
    try {
      Promise.resolve(load(signal)).then(
        data => { if (isCurrent()) setResult({ key: currentKey, data, error: null, loading: false }); },
        fail
      );
    } catch (error) {
      fail(error);
    }
    return () => controller.abort();
  }, [currentKey]);

  if (currentKey === null) return { data: result.data, error: result.error, loading: false };
  if (result.key !== currentKey) return { data: result.data, error: result.error, loading: true };
  return result;
}
