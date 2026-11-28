import { useEffect, useSyncExternalStore } from 'react';

/** Per-workbench visibility snapshot shared with settings lifecycle and navigation guards. */
export function createCenterSettingsVisibility() {
  let visible = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => visible,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish(next: boolean) {
      if (visible === next) return;
      visible = next;
      listeners.forEach(listener => listener());
    }
  };
}
export type CenterSettingsVisibility = ReturnType<typeof createCenterSettingsVisibility>;
export function useCenterSettingsVisibility(store: CenterSettingsVisibility): boolean {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
/** Publish only committed center geometry and selection; rendering may be interrupted. */
export function usePublishCenterSettingsVisibility(store: CenterSettingsVisibility | undefined, visible: boolean): void {
  useEffect(() => { store?.publish(visible); }, [store, visible]);
}
