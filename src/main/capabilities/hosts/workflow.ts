/**
 * workflow.*：调度管理声明图。产物工具使用宿主绑定的节点会话身份。
 * 问人：approval 节点默认亮在工作流面板由用户直接答；调度可调 workflow.askHuman
 * 代为弹问题卡，用户答案直接回写节点（调度不改写、不代答）；workflow.reply 拒答问人的问题。
 */
import type { AppContext } from '../../context';
import { currentAgentSessionId, currentAgentWorkspaceId, isSchedulerInvocation } from '../../agent/agentScope';
import { getWorkflowRuntime } from '../../workflow/runtimeRef';
import type { WorkflowRuntime, WorkflowWorkerOutputOwner } from '../../workflow/runtime';
import { buildHumanAskMapped, describeWorkflowRun, humanAnswerFromOutcome } from '../../../shared/workflow';
import { hasWorkflowOutputProtocol } from '../../../shared/workflowOutputTools';
import { t } from '../../../shared/i18n';
import { HUMAN_RESPONSE_TIMEOUT_MESSAGE } from '../../../shared/humanInteraction';
import { resolveToolActor } from './actors';

function requireWorkflowRuntime(): WorkflowRuntime {
  const rt = getWorkflowRuntime();
  if (!rt) throw new Error(t('工作流运行时未就绪'));
  return rt;
}

function requireScheduler(): WorkflowRuntime {
  if (!isSchedulerInvocation()) throw new Error(t('仅调度 Agent 可用该工具（工作流由调度编排）'));
  return requireWorkflowRuntime();
}

export function workflowOutputOwner(ctx: AppContext, args: Record<string, unknown>): WorkflowWorkerOutputOwner {
  const actor = resolveToolActor(args);
  if (actor.role !== 'worker' || currentAgentSessionId() !== actor.id) {
    throw new Error('Workflow output tools require an authenticated workflow Worker.');
  }
  const session = ctx.sessions.get(actor.id);
  const { workflowRunId, workflowNodeId, workflowAttemptId, creationKey } = session?.meta ?? {};
  if (!session?.workspaceId || session.archived || !hasWorkflowOutputProtocol(session.meta) ||
    !workflowRunId || !workflowNodeId || !workflowAttemptId || !creationKey) {
    throw new Error('The calling session has no active workflow output scope.');
  }
  const expectedAssistant = session.meta?.workflowAssistantMessageId;
  const owner = { workspaceId: session.workspaceId, sessionId: actor.id, runId: workflowRunId,
    nodeId: workflowNodeId, attemptId: workflowAttemptId, creationKey };
  const assistantMessageId = ctx.agentSessions?.currentAssistantMessageId(actor.id) ?? undefined;
  if (expectedAssistant && assistantMessageId !== expectedAssistant && !requireWorkflowRuntime().isWorkerContinuationTurn(owner, assistantMessageId)) {
    throw new Error('Workflow output tools are available to the current scheduled assignment turn.');
  }
  return { ...owner, ...(assistantMessageId ? { assistantMessageId } : {}) };
}

function wsOf(ctx: AppContext, workspaceId?: string): string {
  const cfg = ctx.config.get();
  return workspaceId?.trim() || currentAgentWorkspaceId() || cfg.activeWorkspaceId;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export const workflowHost = {
  'workflow.submitOutput': (ctx: AppContext, args: Record<string, unknown> & { output: unknown; summary?: string }) => {
    const owner = workflowOutputOwner(ctx, args);
    const assistantMessageId = ctx.agentSessions?.currentAssistantMessageId?.(owner.sessionId) ?? undefined;
    return requireWorkflowRuntime().submitWorkerOutput({ ...owner, assistantMessageId }, { output: args.output, summary: args.summary });
  },

  'workflow.readOutput': (ctx: AppContext, args: Record<string, unknown> & { list?: boolean; nodeId?: string; offset?: number; maxChars?: number }) => {
    const owner = workflowOutputOwner(ctx, args);
    const { list, nodeId, offset, maxChars } = args;
    return requireWorkflowRuntime().readWorkerOutput(owner, { list, nodeId, offset, maxChars });
  },

  'workflow.list': (ctx: AppContext, args: { workspaceId?: string }) => requireScheduler().list(wsOf(ctx, args?.workspaceId)),

  'workflow.validate': (ctx: AppContext, args: { name?: string; workspaceId?: string }) =>
    requireScheduler().validate(wsOf(ctx, args?.workspaceId), str(args?.name)),

  'workflow.start': async (ctx: AppContext, args: { name?: string; args?: unknown; workspaceId?: string }, opts?: { signal?: AbortSignal }) => {
    const rt = requireScheduler();
    const params = args?.args && typeof args.args === 'object' && !Array.isArray(args.args) ? (args.args as Record<string, unknown>) : {};
    const rec = await rt.startRun(wsOf(ctx, args?.workspaceId), str(args?.name), params, { signal: opts?.signal });
    return { ...describeWorkflowRun(rec, Date.now(), { logTail: 0 }), note: t('已启动；进度与待答问题会以编排事件送来，不必轮询') };
  },

  'workflow.get': (ctx: AppContext, args: { runId?: string; logTail?: number; workspaceId?: string; nodeId?: string }) =>
    requireScheduler().get(
      wsOf(ctx, args?.workspaceId),
      str(args?.runId),
      typeof args?.logTail === 'number' ? Math.max(0, Math.min(200, Math.floor(args.logTail))) : args?.nodeId ? 0 : 20,
      str(args?.nodeId) || undefined
    ),

  'workflow.cancel': (ctx: AppContext, args: { runId?: string; reason?: string; closeSessions?: boolean; workspaceId?: string }) =>
    requireScheduler().cancel(wsOf(ctx, args?.workspaceId), str(args?.runId), str(args?.reason), {
      closeSessions: args?.closeSessions === true
    }),

  'workflow.reply': (ctx: AppContext, args: { runId?: string; askId?: string; answer?: unknown; workspaceId?: string }) =>
    requireScheduler().reply(wsOf(ctx, args?.workspaceId), str(args?.runId), str(args?.askId), args?.answer ?? null),

  'workflow.askHuman': async (ctx: AppContext, args: { runId?: string; workspaceId?: string }) => {
    const rt = requireScheduler();
    const ws = wsOf(ctx, args?.workspaceId);
    const runId = str(args?.runId);
    const { name, ask } = rt.pendingHumanAsk(ws, runId);
    if (!ctx.orchestrator) throw new Error(t('调度会话未就绪'));
    const outcome = await ctx.orchestrator.requestUserQuestion(buildHumanAskMapped(name, ask), ws);
    if (outcome.kind === 'timedOut') throw new Error(HUMAN_RESPONSE_TIMEOUT_MESSAGE);
    const r = humanAnswerFromOutcome(outcome, ask);
    if (!r.ok) {
      return { ok: false, runId, note: t('用户没有作答（卡片被取消、空提交或回合结束），问题仍挂着，之后可再调 workflow.askHuman') };
    }
    rt.answerHuman(ws, runId, ask.askId, r.answer);
    return { ok: true, runId, answer: r.answer, note: t('答案已回写，工作流继续执行') };
  }
};
