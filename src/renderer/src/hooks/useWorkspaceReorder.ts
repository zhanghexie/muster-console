import { useMemo, useState } from 'react';
import { useDomEvent } from './useDomEvent';
import { useWorkspaceReorderGesture } from './useWorkspaceReorderGesture';
import type { WorkspaceInfo } from '../../../shared/types';

export const WORKSPACE_ORDER_KEY = 'muster.workspaceOrder.v1';
export { WORKSPACE_SORT_HOLD_MS } from './useWorkspaceReorderGesture';
function readOrder(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(WORKSPACE_ORDER_KEY) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : [];
  } catch { return []; }
}

/** 本机列表偏好，不改变工作区登记/激活；Pointer Events 共用鼠标、触控与触笔路径。 */
export function useWorkspaceReorder(workspaces: WorkspaceInfo[], disabled: boolean, expand: () => void) {
  const [saved, setSaved] = useState(readOrder);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const order = useMemo(() => {
    const ids = new Set(workspaces.map(w => w.id));
    const known = (draft ?? saved).filter(id => ids.has(id));
    return [...known, ...workspaces.filter(w => !known.includes(w.id)).map(w => w.id)];
  }, [workspaces, saved, draft]);
  const ordered = useMemo(() => order.map(id => workspaces.find(workspace => workspace.id === id)!), [order, workspaces]);
  function save(ids: string[]) {
    setSaved(ids);
    try { localStorage.setItem(WORKSPACE_ORDER_KEY, JSON.stringify(ids)); setSaveFailed(false); }
    catch { setSaveFailed(true); }
  }
  const gesture = useWorkspaceReorderGesture(workspaces, disabled, expand, order, setDraft, save);
  useDomEvent(window, 'storage', (event: StorageEvent) => {
    if (event.key === WORKSPACE_ORDER_KEY) setSaved(readOrder());
  });
  return { ordered, saveFailed, ...gesture };
}
