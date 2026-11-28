import { useDomEvent } from '../../hooks/useDomEvent';
import { useExternalEvent } from '../../hooks/useExternalEvent';
import type { GitNavigationChannel } from './gitNavigationChannel';
/**
 * GitPanel 导航与浮层副作用层（2026-09-26 GitPanel.tsx → gitpanel/ 拆分，行为保持）：
 * - revealAbs 落点（找包含仓 → 隐藏仓切 include → 待命文件 → 选中）；
 * - 跟随会话 worktree（同一会话只跟一次）；
 * - 搜索框聚焦、排序菜单与仓库快开菜单的外点/Escape 关闭、列表展开时收快开。
 * 目录资源就绪时消费定位与跟随命令；菜单订阅继续由公共资源模块管理。
 */
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitRepoSummary } from '../../../../shared/types';
import { tryRelativizeToRoot } from '../../../../shared/workspaceRelPath';
import { pathKey } from '../../../../shared/pathKey';
import { useOverlayDismiss } from '../../keybindings/KeybindingHost';
import { useUiStore } from '../../store';
import { findContainingRepo } from './gitPanelPure';

function resolveReveal(path: string, repos: GitRepoSummary[], hiddenKeys: Set<string>) {
  const repo = findContainingRepo(path, repos, pathKey);
  if (!repo) return null;
  const relative = tryRelativizeToRoot(repo.path, path);
  return { path: repo.path, revealHidden: !repo.worktree && hiddenKeys.has(pathKey(repo.path)),
    relative: relative && relative !== '' ? relative.replace(/\\/g, '/') : null };
}

export function useGitPanelEffects({
  navigationChannel,
  selectedPath,
  prefsAppliedRef,
  // reveal 落点
  revealAbs,
  repos,
  listLoading,
  hiddenKeys,
  commitSelectedPath,
  refreshStatus,
  patch,
  setHiddenView,
  setRepoListOpen,
  pendingChangeRelRef,
  // 跟随会话
  followSessionRepo,
  followTargetPath,
  // 浮层菜单
  sortMenuOpen,
  setSortMenuOpen,
  sortMenuRef,
  repoQuickOpen,
  setRepoQuickOpen,
  repoQuickRef
}: {
  navigationChannel: GitNavigationChannel;
  selectedPath: string | null;
  prefsAppliedRef: React.MutableRefObject<boolean>;
  revealAbs?: { path: string; nonce: number } | null;
  repos: GitRepoSummary[];
  listLoading: boolean;
  hiddenKeys: Set<string>;
  commitSelectedPath: (repoPath: string) => void;
  refreshStatus: (repoPath: string | null, quiet?: boolean) => Promise<void>;
  patch: (partial: Record<string, unknown>) => Promise<unknown>;
  setHiddenView: (v: 'exclude' | 'include' | 'only') => void;
  setRepoListOpen: (open: boolean) => void;
  pendingChangeRelRef: React.MutableRefObject<{ repo: string; rel: string } | null>;
  followSessionRepo: boolean;
  followTargetPath: string | undefined;
  sortMenuOpen: boolean;
  setSortMenuOpen: (v: boolean | ((prev: boolean) => boolean)) => void;
  sortMenuRef: React.MutableRefObject<HTMLDivElement | null>;
  repoQuickOpen: boolean;
  setRepoQuickOpen: (v: boolean | ((prev: boolean) => boolean)) => void;
  repoQuickRef: React.MutableRefObject<HTMLDivElement | null>;
}): void {
  const { t } = useTranslation();
  const { flashTip } = useUiStore();
  /** 同一会话只跟一次（之后手动浏览其它 repo 不被打扰） */
  const lastFollowedRepoRef = useRef<string | null>(null);
  const lastRevealNonceRef = useRef(0);

  // The list resource invokes this committed command consumer when its inputs or readiness change.
  const consumeNavigation = useCallback(() => {
    if (revealAbs && revealAbs.nonce !== lastRevealNonceRef.current && !listLoading) {
      lastRevealNonceRef.current = revealAbs.nonce;
      const match = resolveReveal(revealAbs.path, repos, hiddenKeys);
      if (!match) {
        flashTip(t('未找到对应 Git 仓库'));
      } else {
        if (match.revealHidden) {
          setHiddenView('include');
          void patch({ git: { hiddenView: 'include', repoListOpen: true } });
        } else {
          void patch({ git: { repoListOpen: true } });
        }
        setRepoListOpen(true);
        pendingChangeRelRef.current = match.relative ? { repo: match.path, rel: match.relative } : null;
        const already = selectedPath != null && pathKey(selectedPath) === pathKey(match.path);
        commitSelectedPath(match.path);
        if (already) void refreshStatus(match.path);
      }
    }
    if (prefsAppliedRef.current && followSessionRepo && followTargetPath && lastFollowedRepoRef.current !== followTargetPath) {
      lastFollowedRepoRef.current = followTargetPath;
      commitSelectedPath(followTargetPath);
    }
  }, [revealAbs, repos, listLoading, hiddenKeys, commitSelectedPath, flashTip, patch, selectedPath,
    refreshStatus, setHiddenView, setRepoListOpen, pendingChangeRelRef, t, prefsAppliedRef, followSessionRepo, followTargetPath]);

  // 搜索框自动聚焦 / 排序与快开菜单的外点关闭
  useDomEvent((!sortMenuOpen) ? null : document, 'pointerdown', (e: PointerEvent) => {
      if (!sortMenuRef.current?.contains(e.target as Node)) setSortMenuOpen(false);
    }, true);
  useOverlayDismiss(sortMenuOpen, () => setSortMenuOpen(false));

  useDomEvent((!repoQuickOpen) ? null : document, 'pointerdown', (e: PointerEvent) => {
      if (!repoQuickRef.current?.contains(e.target as Node)) setRepoQuickOpen(false);
    }, true);
  useOverlayDismiss(repoQuickOpen, () => setRepoQuickOpen(false));

  useExternalEvent<void>(navigationChannel.subscribe, consumeNavigation);
}
