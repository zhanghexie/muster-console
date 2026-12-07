import { useSyncExternalStore } from 'react';
import type { RightWorkspaceModel } from '../../shared/rightWorkspace';
import type { WorkspaceFileRef } from '../../shared/types';

export type PaletteRightTarget =
  | { kind: 'tab'; id: string; contentKey: string }
  | { kind: 'bookmark'; url: string }
  | { kind: 'file'; fileRef: WorkspaceFileRef; line?: number };

interface PaletteRightWorkspace {
  model: RightWorkspaceModel;
  bookmarkError: string | null;
  open: (target: PaletteRightTarget, beside: boolean) => Promise<boolean>;
}

let current: PaletteRightWorkspace | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const readPaletteRightWorkspace = () => current;

export function publishPaletteRightWorkspace(snapshot: PaletteRightWorkspace): () => void {
  current = snapshot;
  listeners.forEach(listener => listener());
  return () => {
    if (current !== snapshot) return;
    current = null;
    listeners.forEach(listener => listener());
  };
}

export const usePaletteRightWorkspace = () => useSyncExternalStore(subscribe, readPaletteRightWorkspace);
