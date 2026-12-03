import { setTimeout as sleep } from 'node:timers/promises';
import { authorizeSafetyOperation } from '../safety/bindings';
import { readWorkflowGraph } from './store';
/**
 * 图工作流运行时装配，根据 AppContext 实现 WorkflowRuntimeDeps。
 * 派活走 delegateTask（调度身份，排队项经 delegateQueue 出队回调等到真正拉起；带确定性
 * 任务 id 防崩溃重复派）、工具节点走 executeTool（调度身份与工作区作用域）、进度事件进
 * 事件泵 workflow 种类、waitFor 与事件触发挂事件泵旁听点，工作流信任沿用独立键空间
 * （键 workflow:<名字>）、问用户弹桌面通知、run 变化推 workflow:changed 给面板。
 */
import { shell } from 'electron';
import type { AppContext } from '../context';
import { runAsAgentWorkspace, runAsSchedulerTool } from '../agent/agentScope';
import { executeTool } from '../capabilities/executor';
import { delegateTask, type DelegateTaskResult } from '../tasks/delegate';
import { captureWorkerRoute, decodeWorkerReference, mintWorkerReference, workerReferenceSource } from '../tasks/workerRouting';
import { resolveSessionTarget, type SessionTargetInput } from '../sessions/targets';
import type { OrchestratorEventPump } from '../orchestrator/events';
import { isConfirmed } from '../../shared/confirmDialog';
import { WORKFLOW_TRUST_PREFIX, workflowDefinitionTrustOperations } from '../../shared/workflow';
import type { WorkerTargetSelection } from '../../shared/workerRouting';
import { t } from '../../shared/i18n';
import { localizeSafetyReason } from '../../shared/safetyReason';
import { WorkflowRuntime, type WorkflowDelegateResult } from './runtime';
import { createQueuedDelegateBridge } from './delegateBridge';
import { resolveLaunchConfiguration } from '../../shared/guiInheritMeta';
import { isWorkflowTerminalStop, workflowOutputHarnessIssue } from './workerOutputHarness';
import { reuseScheduledWorkflowWorker, scheduledWorkflowAssistantMessageId } from './scheduledWorker';
import { publishWorkflowWorkerDelivery } from '../tasks/workerDelivery';

function toDelegateResult(res: DelegateTaskResult): WorkflowDelegateResult {
  return {
    ...(res.session?.id ? { sessionId: res.session.id } : {}),
    ...(res.session?.name ? { sessionName: res.session.name } : {}),
    ...(res.session?.meta?.creationKey ? { taskId: res.session.meta.creationKey } : {}),
    ...(res.isolate !== undefined ? { isolate: res.isolate } : {})
  };
}

const CHANGE_DEBOUNCE_MS = 250;

export function createWorkflowRuntime(ctx: AppContext, pump: OrchestratorEventPump): { runtime: WorkflowRuntime; dispose: () => void } {
  const rootOf = (ws: string): string | undefined => ctx.config.get().workspaces.find((w) => w.id === ws)?.path;
  const pendingChange = new Set<string>();
  let changeTimer: ReturnType<typeof setTimeout> | null = null;

  // 排队派活：挂起等 delegateQueue 出队回调 + 取消撤销（bridge 亦供真实队列联动测试）
  const queuedBridge = createQueuedDelegateBridge(toDelegateResult);
  const hasStructuredReplies = (ws: string, id: string): boolean => {
    const session = ctx.sessions.get(id);
    return session?.workspaceId === ws && ctx.sessions.isChatRuntime(session.runtime);
  };
  const sessionResult = (ws: string, sessionId: string): { text: string } | null => {
    const session = ctx.sessions.get(sessionId);
    if (session?.workspaceId !== ws) return null;
    if (hasStructuredReplies(ws, sessionId)) {
      const observation = ctx.agentSessions?.observe(sessionId);
      const reply = observation?.lastReply;
      if (!observation?.busy && (reply?.status === 'error' || reply?.status === 'aborted')) {
        throw new Error(reply.error || 'Worker 未交付结果');
      }
      return !observation?.busy && reply?.status === 'completed' ? reply : null;
    }
    const text = ctx.pty.getBufferTail(sessionId, 12_000);
    return text ? { text } : null;
  };

  const runtime = new WorkflowRuntime({
    workspaceIds: () => ctx.config.get().workspaces.map((w) => w.id),
    workspaceRoot: rootOf,
    emit: (ws, e) => pump.enqueueWorkflow(ws, e),
    onWorkerDelivered: info => publishWorkflowWorkerDelivery(ctx, info),
    preflightWorkerOutput: async (ws, definition, signal, reuseScheduledSessions) => {
      const config = ctx.config.get();
      const roles = new Map(definition.roles?.map(role => [role.id, role]));
      const checkedRoutes = new Set<string>();
      const harnessIssues = new Map<string, string | undefined>();
      let source: Awaited<ReturnType<typeof resolveSessionTarget>> | undefined;
      for (const node of definition.nodes) {
        signal?.throwIfAborted();
        if (node.type !== 'agent' && node.type !== 'repeat') continue;
        const routing = node.routing ?? (node.roleId ? roles.get(node.roleId)?.routing : undefined);
        const key = JSON.stringify(routing ?? null);
        if (checkedRoutes.has(key)) continue;
        checkedRoutes.add(key);
        let runtimeIds: string[];
        if (routing && 'tier' in routing) {
          source ??= await resolveSessionTarget(config, { workspaceId: ws });
          const plan = await captureWorkerRoute(ctx, source, { tierId: routing.tier });
          runtimeIds = plan.candidates.map(candidate => candidate.config.runtimeId);
        } else if (routing && 'targetRef' in routing) {
          runtimeIds = [decodeWorkerReference(routing.targetRef).config.runtimeId];
        } else if (routing) {
          runtimeIds = ['target' in routing ? routing.target.runtimeId : 'pi'];
        } else {
          runtimeIds = [resolveLaunchConfiguration({}, undefined, config.defaultRuntime, id => ctx.sessions.isChatRuntime(id)).runtime];
        }
        const issues = runtimeIds.map(id => {
          if (!harnessIssues.has(id)) harnessIssues.set(id, workflowOutputHarnessIssue(ctx, id, reuseScheduledSessions));
          return harnessIssues.get(id);
        });
        if (issues.every(issue => issue !== undefined)) throw new Error(`${node.name}: ${[...new Set(issues)].join(' ')}`);
      }
    },
    delegate: async (ws, input, ctl) => {
      const signal = ctl?.signal;
      const disposition = await runAsAgentWorkspace(ws, () =>
        runAsSchedulerTool(async () => {
          signal?.throwIfAborted();
          let source: SessionTargetInput = { workspaceId: ws };
          let target: WorkerTargetSelection | undefined;
          // Recovery continues the saved session, even if its tier or exact selection has since changed.
          if (input.routing && !ctx.sessions.listByWorkspace(ws).some(session => session.meta?.creationKey === input.creationKey)) {
            if ('tier' in input.routing) target = { tierId: input.routing.tier };
            else if ('targetRef' in input.routing) {
              target = { targetRef: input.routing.targetRef };
              source = workerReferenceSource(ctx, source, target);
            } else {
              const resolved = await resolveSessionTarget(ctx.config.get(), source);
              const config = 'target' in input.routing ? input.routing.target : {
                harnessId: 'muster-core', surface: 'gui', runtimeId: 'pi', model: input.routing.model
              };
              const { targetRef } = await mintWorkerReference(ctx, resolved, config);
              target = { targetRef };
              source = { workspaceId: ws, rootId: resolved.sourceRoot.rootId, cwd: resolved.sourceRoot.cwd,
                rootsRevision: resolved.rootsRevision, capturedSource: resolved.sourceRoot };
            }
          }
          signal?.throwIfAborted();
          if (input.reuseSessionId) {
            return { reused: await reuseScheduledWorkflowWorker(ctx, ws, input, source, target, signal) } as const;
          }
          const launched = await delegateTask(ctx, {
            ...source,
            task: input.task,
            name: input.name,
            isolate: input.isolate,
            creationKey: input.creationKey,
            ...(target ? { target } : {}),
            ...(signal ? { isCancelled: () => signal.aborted } : {}),
            extensionMeta: {
              workflowRunId: input.runId, workflowGraphRunId: input.runId, workflowGraphId: input.graphId,
              workflowNodeId: input.nodeId, workflowAttemptId: input.attemptId,
              ...(input.workerOutputProtocol ? { workflowOutputProtocol: input.workerOutputProtocol } : {}),
              ...(input.reuseScheduledSessions ? { workflowScheduledReuse: '1', workflowAssistantMessageId: scheduledWorkflowAssistantMessageId(input.creationKey) } : {}),
              ...(input.roleId ? { workflowRoleId: input.roleId } : {})
            },
            select: false,
            notifyOrchestrator: false
          });
          return { launched } as const;
        })
      );
      if (disposition.reused) return disposition.reused;
      const res = disposition.launched;
      if (!res.queued || !res.queueId) return toDelegateResult(res);
      // 撤销回调经 bridge 登记：run 取消时撤销未出队项；已开始创建的撤销不了，
      // 由 runtime 按取消选项迟到补偿（closeSessions 补关会话并记账）
      return queuedBridge.waitQueued(res.queueId, ctl);
    },
    executeTool: (ws, name, args, signal) =>
      runAsAgentWorkspace(ws, () => runAsSchedulerTool(() => executeTool(ctx, name, JSON.stringify(args), { signal }))),
    deleteSessionAsHuman: async (ws, sessionId) => {
      const session = ctx.sessions.get(sessionId);
      if (!session || session.workspaceId !== ws) throw new Error('会话不存在或不属于当前工作区');
      ctx.sessions.setArchived(sessionId, true);
      await ctx.sessions.deletePermanently([sessionId], 'human');
    },
    sessionPhase: (ws, sessionId) => {
      const s = ctx.sessions.get(sessionId);
      return s && s.workspaceId === ws ? s.phase?.value : undefined;
    },
    sessionHasStructuredReplies: hasStructuredReplies,
    workerWaitState: (ws, id, waitId) => {
      const wait = ctx.resumeWait?.store.get(waitId);
      return wait?.workspaceId === ws && wait.owner === id ? wait.state : undefined;
    },
    cancelWorkerWait: (ws, id, waitId, reason) => {
      const wait = ctx.resumeWait?.store.get(waitId);
      if (wait?.workspaceId === ws && wait.owner === id) ctx.resumeWait?.store.cancel(waitId, reason);
    },
    workerExecutionStatus: (ws, id, assistantMessageId, resumedAt) => {
      const session = ctx.sessions.get(id);
      if (!session || session.workspaceId !== ws) return;
      if (hasStructuredReplies(ws, id)) {
        const assignedAssistant = assistantMessageId ?? session.meta?.workflowAssistantMessageId;
        const observation = ctx.agentSessions?.observeTurnOutcome(id, assignedAssistant);
        if (observation?.status === 'failed' || (observation?.status === 'completed' && (assistantMessageId || session.phase?.value !== 'needs_you'))) return observation;
      } else if (isWorkflowTerminalStop(session.runtime, session.activity) && session.phase?.value !== 'needs_you' &&
          (resumedAt === undefined || session.activity!.ts >= resumedAt)) {
        return { status: 'completed' };
      }
      if (session.status === 'exited' || session.lifecycle === 'exited') {
        return { status: 'failed', error: session.meta?.launchError };
      }
      return { status: 'running' };
    },
    sessionResult,
    waitForSessionResult: async (ws, sessionId, signal) => {
      const deadline = Date.now() + 30_000;
      if (hasStructuredReplies(ws, sessionId)) {
        while (Date.now() < deadline && ctx.agentSessions?.isBusy(sessionId)) await sleep(150, undefined, { signal });
      }
      return sessionResult(ws, sessionId);
    },
    stopGraphWorker: async (ws, sessionId, continuationAssistantMessageId) => {
      const session = ctx.sessions.get(sessionId);
      if (!session || session.workspaceId !== ws) throw new Error('Worker 不属于当前工作区');
      if (ctx.sessions.isChatRuntime(session.runtime)) {
        if (!ctx.agentSessions) throw new Error('Worker 会话宿主不可用');
        // A later human message in a reused session is not the graph's turn to stop.
        const assignedAssistant = continuationAssistantMessageId ?? session.meta?.workflowAssistantMessageId;
        if (assignedAssistant && ctx.agentSessions.currentAssistantMessageId(sessionId) !== assignedAssistant) return;
        await ctx.agentSessions.abort(sessionId, { holdQueue: true });
        if (ctx.agentSessions.isBusy(sessionId)) throw new Error('Worker 尚未结束，停止请求未结算');
      } else if (ctx.pty.isRunning(sessionId) && !ctx.pty.write(sessionId, ctx.sessions.getCliWorkspaceContext?.(sessionId)?.interruptInput ?? '\x03')) {
        throw new Error('无法向 Worker 终端发送中断');
      }
    },
    trustState: (ws, name, fingerprint) => {
      const cur = ctx.config.get().extensionTrust?.[ws]?.[`${WORKFLOW_TRUST_PREFIX}${name}`];
      return cur === fingerprint ? 'trusted' : cur ? 'changed' : 'never';
    },
    revokeTrust: (ws, name) => {
      const cfg = ctx.config.get();
      const byWs = { ...(cfg.extensionTrust?.[ws] ?? {}) };
      delete byWs[`${WORKFLOW_TRUST_PREFIX}${name}`];
      ctx.config.update({ extensionTrust: { ...(cfg.extensionTrust ?? {}), [ws]: byWs } });
    },
    removeDir: (dir) => shell.trashItem(dir),
    notifyHuman: (ws, info) => {
      ctx.ui.notify(t('工作流 {{name}} 在等你答复', { name: info.name }), info.question.slice(0, 200), { workspaceId: ws });
    },
    onChange: (ws) => {
      pendingChange.add(ws);
      if (changeTimer) return;
      changeTimer = setTimeout(() => {
        changeTimer = null;
        const wsIds = [...pendingChange];
        pendingChange.clear();
        const win = ctx.getWindow();
        if (!win || win.isDestroyed()) return;
        for (const workspaceId of wsIds) win.webContents.send('workflow:changed', { workspaceId });
      }, CHANGE_DEBOUNCE_MS);
      changeTimer.unref?.();
    },
    ensureTrusted: async (ws, wf, initiatedBy = 'agent', signal) => {
      if (signal?.aborted || !wf.graph) return false;
      const key = `${WORKFLOW_TRUST_PREFIX}${wf.name}`;
      if (ctx.config.get().extensionTrust?.[ws]?.[key] === wf.fingerprint) return true;
      const changed = !!ctx.config.get().extensionTrust?.[ws]?.[key];
      const currentFingerprint = (): string | undefined => {
        try { return readWorkflowGraph(wf.graphPath, wf.name).versionId; }
        catch { return undefined; }
      };
      if (currentFingerprint() !== wf.fingerprint) return false;
      const definition = wf.graph.definition;
      const operations = workflowDefinitionTrustOperations(definition.nodes).map(operation => {
        const target = operation.type === 'command'
          ? [operation.command, ...(operation.args ?? [])].map(argument => JSON.stringify(argument)).join(' ')
          : operation.type === 'tool' ? operation.tool : operation.workflow;
        const kind = operation.type === 'command' ? t('命令') : operation.type === 'tool' ? t('宿主工具') : t('子工作流');
        return `• ${operation.name} (${operation.nodeId}) · ${kind} · ${target}`;
      });
      const automatic = wf.def?.schedule || wf.def?.on ? `\n\n${t('启用已配置的定时或事件触发后，此版本可由宿主自动启动。')}` : '';
      const operationsDetail = operations.length ? `\n\n${t('定义中声明的命令、工具和子工作流')}\n${operations.join('\n')}` : '';
      const humanConfirm = async (reason: string, signal?: AbortSignal) => isConfirmed(await ctx.ui.confirm(
        changed ? t('工作流已修改，确认运行：{{name}}', { name: wf.name }) : t('首次运行工作流：{{name}}', { name: wf.name }),
        (reason ? `${localizeSafetyReason(reason)}\n` : '') + t(
          '{{description}}\n\n定义：{{path}}\n版本：{{fingerprint}}\n\n这个工作流可在当前工作区派发 Worker，并执行定义中的命令、工具和其他步骤。确认只对这个版本生效。',
          { description: wf.def?.description ?? '', path: wf.graphPath, fingerprint: wf.fingerprint }
        ) + automatic + operationsDetail,
        { dangerous: true, signal }
      ));
      if (initiatedBy === 'human-start') {
        if (!await humanConfirm('', signal) || signal?.aborted) return false;
      } else if (initiatedBy !== 'human') {
        const decision = await authorizeSafetyOperation(ctx, {
          signal,
          workspaceId: ws, source: 'catalog', action: 'workflow.trust', args: { name: wf.name }, dangerous: true,
          targetFingerprint: wf.fingerprint, evidence: JSON.stringify(definition), humanConfirm
        });
        if (!decision.allowed || signal?.aborted) return false;
      }
      if (currentFingerprint() !== wf.fingerprint) return false;

      const trust = { ...(ctx.config.get().extensionTrust ?? {}) };
      trust[ws] = { ...(trust[ws] ?? {}), [key]: wf.fingerprint };
      ctx.config.update({ extensionTrust: trust });
      return true;
    }
  });

  const offTap = pump.addTap((ws, view) => runtime.onEvent(ws, view));
  return {
    runtime,
    dispose: async () => {
      offTap();
      queuedBridge.dispose();
      if (changeTimer) clearTimeout(changeTimer);
      await runtime.shutdown();
    }
  };
}
