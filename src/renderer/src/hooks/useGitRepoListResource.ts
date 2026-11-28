import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { GitRepoDiscoveryIssue, GitRepoSummary, WorkspaceRoot } from '../../../shared/types';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import type { WorkspaceFilePatchOutcome } from './useWorkspaceFile';
import { pathKey } from '../../../shared/pathKey';
import { mergeRepoList } from '../panels/gitpanel/gitPanelPure';
import { useScopedState } from './useScopedState';
import type { GitNavigationChannel } from '../panels/gitpanel/gitNavigationChannel';

/** Own workspace repository discovery and the current directory snapshot. */
export function useGitRepoListResource({ active, prefsReady, scope, workspaceId, rootsRevision, workspacePath, workspaceRoots,
  defaultRootId, requestedPaths, fixedRepoPath, mounted, activeRef, scopeRef, listGenRef, selectedRef, savedRepoRef,
  cancelBackgroundRef, navigationKey, navigationChannel, patch, setSelectedPath, setError }: {
  active: boolean; prefsReady: boolean; scope: string; workspaceId: string; rootsRevision: number; workspacePath: string;
  workspaceRoots?: readonly WorkspaceRoot[]; defaultRootId?: string; requestedPaths: string[]; fixedRepoPath?: string;
  mounted: MutableRefObject<boolean>; activeRef: MutableRefObject<boolean>; scopeRef: MutableRefObject<string>;
  listGenRef: MutableRefObject<number>; selectedRef: MutableRefObject<string | null>; savedRepoRef: MutableRefObject<string | null>;
  cancelBackgroundRef: MutableRefObject<() => void>; navigationKey?: string; navigationChannel?: GitNavigationChannel; patch: (partial: Partial<WorkspaceFileConfig>) => Promise<WorkspaceFilePatchOutcome>;
  setSelectedPath: Dispatch<SetStateAction<string | null>>; setError: (error: string | null) => void;
}) {
  const [repos, setRepos] = useState<GitRepoSummary[]>([]);
  const [listLoading, setListLoading] = useScopedState([active], false);
  const requestedKey = JSON.stringify(requestedPaths);
  const [loadedRequestedKey, setLoadedRequestedKey] = useState<string | null>(null);
  const [loadedScope, setLoadedScope] = useState<string>();
  const [listPublication, setListPublication] = useState({ generation: 0, refreshSelected: false });
  const [discovery, setDiscovery] = useState<{ scope: string; issues: GitRepoDiscoveryIssue[]; count: number }>({ scope, issues: [], count: 0 });
  const currentRepos = loadedScope === scope ? repos : [];
  const membersRef = useRef(currentRepos);
  membersRef.current = currentRepos;

  const refreshList = useCallback(
    async (quiet = false, forceRescan = false) => {
      if (!mounted.current || !activeRef.current || scopeRef.current !== scope) return;
      cancelBackgroundRef.current();
      if (!quiet) setListLoading(true);
      const gen = ++listGenRef.current;
      try {
        const result = await window.api.git.listRepoLocations(forceRescan, workspaceId,
          [...JSON.parse(requestedKey), selectedRef.current || savedRepoRef.current].filter(Boolean));
        // 过期响应丢弃：更新的列表请求已在飞行中
        if (listGenRef.current !== gen || !activeRef.current) return;
        if (result.workspaceId !== workspaceId || result.rootsRevision !== rootsRevision) throw new Error('workspace repository scope changed');
        const known = new Map(membersRef.current.map(repo => [pathKey(repo.path), repo]));
        const list = result.repos.map(location => {
          const previous = known.get(pathKey(location.path));
          return previous && previous.rootId === location.rootId ? { ...previous, ...location } : location;
        });
        setDiscovery({ scope, issues: result.issues, count: result.issueCount });
        setLoadedRequestedKey(requestedKey);
        setLoadedScope(scope);
        if (!quiet) setError(null);
        setRepos((prev) => mergeRepoList(prev, list, pathKey));
        setListPublication(value => ({ generation: value.generation + 1,
          refreshSelected: known.has(pathKey(selectedRef.current ?? '')) }));
        setSelectedPath((prev) => {
          if (scopeRef.current !== scope || listGenRef.current !== gen) return prev;
          if (fixedRepoPath) return fixedRepoPath;
          if (prev && list.some((r) => pathKey(r.path) === pathKey(prev))) return prev;
          const saved = savedRepoRef.current;
          if (saved) {
            const match = list.find((r) => pathKey(r.path) === pathKey(saved));
            if (match) return match.path;
            savedRepoRef.current = null;
            void patch({ git: { selectedRepo: null } });
          }
          if (!workspaceRoots || workspaceRoots.length <= 1) return list[0]?.path ?? null;
          const exact = list.find(r => r.rootId === defaultRootId && pathKey(r.path) === pathKey(workspacePath));
          const candidates = list.filter(r => r.rootId === defaultRootId && !r.worktree);
          return exact?.path ?? (candidates.length === 1 ? candidates[0].path : null);
        });
      } catch (err) {
        if (listGenRef.current === gen && activeRef.current) {
          setLoadedRequestedKey(requestedKey); setLoadedScope(scope); setRepos([]);
          setDiscovery({ scope, issues: [], count: 0 });
          setError(String(err));
        }
      } finally {
        if (listGenRef.current === gen) setListLoading(false);
      }
    },
    [requestedKey, scope, workspaceId, rootsRevision, workspacePath, workspaceRoots, defaultRootId, pathKey, patch, savedRepoRef, setSelectedPath, setError, fixedRepoPath]
  );


  // 初次 / 切工作区 / 手动刷新列表（等 workspace.json 偏好就绪后再拉）
  const [initialRead] = useScopedState([active, prefsReady, scope, requestedKey, refreshList], () => ({ started: false }));
  useEffect(() => {
    if (prefsReady && active && (loadedScope !== scope || loadedRequestedKey !== requestedKey) && !initialRead.started) {
      // Promise completion can precede React committing the loaded scope. Keep
      // this owner's first read marked as started through that commit gap.
      initialRead.started = true;
      void refreshList();
    }
    // Navigation is acknowledged by the same committed directory owner, which
    // also retries it when an in-flight discovery publishes or the command changes.
    navigationChannel?.publish();
    return () => {
      // The request lifetime is disposed first during unmount/StrictMode replay.
      // Ordinary dependency changes must keep the commit-gap guard intact.
      if (!mounted.current) initialRead.started = false;
    };
  }, [refreshList, prefsReady, workspaceId, active, loadedScope, scope, loadedRequestedKey, requestedKey,
    listLoading, repos, navigationKey, navigationChannel, initialRead]);


  return { currentRepos, membersRef, setRepos, discovery, setDiscovery, loadedScope, listPublication,
    listLoading: listLoading || loadedRequestedKey !== requestedKey || loadedScope !== scope, refreshList };
}
