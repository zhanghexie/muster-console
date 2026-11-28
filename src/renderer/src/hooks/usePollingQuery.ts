import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Own a sequential polling read for a committed identity. Null disables polling. */
export function usePollingQuery<T>(identity: readonly unknown[] | null, read: () => Promise<T>, delay: (value: T) => number | null): { data?: T; error?: unknown } {
  const [key, setKey] = useState(identity);
  const changed = key === null ? identity !== null : identity === null || key.length !== identity.length || key.some((v, i) => !Object.is(v, identity[i]));
  if (changed) setKey(identity);
  const currentKey = changed ? identity : key;
  const committed = useRef({ key: currentKey, read, delay });
  useLayoutEffect(() => { committed.current = { key: currentKey, read, delay }; }, [currentKey, read, delay]);
  const [result, setResult] = useState<{ key: readonly unknown[] | null; data?: T; error?: unknown }>({ key: currentKey });
  useEffect(() => {
    if (!currentKey) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      try {
        const data = await committed.current.read();
        if (!live || committed.current.key !== currentKey) return;
        setResult({ key: currentKey, data });
        const next = committed.current.delay(data);
        if (next !== null) timer = setTimeout(() => void poll(), next);
      } catch (error) {
        if (live && committed.current.key === currentKey) setResult({ key: currentKey, error });
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [currentKey]);
  return result.key === currentKey ? result : {};
}
