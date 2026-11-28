import { useEffect } from 'react';
import { useScopedState } from './useScopedState';

/** Keep a browser object URL for the current file and revoke it on replacement. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [current, setCurrent] = useScopedState<string | null>([blob], null);
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setCurrent(url);
    return () => URL.revokeObjectURL(url);
  }, [blob, setCurrent]);
  return current;
}
