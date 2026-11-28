import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

/** Record explicit repository selections while preference hydration establishes the initial baseline. */
export function useTrackedRepoSelection(selectedPath: string | null, setSelectedPath: Dispatch<SetStateAction<string | null>>,
  prefsAppliedRef: MutableRefObject<boolean>, baseline: MutableRefObject<{ wsId: string; path: string | null } | null>,
  workspaceId: string, unified: boolean, push: (workspaceId: string, entry: { kind: 'repo'; path: string }) => void):
  Dispatch<SetStateAction<string | null>> {
  const selected = useRef(selectedPath);
  selected.current = selectedPath;
  return useCallback(action => {
    const next = typeof action === 'function' ? action(selected.current) : action;
    selected.current = next;
    if (!unified && prefsAppliedRef.current) {
      const previous = baseline.current;
      if (!previous || previous.wsId !== workspaceId || previous.path !== next) {
        baseline.current = { wsId: workspaceId, path: next };
        if (previous && previous.wsId === workspaceId && previous.path !== null) {
          push(workspaceId, { kind: 'repo', path: previous.path });
        }
      }
    }
    setSelectedPath(next);
  }, [setSelectedPath, prefsAppliedRef, baseline, workspaceId, unified, push]);
}
