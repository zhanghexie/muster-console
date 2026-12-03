import { app } from 'electron';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SessionMeta } from '../../shared/types';
import type { WorkerTargetSelection } from '../../shared/workerRouting';
import { stableStringify, type WorkflowDelegateRequest } from '../../shared/workflow';
import { buildWorkerTaskMessage } from '../../shared/workerBrief';
import { resolveLaunchConfiguration } from '../../shared/guiInheritMeta';
import type { AppContext } from '../context';
import { holdMailboxWake } from '../messages/wake';
import { semanticOperationsFor } from '../runtimeKernel/semanticOperations';
import { assertSessionTargetCurrent, legacySessionSourceRoot, resolveSessionTarget, type SessionTargetInput } from '../sessions/targets';
import { captureWorkerRoute } from '../tasks/workerRouting';
import { shouldQueueDelegate } from '../tasks/delegateQueue';
import type { WorkflowDelegateResult } from './runtime';
import { workflowOutputHarnessIssue } from './workerOutputHarness';

function failure(message: string): Error {
  return new Error(`${message}。请处理原会话后重试，或将定时会话改为每次新建。`);
}

export function scheduledWorkflowAssistantMessageId(creationKey: string): string {
  return `workflow-assistant-${creationKey}`;
}

function checkSession(ctx: AppContext, workspaceId: string, input: WorkflowDelegateRequest): SessionMeta {
  const session = input.reuseSessionId && ctx.sessions.get(input.reuseSessionId);
  if (!session || session.archived || session.status === 'exited') throw failure('定时工作流的原会话已关闭、归档或删除');
  if (session.workspaceId !== workspaceId || session.meta?.workflowGraphId !== input.graphId ||
      session.meta.workflowNodeId !== input.nodeId || session.meta.workflowRoleId !== input.roleId ||
      session.meta.workflowOutputProtocol !== input.workerOutputProtocol || !session.meta.creationKey ||
      !!session.worktreePath !== input.isolate) {
    throw failure('定时工作流的原会话与当前节点、角色或隔离配置不一致');
  }
  if (!ctx.sessions.isChatRuntime(session.runtime) || !session.runtimeResumeToken?.trim()) {
    throw failure('原 Harness 没有可确认的持续会话或历史恢复标识');
  }
  return session;
}

/** A reused Worker receives a new host assignment in its existing native conversation. */
export async function reuseScheduledWorkflowWorker(
  ctx: AppContext, workspaceId: string, input: WorkflowDelegateRequest,
  source: SessionTargetInput, requestedTarget: WorkerTargetSelection | undefined, signal?: AbortSignal
): Promise<WorkflowDelegateResult> {
  const host = ctx.agentSessions;
  if (!host) throw failure('Worker 会话宿主不可用');
  const prior = checkSession(ctx, workspaceId, input);
  const sessionId = prior.id;
  const taskId = `workflow-task-${input.creationKey}`;
  const assistantId = scheduledWorkflowAssistantMessageId(input.creationKey);
  const assignment = {
    creationKey: input.creationKey,
    workflowRunId: input.runId,
    workflowGraphRunId: input.runId,
    workflowGraphId: input.graphId,
    workflowNodeId: input.nodeId,
    workflowAttemptId: input.attemptId,
    workflowRoleId: input.roleId,
    workflowOutputProtocol: input.workerOutputProtocol,
    workflowAssistantMessageId: assistantId
  };
  const operations = semanticOperationsFor(ctx, sessionId, app.getPath('userData'), ctx.sessionLogs);
  return operations.serial('workflow.continuation', () => operations.run('gui.task', taskId, [taskId], async () => {
    signal?.throwIfAborted();
    const session = checkSession(ctx, workspaceId, input);
    const creationKey = session.meta!.creationKey;
    const runtimeId = session.runtime!;
    const target = await resolveSessionTarget(ctx.config.get(), source);
    const choices = requestedTarget ? (await captureWorkerRoute(ctx, target, requestedTarget)).candidates : undefined;
    const defaultRuntime = resolveLaunchConfiguration({}, undefined, ctx.config.get().defaultRuntime, id => ctx.sessions.isChatRuntime(id)).runtime;
    const validate = (expectedKey = creationKey) => {
      signal?.throwIfAborted();
      assertSessionTargetCurrent(ctx.config.get(), target);
      const current = checkSession(ctx, workspaceId, input);
      if (host.isBusy(sessionId) || current.lifecycle === 'working' || current.lifecycle === 'blocked' || current.phase?.value === 'needs_you') {
        throw failure('定时工作流的原会话正在执行或等待处理');
      }
      if (current.meta!.creationKey !== expectedKey || current.runtime !== runtimeId || current.runtimeResumeToken !== session.runtimeResumeToken) {
        throw failure('定时工作流的原会话归属已变化');
      }
      const captured = legacySessionSourceRoot(ctx.config.get(), current);
      if (!captured || captured.rootId !== target.sourceRoot.rootId || captured.cwd !== target.sourceRoot.cwd) {
        throw failure('定时工作流的原会话来源目录已变化');
      }
      const issue = workflowOutputHarnessIssue(ctx, runtimeId);
      if (issue) throw failure(issue);
      if (creationKey === input.creationKey) return;
      const route = current.workerRouting?.attempts.at(-1)?.config;
      if (choices ? !route || !choices.some(choice => stableStringify(choice.config) === stableStringify(route))
        : input.routing !== undefined || route || defaultRuntime !== runtimeId) {
        throw failure('定时工作流的原会话与当前 Harness 或模型路由不一致');
      }
    };
    validate();
    const releaseWake = holdMailboxWake(ctx, sessionId, workspaceId);
    try {
      if (!host.isOpen(sessionId)) await ctx.sessions.respawn(sessionId);
      validate();
      const previous = Object.fromEntries(Object.keys(assignment).map(key => [key, session.meta?.[key]]));
      await ctx.sessions.bindWorkflowWorkerAssignment(sessionId, creationKey, assignment, validate);
      let result: Awaited<ReturnType<typeof host.send>>;
      try {
        // The same Worker still consumes one workspace execution slot on a new turn.
        while (shouldQueueDelegate(ctx, workspaceId)) {
          validate(input.creationKey);
          await sleep(250, undefined, { signal });
        }
        validate(input.creationKey);
      } catch (error) {
        await ctx.sessions.bindWorkflowWorkerAssignment(sessionId, input.creationKey, previous, () => {});
        throw error;
      }
      try {
        result = await host.send(sessionId, buildWorkerTaskMessage(input.task), undefined, {
          source: 'scheduler', fromInject: true, workerTask: true, requireIdle: true, steerOnBusy: false,
          messageId: taskId, workflowAssistantMessageId: assistantId
        });
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { deliveryUncertain: true });
      }
      if (!result.ok) {
        await ctx.sessions.bindWorkflowWorkerAssignment(sessionId, input.creationKey, previous, () => {});
        throw failure(`定时工作流无法续用会话：${result.error === 'busy' ? '会话正在执行' : result.error ?? '投递被拒绝'}`);
      }
      if (result.queued || result.steered || result.steerUnsupported) {
        throw Object.assign(failure('定时工作流未取得独立新回合的投递回执'), { deliveryUncertain: true });
      }
      return { sessionId, sessionName: session.name, taskId: input.creationKey, isolate: input.isolate };
    } finally {
      releaseWake();
    }
  }, result => !!result.sessionId));
}
