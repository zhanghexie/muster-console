import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import { parseHiddenView, type HiddenView } from '../../../shared/workspaceUiPersist';
import { parseRepoSort, type RepoSort } from '../panels/gitpanel/gitPanelPure';
import type { WorkspaceFilePatchOutcome } from './useWorkspaceFile';

/** Owns workspace Git preferences and the commit-to-microtask hydration barrier. */
export function useGitPreferenceHydration({ ready, cfgRef, patch, historyWsId, fixedRepoPath, resourceRepo }: {
  ready: boolean;
  cfgRef: MutableRefObject<WorkspaceFileConfig>;
  patch: (partial: Partial<WorkspaceFileConfig>) => Promise<WorkspaceFilePatchOutcome>;
  historyWsId: string;
  fixedRepoPath?: string;
  resourceRepo?: string;
}) {
  const [selectedPath, setSelectedPath] = useState<string | null>(fixedRepoPath ?? null);
  const prefsAppliedRef = useRef(false);
  const savedRepoRef = useRef<string | null>(null);
  const repoNavBaselineRef = useRef<{ wsId: string; path: string | null } | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [hiddenView, setHiddenView] = useState<HiddenView>('exclude');
  const [repoListOpen, setRepoListOpen] = useState(true);
  const [repoSort, setRepoSort] = useState<RepoSort>('name');
  const [hydratedScope, setHydratedScope] = useState<string | null>(null);
  const hydrated = ready && hydratedScope === historyWsId;

  useEffect(() => {
    prefsAppliedRef.current = false;
    if (!ready) { setHydratedScope(null); return; }
    let live = true;
    const git = cfgRef.current?.git ?? {};
    const saved = fixedRepoPath ?? git.selectedRepo ?? null;
    savedRepoRef.current = saved;
    repoNavBaselineRef.current = { wsId: historyWsId, path: saved };
    setSelectedPath(saved);
    setPinned(Array.isArray(git.pinnedRepos) ? git.pinnedRepos : []);
    setHidden(Array.isArray(git.hiddenRepos) ? git.hiddenRepos : []);
    setRepoListOpen(git.repoListOpen !== false);
    setHiddenView(parseHiddenView(git.hiddenView));
    setRepoSort(parseRepoSort(git.repoSort));
    setHydratedScope(historyWsId);
    queueMicrotask(() => { if (live) prefsAppliedRef.current = true; });
    return () => { live = false; prefsAppliedRef.current = false; };
  }, [ready, historyWsId, cfgRef, fixedRepoPath]);

  // Resource tabs select their repository after hydration has applied its saved snapshot.
  useEffect(() => { if (resourceRepo) setSelectedPath(resourceRepo); }, [resourceRepo, ready]);

  useEffect(() => {
    if (hydrated && hidden.length === 0 && hiddenView !== 'exclude') {
      setHiddenView('exclude');
      void patch({ git: { hiddenView: 'exclude' } });
    }
  }, [hydrated, hidden.length, hiddenView, patch]);

  return { hydrated, selectedPath, setSelectedPath, prefsAppliedRef, savedRepoRef, repoNavBaselineRef,
    pinned, setPinned, hidden, setHidden, hiddenView, setHiddenView, repoListOpen, setRepoListOpen, repoSort, setRepoSort };
}
