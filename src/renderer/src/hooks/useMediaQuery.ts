import { useMemo, useSyncExternalStore } from 'react';

/** Read and subscribe to a browser media query as one external snapshot. */
export function useMediaQuery(query: string): boolean {
  const media = useMemo(() => typeof window.matchMedia === 'function' ? window.matchMedia(query) : null, [query]);
  const source = useMemo(() => ({
    subscribe(onChange: () => void): () => void {
      media?.addEventListener('change', onChange);
      return () => media?.removeEventListener('change', onChange);
    },
    read: () => media?.matches ?? false
  }), [media]);
  return useSyncExternalStore(source.subscribe, source.read, () => false);
}
