/**
 * 跳到会话页的唯一渲染层入口。
 *
 * 已读合同：成功跳转（切区成功或无需切区）即 `markNeedsRead`，不依赖
 * `sessions:reveal` 回推——主进程通知点击会在切区同一拍发出 reveal，
 * App 上绑了 showTerminal 的监听可能被重绑拆掉，只堵通知入口会漏其它路径。
 * 主进程 `sessions.select` 仍发 reveal，StoreProvider
 * 另订一份稳定监听做兜底（见 `subscribeRevealNeedsRead`）。
 */
import { markNeedsRead } from './panels/needsReadStore';
import { setSessionMessageJump } from './chatSurface/sessionMessageJump';
import type { WorkspaceSwitchOptions } from '../../shared/types';

export interface JumpToSessionInput {
  sessionId: string;
  /** GUI 消息可在目标会话挂载、历史首屏加载完成后再定位。 */
  messageId?: string;
  workspaceId?: string;
  activeWorkspaceId?: string | null;
  switchWorkspace?: (
    id: string,
    opts?: WorkspaceSwitchOptions
  ) => Promise<{ ok: boolean; message?: string; targetSessionActivated?: boolean }>;
}

export interface JumpToSessionResult {
  ok: boolean;
  message?: string;
}

let jumpSequence = 0;

/** 跳到会话：切区（如需）成功后标已读再 select。切区失败不算已读。 */
export async function jumpToSession(input: JumpToSessionInput): Promise<JumpToSessionResult> {
  const sessionId = input.sessionId.trim();
  if (!sessionId) return { ok: false, message: 'empty' };
  const sequence = ++jumpSequence;
  setSessionMessageJump(null);
  const workspaceId = input.workspaceId?.trim();
  let alreadySelected = false;
  if (workspaceId && input.switchWorkspace && workspaceId !== input.activeWorkspaceId) {
    // 跨工作区过场期间并行预热目标会话（不改当前工作区 UI/activeId），让冷历史在 360ms 滑动窗内就绪
    if (typeof window !== 'undefined' && typeof window.api?.sessions?.prepareJump === 'function') {
      void Promise.resolve(window.api.sessions.prepareJump(sessionId)).catch(() => { /* 预热失败静默，正式切换兜底 */ });
    }
    const r = await input.switchWorkspace(workspaceId, { targetSessionId: sessionId });
    if (!r.ok) return r;
    alreadySelected = r.targetSessionActivated === true;
  }
  markNeedsRead(sessionId);
  if (!alreadySelected) {
    await window.api.sessions.select(sessionId);
  }
  if (input.messageId && sequence === jumpSequence) {
    setSessionMessageJump({ sessionId, messageId: input.messageId });
  }
  return { ok: true };
}

/** 主进程 reveal（通知点击 / sessions.select）的已读兜底。 */
export function subscribeRevealNeedsRead(): () => void {
  return window.api.on('sessions:reveal', (p) => {
    if (p?.sessionId) markNeedsRead(p.sessionId);
  });
}
