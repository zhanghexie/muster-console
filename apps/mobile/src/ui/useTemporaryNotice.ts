import { useLayoutEffect, useState } from 'react';

// A replacement gets its own expiry. Unmounting cancels the outstanding callback.
export function useTemporaryNotice<T>(duration: number) {
  const [notice, setNotice] = useState<T>();
  useLayoutEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), duration);
    return () => clearTimeout(timer);
  }, [duration, notice]);
  return [notice, setNotice] as const;
}
