import type { AppContext } from '../../context';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import type { TurnHiddenTools } from '../../../shared/turnVisibility';
import { executeTool, type ExecuteResult } from '../../capabilities/executor';
import type { ProjectedHostDefinition } from '../../capabilities/catalog/hostProjection';
import { executeProjectedScheduler } from '../../capabilities/projectedScheduler';
import { runWithToolInvocation } from '../../runtimeKernel/toolInvocation';
import { requireLiveDeliveryTurn } from '../orchestrator/deliveryOrigin';
import { currentExecution, runAsSchedulerTool } from '../agentScope';
import { runAsExtensionSchedulerCaller } from '../../extensions/extensionToolCaller';
import { executeWorkerHostAsk } from '../../agentSession/tools/workerHostAsk';

export async function executeSchedulerCatalogTool(ctx: AppContext, projected: readonly ProjectedHostDefinition[],
  name: string, args: unknown, opts: { workspace: WorkspaceExecutionContext; callerId: string; callId: string;
    signal?: AbortSignal; hidden?: TurnHiddenTools }): Promise<ExecuteResult> {
  const { workspace, callerId, callId, hidden } = opts;
  const { workspaceId } = workspace;
  try {
    const turn = requireLiveDeliveryTurn(workspaceId);
    if (!turn || currentExecution()) throw new Error('Scheduler tool requires its own live scheduler turn.');
    const signal = AbortSignal.any([turn.lifetime.signal, ...(turn.remoteSignal ? [turn.remoteSignal] : []),
      ...(opts.signal ? [opts.signal] : [])]);
    const assertCurrent = () => {
      if (turn.remote && (!turn.remoteScope || ctx.isRemoteDeliveryAuthorized?.(turn.remoteScope) !== true)) {
        throw new Error('The remote scheduler conversation is no longer authorized.');
      }
    };
    return await runWithToolInvocation({
      sessionId: `orchestrator:${workspaceId}`, toolCallId: callId, turnId: turn.turnId,
      schedulerSessionId: turn.schedulerSessionId, remote: turn.remote, remoteScope: turn.remoteScope, actionId: name
    }, () => runAsExtensionSchedulerCaller(workspace, callerId, () => runAsSchedulerTool(async execution => {
      const execute = (target: string, params: Record<string, unknown>) =>
        executeTool(ctx, target, JSON.stringify(params), { execution });
      if (!projected.some(entry => entry.name === name)) return execute(name, (args ?? {}) as Record<string, unknown>);
      const value = await executeProjectedScheduler(projected, name, (args ?? {}) as Record<string, unknown>, {
        isCurrent: () => { execution.assertCurrent(); return true; },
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
    }, { workspaceId, signal, assertCurrent })));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
