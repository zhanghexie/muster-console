/**
 * 图工作流 IPC：渲染层动作面——概览（清单 + 活跃/最近 run）、
 * 在卡片上答复问用户的问题、取消（可一并关闭派出的会话）、信任 / 撤销信任、
 * 停用 / 启用触发、删除工作流（移到回收站）、清理运行历史。
 * 变化推送走 workflow:changed（wiring.ts 节流），这里只是拉取与动作。
 */
import { handle } from './handle';
import type { AppContext } from '../context';
import { getWorkflowRuntime } from '../workflow/runtimeRef';
import type { WorkflowDefinitionUpdate, WorkflowOverview, WorkflowRunDetailsResult } from '../../shared/workflow';
import { WorkflowGraphError, workflowGraphErrorMessage } from '../../shared/workflowRunErrors';
import { t } from '../../shared/i18n';

const EMPTY: WorkflowOverview = { workflows: [], active: [], recent: [] };

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function registerWorkflowIpc(ctx: AppContext): void {
  const wsOf = (v: unknown): string => str(v) || ctx.config.get().activeWorkspaceId;
  const graphScope = (v: unknown): string => {
    const ws = str(v);
    if (!ws) throw new Error(t('工作流工作区不可用'));
    return ws;
  };
  const rt = () => {
    const r = getWorkflowRuntime();
    if (!r) throw new Error(t('工作流运行时未就绪'));
    return r;
  };

  handle('workflow:navigation', (_e, workspaceId: string) => {
    const ws = graphScope(workspaceId);
    return getWorkflowRuntime()?.navigation(ws) ?? { definitions: [], runs: [], sessionOwners: {} };
  });

  handle('workflow:definitionDetails', (_e, workspaceId: string, workflowId: string) =>
    getWorkflowRuntime()?.definitionDetails(graphScope(workspaceId), str(workflowId)) ?? null);

  handle('workflow:updateDefinition', (_e, workspaceId: string, workflowId: string, edit: WorkflowDefinitionUpdate) =>
    rt().updateDefinition(graphScope(workspaceId), str(workflowId), edit));

  handle('workflow:start', (_e, workspaceId: string, workflowId: string, args: unknown, fingerprint: string) =>
    rt().startDefinition(graphScope(workspaceId), str(workflowId), args, fingerprint));

  handle('workflow:overview', (_e, workspaceId: string): WorkflowOverview => {
    const r = getWorkflowRuntime();
    if (!r) return EMPTY;
    try {
      return r.overview(wsOf(workspaceId));
    } catch {
      return EMPTY;
    }
  });

  handle('workflow:runDetails', (_e, workspaceId: string, runId: string): WorkflowRunDetailsResult => {
    const ws = str(workspaceId);
    const id = str(runId);
    if (!ws || !id) return null;
    return getWorkflowRuntime()?.runDetails(ws, id) ?? null;
  });

  handle('workflow:graphControl', async (_e, workspaceId: string, runId: string, action: unknown, options: unknown) => {
    try {
      await rt().graphControl(graphScope(workspaceId), str(runId), action, options);
    } catch (error) {
      if (error instanceof WorkflowGraphError) throw new Error(workflowGraphErrorMessage(error.message, error.code));
      throw error;
    }
  });

  /** 只答问用户的问题；问调度的由调度 workflow.reply 答 */
  handle('workflow:answer', (_e, workspaceId: string, runId: string, askId: string, answer: unknown) => {
    const ws = wsOf(workspaceId);
    const { ask } = rt().pendingHumanAsk(ws, str(runId));
    if (ask.askId !== str(askId)) throw new Error(t('问题已变化，请刷新后再答'));
    rt().answerHuman(ws, str(runId), ask.askId, answer ?? null);
    return true;
  });

  handle('workflow:trust', (_e, workspaceId: string, name: string, fingerprint: unknown) =>
    rt().trust(graphScope(workspaceId), str(name), 'human', str(fingerprint)));

  handle('workflow:revokeTrust', (_e, workspaceId: string, name: string) => {
    rt().revokeTrust(wsOf(workspaceId), str(name));
    return true;
  });

  handle('workflow:setTriggers', (_e, workspaceId: string, name: string, enabled: boolean) => {
    rt().setTriggersEnabled(wsOf(workspaceId), str(name), enabled === true);
    return true;
  });

  handle('workflow:clearRuns', (_e, workspaceId: string, runIds?: string[]) =>
    rt().clearRuns(wsOf(workspaceId), Array.isArray(runIds) ? runIds.map(str).filter(Boolean) : undefined)
  );

  handle('workflow:delete', async (_e, workspaceId: string, name: string) => {
    await rt().deleteWorkflow(wsOf(workspaceId), str(name));
    return true;
  });
}
