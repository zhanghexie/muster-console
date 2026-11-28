import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import type { GitScopedOperations } from '../../../shared/gitOperations';
import type { GitRepoStatus, GitRepoSummary } from '../../../shared/types';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import type { WorkspaceFilePatchOutcome } from './useWorkspaceFile';
import { pathKey } from '../../../shared/pathKey';
import { isStaged, isUnstaged, mergeRepoList, PATCH_REPO_DEBOUNCE_MS, type DetailTab } from '../panels/gitpanel/gitPanelPure';
import { useScopedState } from './useScopedState';

/** Own selected repository status reads, selection preference writes and their debounce. */
export function useGitRepoStatusResource({ git, active, prefsReady, scope, selectedPath, selectionAllowed, mounted,
  activeRef, scopeRef, selectedRef, statusGenRef, membersRef, pendingChangeRelRef, savedRepoRef, prefsAppliedRef,
  fixedRepoPath, resetDiffRef, patch, setSelectedPath, clearSelectedRepo, setError, setDetailTab, setBranchPopOpen,
  setSelectedFile, setDiffStaged, setRepos, t }: {
  git: GitScopedOperations; active: boolean; prefsReady: boolean; scope: string; selectedPath: string | null;
  selectionAllowed: boolean; mounted: MutableRefObject<boolean>; activeRef: MutableRefObject<boolean>; scopeRef: MutableRefObject<string>;
  selectedRef: MutableRefObject<string | null>; statusGenRef: MutableRefObject<number>; membersRef: MutableRefObject<GitRepoSummary[]>;
  pendingChangeRelRef: MutableRefObject<{ repo: string; rel: string } | null>; savedRepoRef: MutableRefObject<string | null>;
  prefsAppliedRef: MutableRefObject<boolean>; fixedRepoPath?: string; resetDiffRef: MutableRefObject<(stopLoading: boolean) => void>;
  patch: (partial: Partial<WorkspaceFileConfig>) => Promise<WorkspaceFilePatchOutcome>;
  setSelectedPath: Dispatch<SetStateAction<string | null>>; clearSelectedRepo: (badPath?: string) => void;
  setError: (error: string | null) => void; setDetailTab: (tab: DetailTab) => void;
  setBranchPopOpen: Dispatch<SetStateAction<boolean>>; setSelectedFile: Dispatch<SetStateAction<string | null>>;
  setDiffStaged: Dispatch<SetStateAction<boolean>>; setRepos: Dispatch<SetStateAction<GitRepoSummary[]>>; t: TFunction;
}) {
  const [statusSnapshot, setStatusSnapshot] = useState<{ scope: string; repo: string | null; value: GitRepoStatus | null }>({ scope, repo: selectedPath, value: null });
  const setStatus = useCallback<Dispatch<SetStateAction<GitRepoStatus | null>>>(action => {
    setStatusSnapshot(prev => ({ scope, repo: selectedRef.current, value: typeof action === 'function'
      ? action(prev.scope === scope && prev.repo === selectedRef.current ? prev.value : null) : action }));
  }, [scope]);
  const status = statusSnapshot.scope === scope && statusSnapshot.repo === selectedPath ? statusSnapshot.value : null;
  const [statusLoading, setStatusLoading] = useScopedState([active], false);
  const [statusRead, setStatusRead] = useState<{ scope: string; repo: string | null; error: string | null; at: number | null }>({ scope, repo: selectedPath, error: null, at: null });
  const selectionRef = useRef(selectedPath);
  if (selectionRef.current !== selectedPath) { selectionRef.current = selectedPath; statusGenRef.current++; }

  const refreshStatus = useCallback(
    async (repoPath: string | null, quiet = false) => {
      // A completed action can invoke an old callback after the user selects
      // another repo. Such callbacks must not cancel or publish its status.
      if (!mounted.current || !activeRef.current || scopeRef.current !== scope
        || pathKey(repoPath ?? '') !== pathKey(selectedRef.current ?? '')) return;
      if (!repoPath || !membersRef.current.some(r => pathKey(r.path) === pathKey(repoPath))) {
        statusGenRef.current++;
        setStatus(null);
        setStatusLoading(false);
        return;
      }
    const gen = ++statusGenRef.current;
    setStatusLoading(true);
    try {
      const st = await git.status(repoPath);
      if (statusGenRef.current !== gen || !activeRef.current || scopeRef.current !== scope
        || pathKey(repoPath) !== pathKey(selectedRef.current ?? '')) return;
      setStatusSnapshot({ scope, repo: selectedRef.current, value: st });
      setStatusRead({ scope, repo: repoPath, error: null, at: Date.now() });
      const pending = pendingChangeRelRef.current;
      if (pending && pathKey(pending.repo) === pathKey(repoPath)) {
        const hit = st.files.find((f) => f.path.replace(/\\/g, '/') === pending.rel);
        if (hit) {
          setSelectedFile(hit.path);
          setDiffStaged(isStaged(hit) && !isUnstaged(hit));
          setDetailTab('work');
        }
        pendingChangeRelRef.current = null;
      }
      if (!quiet) setError(null);
      setRepos((prev) => {
        const k = pathKey(repoPath);
        let changed = false;
        const next = prev.map((r) => {
          if (pathKey(r.path) !== k) return r;
          const updated = {
            ...r,
            dirty: st.files.length > 0,
            branch: st.branch,
            ahead: st.ahead,
            behind: st.behind
          };
          // 仅当摘要字段真变时返回新对象，否则复用旧引用让下游 useMemo 命中缓存
          if (
            r.dirty === updated.dirty &&
            r.branch === updated.branch &&
            r.ahead === updated.ahead &&
            r.behind === updated.behind
          ) {
            return r;
          }
          changed = true;
          return updated;
        });
        return changed ? next : prev;
      });
    } catch (err) {
      if (statusGenRef.current !== gen || !activeRef.current || scopeRef.current !== scope
        || pathKey(repoPath) !== pathKey(selectedRef.current ?? '')) return;
      setRepos(prev => mergeRepoList(prev, prev.map(repo => pathKey(repo.path) === pathKey(repoPath)
        ? { ...repo, dirty: undefined, branch: undefined, ahead: undefined, behind: undefined } : repo), pathKey));
      const msg = String(err);
      setStatusRead(prev => ({ scope, repo: repoPath, error: msg,
        at: prev.scope === scope && prev.repo === repoPath ? prev.at : null }));
      // 过期选中项：清掉，避免反复 status 刷主进程日志（主进程消息已 t()，比较用同词条保证双语命中）
      if (msg.includes(t('未知仓库')) || msg.includes(t('不是 git 仓库'))) {
        setSelectedPath((prev) => (prev && pathKey(prev) === pathKey(repoPath) ? null : prev));
        setStatus(null);
        clearSelectedRepo(repoPath);
      }
      if (!quiet) setError(msg);
    } finally {
      if (statusGenRef.current === gen) setStatusLoading(false);
    }
  }, [git, scope, setStatus, pathKey, clearSelectedRepo, setSelectedPath, setError, setDetailTab, t]);



  // 选中仓变化：重置详情 + 拉新 status；selectedRepo 持久化（同步写盘的 patch IPC）防抖 500ms，
  // 快速连续切仓只写最终值，点击路径上纯 setState
  const selectionBaseline = useRef('');
  useEffect(() => {
    // Ref hydration finishes in a microtask without causing a render. Reads must
    // follow ready/selection; otherwise a restored selection can miss status forever.
    if (!prefsReady || !active) return;
    if (selectedPath && selectionAllowed) {
      savedRepoRef.current = selectedPath;
      const identity = JSON.stringify([scope, selectedPath]);
      if (selectionBaseline.current !== identity) {
        selectionBaseline.current = identity;
        setSelectedFile(null); resetDiffRef.current(false); setBranchPopOpen(false); setStatus(null);
      }
      // 立即丢弃旧仓 status：分支条先用列表摘要（branch/dirty 徽标）乐观垫上，status 回来再校正
      setStatusLoading(true);
      void refreshStatus(selectedPath);
      const timer = window.setTimeout(() => {
        if (prefsAppliedRef.current && !fixedRepoPath) void patch({ git: { selectedRepo: selectedPath } });
      }, PATCH_REPO_DEBOUNCE_MS);
      return () => window.clearTimeout(timer);
    }
    setStatus(null); setStatusLoading(false); resetDiffRef.current(true); setSelectedFile(null);
    if (selectedPath) return;
    savedRepoRef.current = null;
    const timer = window.setTimeout(() => {
      if (prefsAppliedRef.current && !fixedRepoPath) void patch({ git: { selectedRepo: null } });
    }, PATCH_REPO_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [active, prefsReady, selectedPath, selectionAllowed, refreshStatus, patch, savedRepoRef, setStatus, setBranchPopOpen, prefsAppliedRef, scope, fixedRepoPath, resetDiffRef]);


  return { status, statusLoading, statusRead, setStatus, setStatusLoading, refreshStatus };
}
