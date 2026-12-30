import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceFileConfig } from '../../../shared/metaAgent';
import { defaultWorkspaceFileConfig } from '../../../shared/metaAgent';

/**
 * 当前 active 工作区的 `.muster/workspace.json`。
 * mount / `workspaces:changed` 时 get；变更用 patch（绑定 workspaceId，防跨区竞态）。
 * 切换工作区时先 `ready=false`，避免面板用旧 cfg patch 进新工作区。
 */
export interface WorkspaceFilePatchOutcome {
  /** 主进程回执 ok（sideTools F-02：保存判定只看布尔，不做内容回读全等比较） */
  ok: boolean;
  /** ok=true 时为落盘归一后的配置；false 时为当前本地配置（未写） */
  config: WorkspaceFileConfig;
  /** 调用取消与实际写入失败分开，避免切换工作区时误报保存失败。 */
  reason?: 'not-ready' | 'stale-owner' | 'write-failed';
}
export type WorkspaceFilePatch = (partial: Partial<WorkspaceFileConfig>, ownerWorkspaceId?: string) => Promise<WorkspaceFilePatchOutcome>;

const workspaceConfigCache = new Map<string, WorkspaceFileConfig>();
const workspaceConfigInFlight = new Map<string, Promise<WorkspaceFileConfig>>();

/** 读取已缓存的工作区布局配置（0ms 同步，用于切区过场首帧直启动画）。 */
export function getCachedWorkspaceConfig(workspaceId: string): WorkspaceFileConfig | undefined {
  return workspaceConfigCache.get(workspaceId);
}

/** 记住最新工作区配置（reload/patch/prewarm 共用）。 */
export function rememberWorkspaceConfig(workspaceId: string | null | undefined, config: WorkspaceFileConfig): void {
  if (!workspaceId) return;
  workspaceConfigCache.set(workspaceId, config);
}

/** 拉取并缓存指定工作区的 `.muster/workspace.json`（同 workspaceId 在途去重）。 */
export function fetchWorkspaceConfig(workspaceId: string): Promise<WorkspaceFileConfig> {
  const existing = workspaceConfigInFlight.get(workspaceId);
  if (existing) return existing;
  const req = window.api.workspaceFile
    .getForWorkspace(workspaceId)
    .then((result) => {
      workspaceConfigCache.set(workspaceId, result.config);
      return result.config;
    })
    .finally(() => {
      if (workspaceConfigInFlight.get(workspaceId) === req) {
        workspaceConfigInFlight.delete(workspaceId);
      }
    });
  workspaceConfigInFlight.set(workspaceId, req);
  return req;
}

/** 后台静默预热多工作区布局配置：打开看板或启动空闲后运行，确保跨区切换零 IPC 等待启动动画。 */
export function prewarmWorkspaceConfigs(workspaceIds: readonly string[]): void {
  if (typeof window === 'undefined' || typeof window.api?.workspaceFile?.getForWorkspace !== 'function') return;
  for (const id of workspaceIds) {
    if (!id || workspaceConfigCache.has(id) || workspaceConfigInFlight.has(id)) continue;
    void fetchWorkspaceConfig(id).catch(() => { /* 预热失败不打扰用户，真正切区时再兜底拉取 */ });
  }
}

export function clearWorkspaceConfigCacheForTest(): void {
  workspaceConfigCache.clear();
  workspaceConfigInFlight.clear();
}

export function useWorkspaceFile(): {
  cfg: WorkspaceFileConfig;
  /** 当次 cfg 引用（A2-6-1：水合类 effect deps 不随任意 patch 抖动，经它读当次值） */
  cfgRef: React.MutableRefObject<WorkspaceFileConfig>;
  ready: boolean;
  workspaceId: string | null;
  /** Delayed callers pass their original owner; an old owner is cancelled, never redirected. */
  patch: WorkspaceFilePatch;
  reload: () => Promise<void>;
} {
  const [cfg, setCfg] = useState<WorkspaceFileConfig>(() => defaultWorkspaceFileConfig());
  const [ready, setReady] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const genRef = useRef(0);
  const workspaceIdRef = useRef<string | null>(null);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  const reload = useCallback(async () => {
    const gen = ++genRef.current;
    setReady(false);
    readyRef.current = false;
    const next = await window.api.workspaceFile.get();
    if (gen !== genRef.current) return;
    rememberWorkspaceConfig(next.workspaceId, next.config);
    setCfg(next.config);
    cfgRef.current = next.config;
    setWorkspaceId(next.workspaceId);
    workspaceIdRef.current = next.workspaceId;
    setReady(true);
    readyRef.current = true;
  }, []);

  useEffect(() => {
    void reload();
    return window.api.on('workspaces:changed', () => {
      void reload();
    });
  }, [reload]);

  const patch = useCallback(async (partial: Partial<WorkspaceFileConfig>, ownerWorkspaceId?: string): Promise<WorkspaceFilePatchOutcome> => {
    if (!readyRef.current) return { ok: false, config: cfgRef.current, reason: 'not-ready' };
    const id = workspaceIdRef.current;
    if (!id) return { ok: false, config: cfgRef.current, reason: 'not-ready' };
    if (ownerWorkspaceId != null && ownerWorkspaceId !== id) return { ok: false, config: cfgRef.current, reason: 'stale-owner' };
    const gen = genRef.current;
    const res = await window.api.workspaceFile.patch(partial, id).catch((error: unknown) => {
      if (gen !== genRef.current || workspaceIdRef.current !== id) return null;
      throw error;
    });
    if (!res || gen !== genRef.current || workspaceIdRef.current !== id) return { ok: false, config: cfgRef.current, reason: 'stale-owner' };
    if (!res.ok) return { ok: false, config: cfgRef.current, reason: 'stale-owner' };
    rememberWorkspaceConfig(id, res.config);
    setCfg(res.config);
    cfgRef.current = res.config;
    return { ok: true, config: res.config };
  }, []);

  return { cfg, cfgRef, ready, workspaceId, patch, reload };
}
