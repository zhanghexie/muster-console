import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { GitScopedOperations } from '../../../shared/gitOperations';
import type { GitRepoDiscoveryIssue, GitRepoSummary } from '../../../shared/types';
import { pathKey } from '../../../shared/pathKey';
import { mergeRepoList } from '../panels/gitpanel/gitPanelPure';

type Discovery = { scope: string; issues: GitRepoDiscoveryIssue[]; count: number };

/** Own the visible Git panel's cancellable, single-flight background summary queue. */
export function useGitRepoBackground({ git, scope, workspaceId, rootsRevision, active, prefsReady, loadedScope,
  listPublication, mounted, activeRef, windowFocused, scopeRef, listGenRef, membersRef, selectedRef,
  refreshStatus, setRepos, setDiscovery, setError }: {
  git: GitScopedOperations; scope: string; workspaceId: string; rootsRevision: number; active: boolean;
  prefsReady: boolean; loadedScope: string | undefined; listPublication: { generation: number; refreshSelected: boolean };
  mounted: MutableRefObject<boolean>; activeRef: MutableRefObject<boolean>; windowFocused: MutableRefObject<boolean>;
  scopeRef: MutableRefObject<string>; listGenRef: MutableRefObject<number>; membersRef: MutableRefObject<GitRepoSummary[]>;
  selectedRef: MutableRefObject<string | null>; refreshStatus: (path: string | null, quiet?: boolean) => Promise<void>;
  setRepos: Dispatch<SetStateAction<GitRepoSummary[]>>; setDiscovery: Dispatch<SetStateAction<Discovery>>;
  setError: (error: string | null) => void;
}) {
  const backgroundGen = useRef(0);
  const backgroundFlight = useRef<Promise<unknown> | null>(null);
  const backgroundTimer = useRef<number>();
  const prevActive = useRef(false);
  const cancel = useCallback(() => { backgroundGen.current++; window.clearTimeout(backgroundTimer.current); }, []);

  /** Current repo first; patch other rows in cancellable two-repo batches. */
  const refreshBackground = useCallback(async (refreshSelected = true) => {
    const gen = ++backgroundGen.current;
    window.clearTimeout(backgroundTimer.current);
    const listGen = listGenRef.current;
    const valid = () => mounted.current && activeRef.current && windowFocused.current
      && scopeRef.current === scope && backgroundGen.current === gen && listGenRef.current === listGen;
    if (!valid() || !membersRef.current.length) return;
    // Start the selected read first, but a large checkout must not block all
    // smaller repos. Initial selection is already read by the selection effect.
    if (refreshSelected) void refreshStatus(selectedRef.current, true);
    // A prior batch may already have launched Git. Wait for it instead of
    // accumulating more subprocesses when focus/visibility changes rapidly.
    await backgroundFlight.current?.catch(() => undefined);
    if (!valid()) return;
    const pending = membersRef.current.map(r => r.path);
    const pump = async (): Promise<void> => {
      if (!valid()) return;
      const paths: string[] = [];
      while (pending.length && paths.length < 2) {
        const p = pending.shift()!;
        if (pathKey(p) !== pathKey(selectedRef.current ?? '') && membersRef.current.some(r => pathKey(r.path) === pathKey(p))) paths.push(p);
      }
      if (!paths.length) return;
      const flight = git.repoSummaries(paths);
      backgroundFlight.current = flight;
      try {
        const result = await flight;
        if (!valid()) return;
        if (result.workspaceId !== workspaceId || result.rootsRevision !== rootsRevision) throw new Error('workspace repository scope changed');
        const selected = pathKey(selectedRef.current ?? '');
        const updates = new Map(result.repos.filter(r => pathKey(r.path) !== selected).map(r => [pathKey(r.path), r]));
        const failed = new Set(result.issues.filter(i => pathKey(i.path) !== selected).map(i => pathKey(i.path)));
        setRepos(prev => mergeRepoList(prev, prev.map(r => {
          const key = pathKey(r.path);
          if (failed.has(key)) return { ...r, dirty: undefined, branch: undefined, ahead: undefined, behind: undefined };
          const update = updates.get(key);
          return update ? { ...r, ...update } : r;
        }), pathKey));
        setDiscovery(prev => {
          if (prev.scope !== scope) return prev;
          const refreshed = new Set([...updates.keys(), ...failed]);
          const keep = prev.issues.filter(i => i.code !== 'GIT_STATUS' || !refreshed.has(pathKey(i.path)));
          const incoming = result.issues.filter(i => pathKey(i.path) !== selected);
          return { scope, issues: [...keep, ...incoming].slice(0, 100), count: prev.count - (prev.issues.length - keep.length) + incoming.length };
        });
      } catch (error) {
        if (valid()) setError(String(error));
      } finally {
        if (backgroundFlight.current === flight) backgroundFlight.current = null;
      }
      if (valid() && pending.length) backgroundTimer.current = window.setTimeout(() => { void pump(); }, 50);
    };
    await pump();
  }, [git, scope, workspaceId, rootsRevision, refreshStatus, setError]);

  useEffect(() => () => {
    backgroundGen.current++;
    window.clearTimeout(backgroundTimer.current);
  }, [active, scope, refreshBackground]);


  // Publish membership/selection before starting the background queue. The tree
  // remains usable while any status request is unresolved.
  useEffect(() => {
    if (active && prefsReady && loadedScope === scope && listPublication.generation) void refreshBackground(listPublication.refreshSelected);
  }, [listPublication, loadedScope, scope, active, prefsReady, refreshBackground]);


  // 切回 Git 先刷选中仓再分批更新；磁盘变更按已有防抖策略刷新。
  useEffect(() => {
    if (active && !prevActive.current) void refreshBackground(false);
    prevActive.current = active;
  }, [active, refreshBackground]);

  return { refreshBackground, cancel };
}
