import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { GitScopedOperations } from '../../../shared/gitOperations';
import type { GitGraphBranch, GitGraphCommit } from '../../../shared/types';
import { appendCommits, emptyGraphState, type GraphRow } from '../panels/gitGraphLayout';

const PAGE = 80;
function maxColumns(rows: GraphRow[]): number {
  let max = 0;
  for (const row of rows) {
    max = Math.max(max, row.col + 1);
    for (const link of [...row.topLinks, ...row.bottomLinks]) max = Math.max(max, link.from + 1, link.to + 1);
  }
  return max;
}

/** Own paged history, incremental graph and warm refresh for a repository identity. */
export function useGitHistoryResource({ git, active, historyKey, repoPath, scope, selected, setLocalBranches, resetSelection }: {
  git: GitScopedOperations; active: boolean; historyKey: string; repoPath: string; scope: string; selected: string | null;
  setLocalBranches: Dispatch<SetStateAction<string[]>>; resetSelection: () => void;
}) {
  const [commits, setCommits] = useState<GitGraphCommit[]>([]);
  const [branchHeads, setBranchHeads] = useState<GitGraphBranch[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [graphRows, setGraphRows] = useState<GraphRow[]>([]);
  const [graphColumns, setGraphColumns] = useState(0);
  const graphState = useRef(emptyGraphState());
  const generation = useRef(0), loadingMore = useRef<number | null>(null), refreshing = useRef<number | null>(null);
  const loaded = useRef<string>();
  const current = useRef({ active, historyKey, commits, selected });
  current.current = { active, historyKey, commits, selected };
  const replace = useCallback((next: GitGraphCommit[]) => {
    setCommits(next);
    const { newRows, state } = appendCommits(next.map(commit => ({ hash: commit.sha, parents: commit.parents.map(parent => parent.sha) })), emptyGraphState());
    graphState.current = state;
    setGraphRows(newRows); setGraphColumns(maxColumns(newRows));
  }, []);
  useEffect(() => {
    if (!active) { setLoading(false); return; }
    const request = ++generation.current;
    const warm = loaded.current === historyKey;
    const valid = () => generation.current === request && current.current.active && current.current.historyKey === historyKey;
    refreshing.current = request;
    setLoading(!warm); setError(null);
    if (!warm) {
      loaded.current = undefined; resetSelection(); setBranchHeads([]); setHasMore(false); replace([]);
    }
    void git.listBranches(repoPath).then(list => {
      if (valid()) setLocalBranches(list.local.map(branch => branch.name));
    }).catch(() => { if (valid() && !warm) setLocalBranches([]); });
    void git.log(repoPath, 0, PAGE, scope).then(page => {
      if (!valid()) return;
      loaded.current = historyKey;
      setBranchHeads(page.branchHeads);
      const previous = current.current.commits;
      const samePrefix = warm && (page.hasMore || previous.length === page.commits.length) &&
        page.commits.every((commit, index) => previous[index]?.sha === commit.sha);
      if (samePrefix && previous.length > page.commits.length) return;
      setHasMore(page.hasMore);
      if (samePrefix) return;
      replace(page.commits);
      if (current.current.selected && !page.commits.some(commit => commit.sha === current.current.selected)) resetSelection();
    }).catch(err => { if (valid()) setError(String(err)); }).finally(() => {
      if (refreshing.current === request) refreshing.current = null;
      if (valid()) setLoading(false);
    });
    return () => { generation.current++; };
  }, [repoPath, active, scope, git, historyKey, replace, resetSelection, setLocalBranches]);
  const loadMore = useCallback(() => {
    const request = generation.current;
    if (!active || loadingMore.current === request || refreshing.current === request || !hasMore) return;
    const valid = () => generation.current === request && current.current.active && current.current.historyKey === historyKey;
    loadingMore.current = request;
    void git.log(repoPath, commits.length, PAGE, scope).then(page => {
      if (!valid()) return;
      setCommits(previous => {
        const seen = new Set(previous.map(commit => commit.sha));
        const fresh = page.commits.filter(commit => !seen.has(commit.sha));
        if (fresh.length) {
          const { newRows, state } = appendCommits(fresh.map(commit => ({ hash: commit.sha, parents: commit.parents.map(parent => parent.sha) })), graphState.current);
          graphState.current = state;
          setGraphRows(rows => { const all = [...rows, ...newRows]; setGraphColumns(maxColumns(all)); return all; });
        }
        return [...previous, ...fresh];
      });
      setBranchHeads(page.branchHeads); setHasMore(page.hasMore);
    }).catch(err => { if (valid()) setError(String(err)); }).finally(() => {
      if (loadingMore.current === request) loadingMore.current = null;
    });
  }, [git, active, hasMore, commits.length, historyKey, repoPath, scope]);
  return { commits, branchHeads, hasMore, loading, error, graphRows, graphColumns, historyReady: loaded.current === historyKey, loadMore };
}
