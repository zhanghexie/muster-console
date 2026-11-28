import { useEffect, useRef, type MutableRefObject } from 'react';
import type { WorkspaceFileRef } from '../../../shared/types';
import { workspaceFileKey } from '../../../shared/workspaceRoots';
import type { RightWorkspaceBridge } from '../rightWorkspace';
import { useHistoryWsId, usePanelHistory } from '../panelHistory';

/** Record the previous standalone file when navigation changes within one workspace. */
export function useFilesPanelHistory(bridge: MutableRefObject<RightWorkspaceBridge | null>, path: string | null,
  fileRef: WorkspaceFileRef | null, isDir: boolean, external: boolean): void {
  const { pushRight } = usePanelHistory();
  const workspaceId = useHistoryWsId();
  const previous = useRef<{ wsId: string; path: string | null; external: boolean; fileRef?: WorkspaceFileRef; isFile: boolean } | null>(null);
  useEffect(() => {
    if (bridge.current) return;
    const before = previous.current;
    previous.current = { wsId: workspaceId, path, external, fileRef: fileRef ?? undefined, isFile: path != null && !isDir };
    if (!before || before.wsId !== workspaceId) return;
    const key = (value?: WorkspaceFileRef | null) => value ? JSON.stringify([value.workspaceId, workspaceFileKey(value)]) : null;
    if (before.path === path && before.external === external && key(before.fileRef) === key(fileRef)) return;
    if (before.isFile && before.path != null) pushRight(workspaceId, { kind: 'file', path: before.path, external: before.external, fileRef: before.fileRef });
  }, [path, fileRef, isDir, external, workspaceId, pushRight, bridge]);
}
