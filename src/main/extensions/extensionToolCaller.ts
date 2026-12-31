import type { AppContext } from '../context';
import { currentAgentSessionId, currentSchedulerExtensionCaller } from '../agent/agentScope';
import { assertWorkspaceExecutionContextCurrent, captureWorkspaceExecutionContext } from '../workspaceExecutionContext';
import type { ExtensionAuthoringCaller } from './extensionAuthoring';

export { runAsExtensionSchedulerCaller } from '../agent/agentScope';

/** Resolve the authenticated caller; model arguments cannot select another workspace or project. */
export function resolveExtensionToolCaller(ctx: AppContext, signal?: AbortSignal): ExtensionAuthoringCaller {
  const sessionId = currentAgentSessionId();
  if (sessionId) {
    const session = ctx.sessions.peek(sessionId);
    if (!session) throw new Error('Extension caller session no longer exists');
    const context = captureWorkspaceExecutionContext(ctx.config.get(), session, ctx.sessions.list());
    if (!context) throw new Error('Extension caller has no bound workspace and project');
    assertWorkspaceExecutionContextCurrent(ctx.config.get(), context);
    return { workspaceId: context.workspaceId, sourceRootId: context.sourceRootId, actor: `session:${sessionId}`, ...(signal ? { signal } : {}) };
  }
  const scheduler = currentSchedulerExtensionCaller();
  if (!scheduler) throw new Error('Extension caller identity is unavailable');
  assertWorkspaceExecutionContextCurrent(ctx.config.get(), scheduler.context);
  return { workspaceId: scheduler.context.workspaceId, sourceRootId: scheduler.context.sourceRootId, actor: `scheduler:${scheduler.actor}`, ...(signal ? { signal } : {}) };
}
