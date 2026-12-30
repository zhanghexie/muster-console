import type { AppContext } from '../context';
import type { Orchestrator } from '../agent/orchestrator';
import type { WorkspaceSwitchResult } from '../../shared/types';
import { ensureSchedulerDefaultSubscriptions } from '../awareness/defaults';
import { ensureWorkspaceMetaAgent } from '../metaAgent/ensureForApp';
import { errorMessage } from '../../shared/errors';
import { reapplyActiveTheme } from './themes';
import { controlRootFor, defaultCwdFor, requireWorkspace } from '../workspacePaths';

export function resolveWorkspacePath(ctx: AppContext, workspaceId?: string): string {
  return defaultCwdFor(requireWorkspace(ctx.config.get(), workspaceId));
}

export function resolveWorkspaceControlRoot(ctx: AppContext, workspaceId?: string): string {
  return controlRootFor(requireWorkspace(ctx.config.get(), workspaceId));
}

export interface WorkspaceActivationOptions {
  /** 纯切换 activeWorkspaceId 不改变源根或 worktree 拓扑，可跳过全仓 FS/reflog watcher 同步。 */
  syncWatches?: boolean;
  /** 跨工作区跳到指定会话：切区时原子激活该目标会话，避免先选中目标区旧会话再二次 select。 */
  targetSessionId?: string;
}

function runCommonActivationPrefix(
  ctx: AppContext,
  activeWorkspaceId: string
): void {
  if (ctx.awareness) {
    try {
      ensureSchedulerDefaultSubscriptions(ctx.awareness, [activeWorkspaceId]);
    } catch (err) {
      console.error('[awareness] 调度默认订阅播种失败', err);
    }
  }
  const wsPath = resolveWorkspaceControlRoot(ctx, activeWorkspaceId);
  ensureWorkspaceMetaAgent(ctx, wsPath);
  ctx.extensionSystem?.refresh();
}

function finishActivationPublish(
  ctx: AppContext,
  orchestrator: Orchestrator,
  syncFsWatches: () => void,
  res: WorkspaceSwitchResult,
  opts?: { syncWatches?: boolean; targetSessionActivated?: boolean; revealSessionId?: string }
): WorkspaceSwitchResult {
  const activeWorkspaceId = res.activeWorkspaceId!;
  try {
    orchestrator.bindWorkspace(activeWorkspaceId);
  } catch (err) {
    return { ...res, ok: false, message: errorMessage(err) };
  }
  if (opts?.syncWatches !== false) {
    syncFsWatches();
  }
  const snapshot = typeof ctx.sessions.broadcastSnapshot === 'function'
    ? ctx.sessions.broadcastSnapshot()
    : (ctx.sessions.broadcast(), {
        sessions: ctx.sessions.list(),
        boardQueues: ctx.sessions.boardQueues?.() ?? [],
        activeId: ctx.sessions.activeId
      });
  const win = ctx.getWindow();
  win?.webContents.send('workspaces:changed', {
    workspaces: res.workspaces,
    activeWorkspaceId
  });
  // 工作区可带独立主题：激活后按新活跃区重放生效主题（窗口底色 + themes:changed 换肤）
  reapplyActiveTheme(ctx);
  if (opts?.revealSessionId) {
    win?.webContents.send('sessions:reveal', { sessionId: opts.revealSessionId });
  }
  return {
    ...res,
    sessions: snapshot.sessions,
    boardQueues: snapshot.boardQueues,
    activeId: snapshot.activeId,
    schedulerByWs: ctx.schedulerStatus?.list?.(),
    ...(opts?.targetSessionActivated ? { targetSessionActivated: true } : {})
  };
}

export function applyWorkspaceActivation(
  ctx: AppContext,
  orchestrator: Orchestrator,
  syncFsWatches: () => void,
  res: WorkspaceSwitchResult,
  options?: { syncWatches?: boolean }
): WorkspaceSwitchResult {
  if (!res.ok || !res.activeWorkspaceId) return res;
  runCommonActivationPrefix(ctx, res.activeWorkspaceId);
  ctx.sessions.adoptActiveForWorkspace(res.activeWorkspaceId, { suppressBroadcast: true });
  return finishActivationPublish(ctx, orchestrator, syncFsWatches, res, {
    syncWatches: options?.syncWatches
  });
}

/**
 * 异步工作区切换激活：支持在切区时原子激活目标会话（targetSessionId），
 * 省去先选中旧会话 + 二次 sessions:select + 冗余 sessions:list 的串行往返。
 */
export async function applyWorkspaceSwitchActivation(
  ctx: AppContext,
  orchestrator: Orchestrator,
  syncFsWatches: () => void,
  res: WorkspaceSwitchResult,
  options?: WorkspaceActivationOptions
): Promise<WorkspaceSwitchResult> {
  if (!res.ok || !res.activeWorkspaceId) return res;
  const activeWorkspaceId = res.activeWorkspaceId;
  runCommonActivationPrefix(ctx, activeWorkspaceId);

  const targetSessionId = options?.targetSessionId?.trim();
  let targetSessionActivated = false;
  let revealSessionId: string | undefined;
  if (targetSessionId && ctx.sessions.isSelectableInWorkspace?.(targetSessionId, activeWorkspaceId)) {
    ctx.sessions.rememberActiveBeforeWorkspaceSwitch?.(activeWorkspaceId);
    try {
      await ctx.sessions.select(targetSessionId, { suppressBroadcast: true, suppressReveal: true });
      targetSessionActivated = true;
      revealSessionId = targetSessionId;
    } catch {
      // 目标会话不可直接激活（如正在归档/worktree 忙碌）：回落默认选中，交给调用方二次 select 报精准错误
      ctx.sessions.adoptActiveForWorkspace(activeWorkspaceId, { suppressBroadcast: true });
    }
  } else {
    ctx.sessions.adoptActiveForWorkspace(activeWorkspaceId, { suppressBroadcast: true });
  }

  return finishActivationPublish(ctx, orchestrator, syncFsWatches, res, {
    syncWatches: options?.syncWatches,
    targetSessionActivated,
    revealSessionId
  });
}
