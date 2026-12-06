import { useCallback, useEffect, useRef, useState } from 'react';
import type { FsChangedPayload, FsDirEntry } from '../../../shared/types';
import { useIpcEvent } from './useIpcEvent';
import { useRequestOwner } from './useRequestOwner';
import { useScopedState } from './useScopedState';

function sortEntries(entries: FsDirEntry[]): FsDirEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

function parentRel(rel: string): string {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('/');
}

/** 变更路径影响到的、需要重载的目录（含自身若是目录条目的父链） */
function dirsToReload(relativePaths: string[], expanded: Set<string>): string[] {
  const out = new Set<string>();
  for (const raw of relativePaths) {
    const rel = raw.replace(/\\/g, '/');
    if (!rel) {
      out.add('');
      continue;
    }
    let cur = parentRel(rel);
    for (;;) {
      if (expanded.has(cur)) out.add(cur);
      if (!cur) break;
      cur = parentRel(cur);
    }
    // 目录自身若已展开也重载（其下可能变更）
    if (expanded.has(rel)) out.add(rel);
  }
  return [...out];
}

/** Owns directory listings, their watcher updates and the lifecycle of in-flight reads. */
export function useWorkspaceTreeDirectories({ workspaceId, rootId, revision, active, onLoadingChange, defaultRootId }: {
  workspaceId: string; rootId?: string; revision: number; active: boolean;
  onLoadingChange?: (rootId: string, loading: boolean) => void; defaultRootId?: string;
}) {
  const [refreshKey, setRefreshKey] = useState(0);
  const scopeIdentity = JSON.stringify([workspaceId, rootId, revision, refreshKey]);
  const scopeEpochRef = useRef({ identity: scopeIdentity, version: 0 });
  if (scopeEpochRef.current.identity !== scopeIdentity) {
    scopeEpochRef.current = { identity: scopeIdentity, version: scopeEpochRef.current.version + 1 };
  }
  const scope = JSON.stringify([scopeIdentity, scopeEpochRef.current.version]);
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const [expanded, setExpanded] = useScopedState<Set<string>>([scope], () => new Set(['']));
  const [childrenMap, setChildrenMap] = useScopedState<Map<string, FsDirEntry[]>>([scope], () => new Map());
  const [loadingDirs, setLoadingDirs] = useScopedState<Set<string>>([scope], () => new Set());
  const [dirErrors, setDirErrors] = useScopedState<Map<string, string>>([scope], () => new Map());
  const [rootError, setRootError] = useScopedState<string | null>([scope], null);
  const [watchError, setWatchError] = useScopedState<string | null>([workspaceId, rootId, revision], null);
  const watchOwner = useRequestOwner(JSON.stringify([workspaceId, rootId, revision]));
  const requestsRef = useRef(new Map<string, { scope: string; reload: boolean }>());

  const loadDir = useCallback(
    async (dirRel: string, reloadIfPending = false): Promise<void> => {
      const existing = requestsRef.current.get(dirRel);
      if (existing?.scope === scope) {
        if (reloadIfPending) existing.reload = true;
        return;
      }
      const request = { scope, reload: false };
      requestsRef.current.set(dirRel, request);
      onLoadingChange?.(rootId ?? '', true);
      const current = (): boolean => scopeRef.current === scope && requestsRef.current.get(dirRel) === request;
      setLoadingDirs((prev) => new Set(prev).add(dirRel));
      setDirErrors((prev) => {
        const next = new Map(prev);
        next.delete(dirRel);
        return next;
      });
      try {
        do {
          request.reload = false;
          try {
            const res = rootId === undefined
              ? await window.api.fs.listTreeDir(workspaceId, dirRel || undefined)
              : await window.api.fs.listTreeDirRef({ workspaceId, rootId, relativePath: dirRel });
            if (!current()) return;
            // A watcher event or visibility change during the read invalidates its snapshot.
            if (request.reload) continue;
            if (dirRel === '') setWatchError(res.watchError ?? null);
            if (res.error) {
              setDirErrors((prev) => new Map(prev).set(dirRel, res.error!));
              if (dirRel === '') setRootError(res.error);
            } else {
              if (dirRel === '') setRootError(null);
              setChildrenMap((prev) => {
                const next = new Map(prev);
                next.set(dirRel, sortEntries(res.entries));
                return next;
              });
            }
          } catch (err) {
            if (!current()) return;
            if (request.reload) continue;
            const msg = err instanceof Error ? err.message : String(err);
            setDirErrors((prev) => new Map(prev).set(dirRel, msg));
            if (dirRel === '') setRootError(msg);
          }
        } while (request.reload);
      } finally {
        const live = current();
        if (requestsRef.current.get(dirRel) === request) requestsRef.current.delete(dirRel);
        if (!live) return;
        if (![...requestsRef.current.values()].some((pending) => pending.scope === scope)) onLoadingChange?.(rootId ?? '', false);
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(dirRel);
          return next;
        });
      }
    },
    [workspaceId, rootId, scope, onLoadingChange]
  );

  useEffect(() => {
    scopeRef.current = scope;
    return () => { scopeRef.current = ''; };
  }, [scope]);

  // 展开目录时懒加载
  useEffect(() => {
    for (const dir of expanded) {
      if (childrenMap.has(dir) || loadingDirs.has(dir) || dirErrors.has(dir)) continue;
      void loadDir(dir);
    }
  }, [expanded, childrenMap, loadingDirs, dirErrors, loadDir]);

  // 隐藏期间不订阅事件；重新显示时补读展开目录，也带回根级监听状态。
  const wasActiveRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (active && wasActiveRef.current === false) for (const dir of expanded) void loadDir(dir, true);
    wasActiveRef.current = active;
  }, [active, expanded, loadDir]);

  // 磁盘变更 → 增量刷新已展开目录（按面板可见性挂卸：Git 页可见时隐藏的文件树不消费事件流）
  useIpcEvent('fs:changed', (!active) ? null : (payload: FsChangedPayload) => {
    if (!payload || payload.workspaceId !== workspaceId) return;
    if (payload.rootsRevision !== undefined && payload.rootsRevision !== revision) return;
    const eventRoot = payload.rootId ?? defaultRootId;
    if (rootId !== undefined && eventRoot !== undefined && eventRoot !== rootId) return;
    if (payload.error) { setWatchError(payload.error); return; }
    setWatchError(null);
    const dirs = payload.watchRecovered ? expanded : dirsToReload(payload.relativePaths ?? [], expanded);
    for (const dir of dirs) {
      void loadDir(dir, true);
    }
  });

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    if (rootId === undefined) return;
    const request = watchOwner.begin();
    void window.api.fs.refreshWatch(workspaceId, rootId).then(res => {
      if (watchOwner.isCurrent(request)) setWatchError(res?.ok ? null : res?.error ?? null);
    }).catch(err => {
      if (watchOwner.isCurrent(request)) setWatchError(err instanceof Error ? err.message : String(err));
    });
  }, [workspaceId, rootId, watchOwner]);

  useEffect(() => {
    if ([...requestsRef.current.values()].some((pending) => pending.scope === scope)) onLoadingChange?.(rootId ?? '', true);
    return () => { onLoadingChange?.(rootId ?? '', false); };
  }, [onLoadingChange, rootId, scope]);

  return { scope, scopeRef, expanded, setExpanded, childrenMap, setChildrenMap, loadingDirs, dirErrors, rootError, watchError, loadDir, refresh };
}
