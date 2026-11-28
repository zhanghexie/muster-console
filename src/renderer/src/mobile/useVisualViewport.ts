import { useMemo, useSyncExternalStore } from 'react';

type Viewport = { h: number; top: number };

const noViewport = (): null => null;

/** Read the viewport that remains visible above the browser's software keyboard. */
export function useVisualViewport(): Viewport | null {
  const source = useMemo(() => {
    const viewport = window.visualViewport;
    let snapshot: Viewport | null = null;
    return {
      read(): Viewport | null {
        if (!viewport) return null;
        if (!snapshot || snapshot.h !== viewport.height || snapshot.top !== viewport.offsetTop) {
          snapshot = { h: viewport.height, top: viewport.offsetTop };
        }
        return snapshot;
      },
      subscribe(onChange: () => void): () => void {
        viewport?.addEventListener('resize', onChange);
        viewport?.addEventListener('scroll', onChange);
        return () => {
          viewport?.removeEventListener('resize', onChange);
          viewport?.removeEventListener('scroll', onChange);
        };
      }
    };
  }, []);
  return useSyncExternalStore(source.subscribe, source.read, noViewport);
}
