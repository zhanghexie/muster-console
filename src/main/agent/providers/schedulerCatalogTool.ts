import type { AppContext } from '../../context';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import type { TurnHiddenTools } from '../../../shared/turnVisibility';
import { executeTool, type ExecuteResult } from '../../capabilities/executor';
import type { ProjectedHostDefinition } from '../../capabilities/catalog/hostProjection';
import { executeProjectedScheduler } from '../../capabilities/projectedScheduler';
import { runWithToolInvocation } from '../../runtimeKernel/toolInvocation';
import { currentDeliveryTurn } from '../orchestrator/deliveryOrigin';
import { runAsAgentWorkspace, runAsSchedulerTool } from '../agentScope';
import { runAsExtensionSchedulerCaller } from '../../extensions/extensionToolCaller';
import { executeWorkerHostAsk } from '../../agentSession/tools/workerHostAsk';

export function executeSchedulerCatalogTool(ctx: AppContext, projected: readonly ProjectedHostDefinition[],
  name: string, args: unknown, opts: { workspace: WorkspaceExecutionContext; callerId: string; callId: string;
    signal?: AbortSignal; hidden?: TurnHiddenTools }): Promise<ExecuteResult> {
  const { workspace, callerId, callId, signal, hidden } = opts;
  const execute = (target: string, params: Record<string, unknown>) => executeTool(ctx, target, JSON.stringify(params), { signal });
  const turn = currentDeliveryTurn(workspace.workspaceId);
  return runAsAgentWorkspace(workspace.workspaceId, () => runWithToolInvocation({
    sessionId: `orchestrator:${workspace.workspaceId}`, toolCallId: callId,
    ...(turn ? { turnId: turn.turnId, schedulerSessionId: turn.schedulerSessionId,
      remote: turn.remote, remoteScope: turn.remoteScope, actionId: name } : {})
  }, () =>
    runAsExtensionSchedulerCaller(workspace, callerId, () => runAsSchedulerTool(async () => {
      signal?.throwIfAborted();
      if (!projected.some(entry => entry.name === name)) return execute(name, (args ?? {}) as Record<string, unknown>);
      try {
        const value = await executeProjectedScheduler(projected, name, (args ?? {}) as Record<string, unknown>, {
          isCurrent: () => !signal?.aborted,
          resolveSession: ref => { try { return ctx.sessions.get(ctx.sessions.resolveSessionRef({ sessionId: ref }).id); } catch { return undefined; } },
          sessionIdentity: id => ctx.sessions.peek(id),
          execute,
          async ask() {
            const orchestrator = ctx.orchestrator;
            if (!orchestrator) throw new Error('Scheduler question channel is unavailable');
            const result = await executeWorkerHostAsk(args,
              (question, cancel) => orchestrator.requestUserQuestion(question, workspace.workspaceId, cancel), signal);
            return { ok: true, result };
          }
        }, hidden);
        if (name === 'host.sessions.update') {
          if ((value as { ok: boolean }).ok) return { ok: true, result: value };
          return { ok: false, result: value, error: (value as { failed?: { error: string } }).failed?.error };
        }
        return value as ExecuteResult;
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    }))));
}
