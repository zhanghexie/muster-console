import { useSyncExternalStore } from 'react';
import type { UpdaterStatus } from '../../shared/updater';

let snapshot: UpdaterStatus | null = null;
let disconnect: (() => void) | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!disconnect) {
    let active = true;
    let receivedUpdate = false;
    const publish = (status: UpdaterStatus): void => {
      snapshot = status;
      listeners.forEach(change => change());
    };
    const off = window.api.on('updater:status', status => {
      receivedUpdate = true;
      publish(status);
    });
    void window.api.updater.getState().then(status => {
      if (active && !receivedUpdate) publish(status);
    }).catch(error => console.warn('[updater] could not read update status:', error));
    disconnect = () => {
      active = false;
      off();
      snapshot = null;
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}

export function useUpdaterStatus(): UpdaterStatus | null {
  return useSyncExternalStore(subscribe, () => snapshot);
}
