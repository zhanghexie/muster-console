import type { AppContext } from '../../context';
import { currentAgentWorkspaceId, isSchedulerInvocation } from '../../agent/agentScope';
import { canonicalMailboxId } from '../../messages/deliver';
import { watchedSession } from '../../messages/watch';
import { normalizeWaitCondition } from '../../resumeWait/service';
import { refreshResumeWait } from '../../resumeWait/runtime';
import { assertApprovedSubscribeKinds } from './awareness';
import { resolveActorWorkspaceId, resolveToolActor } from './actors';
import { workflowOutputOwner } from './workflow';
import { getWorkflowRuntime } from '../../workflow/runtimeRef';
import { hasWorkflowOutputProtocol } from '../../../shared/workflowOutputTools';

export const resumeWaitHost = {
  waitFor: (ctx: AppContext, args: Record<string, unknown>) => {
    if (args.subject !== undefined || args.owner !== undefined || args.target !== undefined || args.sessionId !== undefined)
      throw new Error('waitFor can arm only the calling session');
    const actor = resolveToolActor(args);
    // The authenticated actor wins even if a caller was created in scheduler ALS.
    const scheduler = actor.role !== 'worker' && isSchedulerInvocation();
    const workspaceId = scheduler ? currentAgentWorkspaceId() : resolveActorWorkspaceId(ctx, args);
    if (!workspaceId) throw new Error('waitFor requires a bound workspace');
    const owner = actor.role === 'worker' ? actor.id : scheduler ? `orchestrator:${workspaceId}` : '';
    if (!owner || !ctx.resumeWait) throw new Error('waitFor requires a managed session and a running continuation service');
    let condition = normalizeWaitCondition(args.condition);
    if (condition.kind === 'event' && condition.source === 'fact')
      assertApprovedSubscribeKinds(ctx, { ...args, workspaceId, kinds: condition.types });
    if (condition.kind === 'mail' && condition.from)
      condition = { ...condition, from: canonicalMailboxId(condition.from, workspaceId) };
    if (condition.kind === 'session') {
      const sessionId = canonicalMailboxId(condition.sessionId, workspaceId);
      if (watchedSession(ctx, sessionId).missing) throw new Error('waitFor session target does not exist');
      condition = { ...condition, sessionId };
    }
    const workflowOwner = actor.role === 'worker' && hasWorkflowOutputProtocol(ctx.sessions.get(owner)?.meta)
      ? workflowOutputOwner(ctx, args) : undefined;
    const wait = ctx.resumeWait.arm(owner, workspaceId, { condition, note: args.note, priority: args.priority, deadlineMs: args.deadlineMs });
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
    refreshResumeWait(ctx);
    return { ok: true, id: wait.id, condition: wait.condition, priority: wait.priority, deadlineAt: wait.deadlineAt,
      message: 'Wait armed; continue working. The continuation is delivered when the condition fires.' };
  }
};
