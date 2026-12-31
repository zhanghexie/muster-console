import type { AppContext } from '../../context';
import { currentPrincipal } from '../../agent/agentScope';
import { canonicalMailboxId } from '../../messages/deliver';
import { watchedSession, type WatchedSession } from '../../messages/watch';
import { normalizeWaitCondition } from '../../resumeWait/service';
import { refreshResumeWait } from '../../resumeWait/runtime';
import { assertApprovedSubscribeKinds } from './awareness';
import { workflowOutputOwner } from './workflow';
import { getWorkflowRuntime } from '../../workflow/runtimeRef';
import { hasWorkflowOutputProtocol } from '../../../shared/workflowOutputTools';

export const resumeWaitHost = {
  waitFor: (ctx: AppContext, args: Record<string, unknown>) => {
    if (args.subject !== undefined || args.owner !== undefined || args.target !== undefined || args.sessionId !== undefined)
      throw new Error('waitFor can arm only the calling session');
    const principal = currentPrincipal();
    if (!ctx.resumeWait || (principal.kind !== 'worker' && principal.kind !== 'scheduler'))
      throw new Error('waitFor requires a managed session and a running continuation service');
    const workspaceId = principal.workspaceId ?? (principal.kind === 'worker'
      ? ctx.sessions.get(principal.sessionId)?.workspaceId : undefined);
    if (!workspaceId) throw new Error('waitFor requires a bound workspace');
    const owner = principal.kind === 'worker' ? principal.sessionId : `orchestrator:${workspaceId}`;
    let condition = normalizeWaitCondition(args.condition);
    if (condition.kind === 'event' && condition.source === 'fact')
      assertApprovedSubscribeKinds(ctx, { ...args, workspaceId, kinds: condition.types });
    if (condition.kind === 'mail' && condition.from)
      condition = { ...condition, from: canonicalMailboxId(condition.from, workspaceId) };
    let state: WatchedSession | undefined;
    if (condition.kind === 'session') {
      const sessionId = canonicalMailboxId(condition.sessionId, workspaceId);
      state = watchedSession(ctx, sessionId);
      if (state.missing) throw new Error('waitFor session target does not exist');
      condition = { ...condition, sessionId };
    }
    const workflowOwner = principal.kind === 'worker' && hasWorkflowOutputProtocol(ctx.sessions.get(owner)?.meta)
      ? workflowOutputOwner(ctx) : undefined;
    let schedulerBinding;
    if (principal.kind === 'scheduler' && principal.remote) {
      const { remoteScope, schedulerSessionId } = principal;
      if (!remoteScope || !schedulerSessionId || !ctx.isRemoteDeliveryAuthorized?.(remoteScope)) {
        throw new Error('The remote scheduler conversation is no longer authorized.');
      }
      schedulerBinding = { remoteScope, schedulerSessionId };
    }
    const wait = ctx.resumeWait.arm(owner, workspaceId,
      { condition, note: args.note, priority: args.priority, deadlineMs: args.deadlineMs }, schedulerBinding);
    if (workflowOwner) {
      try {
        const runtime = getWorkflowRuntime();
        if (!runtime) throw new Error('工作流运行时未就绪');
        runtime.registerWorkerWait(workflowOwner, wait.id);
      } catch (error) {
        ctx.resumeWait.store.cancel(wait.id, '工作流续接归属登记失败');
        throw error;
      }
    }
    if (state) ctx.resumeWait.observeSession(state);
    const current = state ? ctx.resumeWait.store.get(wait.id) ?? wait : wait;
    refreshResumeWait(ctx);
    return { ok: true, id: wait.id, condition: wait.condition, priority: wait.priority, deadlineAt: wait.deadlineAt,
      state: current.state,
      ...(wait.condition.kind === 'time' ? { scheduledAt: Date.parse(wait.condition.at) } : {}),
      ...(current.state === 'ready' ? { firedBy: 'session', observedAt: current.observedAt } : {}),
      message: current.state === 'ready'
        ? 'The session condition already matched. The continuation is ready for delivery.'
        : 'Wait armed; continue working. The continuation is delivered when the condition fires.' };
  }
};
