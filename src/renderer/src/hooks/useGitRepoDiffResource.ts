import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { GitScopedOperations } from '../../../shared/gitOperations';
import type { GitRepoStatus } from '../../../shared/types';
import { isStaged } from '../panels/gitpanel/gitPanelPure';
import { useScopedState } from './useScopedState';

/** Own the selected file's Git diff request and its retained visible snapshot. */
export function useGitRepoDiffResource({ git, active, scope, selectedPath, selectedFile, diffStaged, status,
  mounted, activeRef, scopeRef, diffGenRef, setError }: {
  git: GitScopedOperations; active: boolean; scope: string; selectedPath: string | null; selectedFile: string | null;
  diffStaged: boolean; status: GitRepoStatus | null; mounted: MutableRefObject<boolean>; activeRef: MutableRefObject<boolean>;
  scopeRef: MutableRefObject<string>; diffGenRef: MutableRefObject<number>; setError: (error: string | null) => void;
}) {
  const diffSelection = JSON.stringify([selectedPath, selectedFile, diffStaged]);
  const diffSelectionRef = useRef(diffSelection);
  if (diffSelectionRef.current !== diffSelection) { diffSelectionRef.current = diffSelection; diffGenRef.current++; }
  const [diffSnapshot, setDiffSnapshot] = useState<{ scope: string; selection: string; value: string } | null>(null);
  const visibleDiff = diffSnapshot?.scope === scope && diffSnapshot.selection === diffSelection ? diffSnapshot : null;
  const [diffLoading, setDiffLoading] = useScopedState([active], false);
  const clearDiff = useCallback(() => setDiffSnapshot(null), []);

  const loadDiff = useCallback(
    async (repoPath: string, filePath: string, staged: boolean, untracked?: boolean) => {
      if (!mounted.current || !activeRef.current || scopeRef.current !== scope) return;
      const gen = ++diffGenRef.current;
      const selection = diffSelectionRef.current;
      setDiffLoading(true);
      try {
        const res = await git.diff(repoPath, filePath, staged, untracked);
        if (diffGenRef.current !== gen || !activeRef.current) return;
        setDiffSnapshot({ scope, selection, value: res.diff });
      } catch (err) {
        if (diffGenRef.current !== gen || !activeRef.current) return;
        setDiffSnapshot(null);
        setError(String(err));
      } finally {
        if (diffGenRef.current === gen) setDiffLoading(false);
      }
    },
    [git, scope, setError]
  );


  // 选中文件 → diff
  useEffect(() => {
    if (!active) return;
    const file = status?.files.find((f) => f.path === selectedFile);
    if (!selectedPath || !file) {
      diffGenRef.current++;
      setDiffSnapshot(null);
      setDiffLoading(false);
      return;
    }
    const staged = diffStaged && isStaged(file);
    // 渲染层已持有 status，直接判断未跟踪传给主进程，避免主进程再跑一次 status
    const untracked = file.index === '?' || file.working_dir === '?';
    void loadDiff(selectedPath, file.path, staged, untracked);
  }, [active, selectedPath, selectedFile, diffStaged, status, loadDiff]);


  return { visibleDiff, diffLoading, setDiffLoading, clearDiff, loadDiff };
}
