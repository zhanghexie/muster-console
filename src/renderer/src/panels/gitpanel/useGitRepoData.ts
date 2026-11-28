import { useGitRepoRequestLifetime } from '../../hooks/useGitRepoRequestLifetime';
import { useGitRepoBackground } from '../../hooks/useGitRepoBackground';
import { useGitRepoListResource } from '../../hooks/useGitRepoListResource';
import { useGitRepoDiffResource } from '../../hooks/useGitRepoDiffResource';
import { useGitRepoStatusResource } from '../../hooks/useGitRepoStatusResource';
import { useIpcEvent } from '../../hooks/useIpcEvent';
import { useScheduledTimeout } from '../../hooks/useScheduledTimeout';
import { useDomEvent } from '../../hooks/useDomEvent';
import { useInterval } from '../../hooks/useInterval';
import { useScopedState } from '../../hooks/useScopedState';
/**
 * GitPanel 数据层（2026-09-26 GitPanel.tsx → gitpanel/ 拆分，行为保持）：
 * 按职责组合仓库目录、status、diff 与后台摘要资源，处理 fs:changed 和窗口焦点刷新。
 * 初次/手动先发布目录；选中仓与其他仓的小批次状态查询独立推进：
 * - refreshList 过期响应丢弃（listGenRef）；refreshStatus 过期丢弃 + 未知仓库清理（statusGenRef）；
 * - fs status 刷新 1.5s 最小间隔节流、列表刷新 800ms 防抖、空路径信号 10s 冷却；
 * - fs/focus 为事件注册类 effect，随本 hook 前置注册（事件异步触发，注册顺序无观测差异）。
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { createScopedGit } from './GitWorkspaceScope';
import { useTranslation } from 'react-i18next';
import type {
  FsChangedPayload,
  GitFileChange,
  GitRepoStatus,
  GitRepoSummary,
  GitRepoDiscoveryIssue,
  WorkspaceRoot
} from '../../../../shared/types';
import { shouldRefreshRepoList } from '../../../../shared/gitRefreshSignal';
import { pathKey } from '../../../../shared/pathKey';
import type { WorkspaceFileConfig } from '../../../../shared/metaAgent';
import type { WorkspaceFilePatchOutcome } from '../../hooks/useWorkspaceFile';
import {
  FS_EMPTY_LIST_COOLDOWN_MS,
  FS_LIST_DEBOUNCE_MS,
  FS_STATUS_DEBOUNCE_MS,
  FS_STATUS_MIN_INTERVAL_MS,
  changeTouchesRepo,
  type DetailTab
} from './gitPanelPure';

export type GitRepoDataApi = {
  repos: GitRepoSummary[];
  discoveryIssues: GitRepoDiscoveryIssue[];
  discoveryIssueCount: number;
  listLoading: boolean;
  status: GitRepoStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  statusUpdatedAt: number | null;
  selectedFile: string | null;
  setSelectedFile: React.Dispatch<React.SetStateAction<string | null>>;
  diffStaged: boolean;
  setDiffStaged: React.Dispatch<React.SetStateAction<boolean>>;
  diffText: string;
  diffLoading: boolean;
  setStatus: React.Dispatch<React.SetStateAction<GitRepoStatus | null>>;
  setStatusLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /** reveal 落点待命中：status 回来后命中该文件自动选中（原 pendingChangeRelRef 语义） */
  pendingChangeRelRef: React.MutableRefObject<{ repo: string; rel: string } | null>;
  refreshList: (quiet?: boolean, forceRescan?: boolean) => Promise<void>;
  refreshStatus: (repoPath: string | null, quiet?: boolean) => Promise<void>;
  loadDiff: (
    repoPath: string,
    filePath: string,
    staged: boolean,
    untracked?: boolean
  ) => Promise<void>;
  onSelectFile: (f: GitFileChange, zone: 'unstaged' | 'staged') => void;
};

export function useGitRepoData({
  active,
  fixedRepoPath,
  requestedPaths = [],
  workspaceId,
  workspacePath,
  workspaceRoots,
  rootsRevision = 0,
  defaultRootId,
  selectedPath,
  setSelectedPath,
  savedRepoRef,
  patch,
  setError,
  clearSelectedRepo,
  setDetailTab,
  prefsAppliedRef,
  setBranchPopOpen,
  prefsReady,
  navigationKey,
  navigationChannel
}: {
  active: boolean;
  fixedRepoPath?: string;
  requestedPaths?: string[];
  workspaceId: string;
  workspacePath: string;
  workspaceRoots?: readonly WorkspaceRoot[];
  rootsRevision?: number;
  defaultRootId?: string;
  selectedPath: string | null;
  setSelectedPath: React.Dispatch<React.SetStateAction<string | null>>;
  savedRepoRef: React.MutableRefObject<string | null>;
  patch: (partial: Partial<WorkspaceFileConfig>) => Promise<WorkspaceFilePatchOutcome>;
  setError: (e: string | null) => void;
  clearSelectedRepo: (badPath?: string) => void;
  setDetailTab: (tab: DetailTab) => void;
  prefsAppliedRef: React.MutableRefObject<boolean>;
  setBranchPopOpen: React.Dispatch<React.SetStateAction<boolean>>;
  prefsReady: boolean;
  navigationKey?: string;
  navigationChannel?: import('./gitNavigationChannel').GitNavigationChannel;
}): GitRepoDataApi {
  const { t } = useTranslation();
  const git = useMemo(() => createScopedGit({ workspaceId, rootsRevision }), [workspaceId, rootsRevision]);
  const scope = JSON.stringify([workspaceId, rootsRevision, workspacePath, workspaceRoots?.map(r => [r.id, r.path])]);
  const { mounted, list: listGenRef, status: statusGenRef, diff: diffGenRef, scopeRef } = useGitRepoRequestLifetime(scope, active);
  const selectedRef = useRef(selectedPath);
  selectedRef.current = selectedPath;
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diffStaged, setDiffStaged] = useState(false);
  const windowFocused = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const cancelBackgroundRef = useRef<() => void>(() => {});
  const pendingChangeRelRef = useRef<{ repo: string; rel: string } | null>(null);
  /** fs 触发的 refreshStatus 节流 / 空信号列表刷新冷却 */
  const lastFsStatusAtRef = useRef(0);
  const lastFsEmptyListAtRef = useRef(0);

  const { currentRepos, membersRef, setRepos, discovery, setDiscovery, loadedScope, listPublication, listLoading, refreshList } =
    useGitRepoListResource({ active, prefsReady, scope, workspaceId, rootsRevision, workspacePath, workspaceRoots,
      defaultRootId, requestedPaths, fixedRepoPath, mounted, activeRef, scopeRef, listGenRef, selectedRef,
      savedRepoRef, cancelBackgroundRef, navigationKey, navigationChannel, patch, setSelectedPath, setError });
  const selectionAllowed = currentRepos.some(r => pathKey(r.path) === pathKey(selectedPath ?? ''));
  const membershipRef = useRef(selectionAllowed);
  if (membershipRef.current !== selectionAllowed) {
    membershipRef.current = selectionAllowed; statusGenRef.current++; diffGenRef.current++;
  }

  const resetDiffRef = useRef<(stopLoading: boolean) => void>(() => {});
  const { status, statusLoading, statusRead, setStatus, setStatusLoading, refreshStatus } = useGitRepoStatusResource({
    git, active, prefsReady, scope, selectedPath, selectionAllowed, mounted, activeRef, scopeRef, selectedRef, statusGenRef,
    membersRef, pendingChangeRelRef, savedRepoRef, prefsAppliedRef, fixedRepoPath, resetDiffRef, patch, setSelectedPath,
    clearSelectedRepo, setError, setDetailTab, setBranchPopOpen, setSelectedFile, setDiffStaged, setRepos, t });

  const { visibleDiff, diffLoading, setDiffLoading, clearDiff, loadDiff } = useGitRepoDiffResource({ git, active, scope,
    selectedPath, selectedFile, diffStaged, status, mounted, activeRef, scopeRef, diffGenRef, setError });
  resetDiffRef.current = stopLoading => { clearDiff(); if (stopLoading) setDiffLoading(false); };

  const onSelectFile = useCallback((f: GitFileChange, zone: 'unstaged' | 'staged') => {
    setSelectedFile(f.path);
    setDiffStaged(zone === 'staged');
  }, []);

  const { refreshBackground, cancel: cancelBackground } = useGitRepoBackground({ git, scope, workspaceId, rootsRevision,
    active, prefsReady, loadedScope, listPublication, mounted, activeRef, windowFocused, scopeRef, listGenRef,
    membersRef, selectedRef, refreshStatus, setRepos, setDiscovery, setError });
  cancelBackgroundRef.current = cancelBackground;


  const fsOwner = [active, selectedPath, workspaceId, workspacePath, workspaceRoots, rootsRevision, refreshList, refreshStatus, refreshBackground];
  const fsStatusTimer = useScheduledTimeout(fsOwner);
  const fsListTimer = useScheduledTimeout(fsOwner);
  useIpcEvent(active ? 'fs:changed' : null, (payload: FsChangedPayload) => {
    if (!payload || payload.workspaceId !== workspaceId) return;
    if (payload.rootsRevision !== undefined && payload.rootsRevision !== rootsRevision) return;
    if (payload.error) return;
    const source = payload.rootId === undefined ? workspaceRoots?.length === 1 ? workspaceRoots[0] : undefined
      : workspaceRoots?.find(root => root.id === payload.rootId);
    if (workspaceRoots && !source || !windowFocused.current) return;
    const rels = payload.relativePaths ?? [];
    if (selectedPath && changeTouchesRepo(rels, selectedPath, source?.path ?? workspacePath) &&
      Date.now() - lastFsStatusAtRef.current >= FS_STATUS_MIN_INTERVAL_MS) {
      fsStatusTimer.schedule(() => { lastFsStatusAtRef.current = Date.now(); void refreshStatus(selectedPath, true); }, FS_STATUS_DEBOUNCE_MS);
    }
    if (shouldRefreshRepoList(rels.filter(Boolean))) {
      fsListTimer.schedule(() => { void refreshList(true, false); }, FS_LIST_DEBOUNCE_MS);
    } else if (rels.some(rel => !rel) && Date.now() - lastFsEmptyListAtRef.current >= FS_EMPTY_LIST_COOLDOWN_MS) {
      fsListTimer.schedule(() => { lastFsEmptyListAtRef.current = Date.now(); void refreshList(true, false); }, FS_LIST_DEBOUNCE_MS);
    }
  });

  // Managed worktrees are outside workspace fs.watch (legacy .worktrees is excluded too).
  // Refresh only the visible selected tree; never recursively watch every task copy.
  const selectedWorktree = currentRepos.some((r) => r.worktree && pathKey(r.path) === pathKey(selectedPath ?? ''));
  const [worktreePoll] = useScopedState([active, selectedPath, selectedWorktree, refreshStatus], () => ({ running: false }));
  useInterval(active && selectedPath && selectedWorktree ? 2500 : null, () => {
    if (!selectedPath || !windowFocused.current || worktreePoll.running) return;
    worktreePoll.running = true;
    void refreshStatus(selectedPath, true).finally(() => { worktreePoll.running = false; });
  }, { restartKey: worktreePoll });

  useDomEvent(window, 'focus', () => {
    windowFocused.current = true;
    if (active) void refreshBackground();
  });
  useDomEvent(window, 'blur', () => {
    windowFocused.current = false;
    cancelBackground();
  });

  return {
    repos: currentRepos,
    discoveryIssues: discovery.scope === scope ? discovery.issues : [],
    discoveryIssueCount: discovery.scope === scope ? discovery.count : 0,
    listLoading,
    status: selectionAllowed ? status : null,
    statusLoading: selectionAllowed && statusLoading,
    statusError: statusRead.scope === scope && statusRead.repo === selectedPath ? statusRead.error : null,
    statusUpdatedAt: statusRead.scope === scope && statusRead.repo === selectedPath ? statusRead.at : null,
    selectedFile,
    setSelectedFile,
    diffStaged,
    setDiffStaged,
    diffText: selectionAllowed ? visibleDiff?.value ?? '' : '',
    diffLoading: selectionAllowed && diffLoading && !visibleDiff,
    setStatus,
    setStatusLoading,
    pendingChangeRelRef,
    refreshList,
    refreshStatus,
    loadDiff,
    onSelectFile
  };
}
