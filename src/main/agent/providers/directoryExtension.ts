import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import type { AppContext } from '../../context';
import { HUMAN_RESPONSE_TIMEOUT_MESSAGE } from '../../../shared/humanInteraction';
import { decideToolCallPermission } from '../../agentSession/tools/policy';
import { assertWorkspaceExecutionContextCurrent } from '../../workspaceExecutionContext';
import { resolvePiToolPath } from '../piToolPaths';
import { canReadDiscoveredSkill, type ReadableSkill } from '../skillReadAccess';
import { t } from '../../../shared/i18n';

/** Directory/rule and safety guard for native tools; mode extension still owns readonly deny. */
export function createSchedulerDirectoryExtension(ctx: AppContext, context: WorkspaceExecutionContext, getSkills?: () => readonly ReadableSkill[]) {
  return (api: ExtensionAPI) => {
    api.on('tool_call', async event => {
      if (!['read', 'write', 'edit', 'grep', 'find', 'ls', 'apply_patch', 'bash', 'powershell', 'execute'].includes(event.toolName)) return;
      try { assertWorkspaceExecutionContextCurrent(ctx.config.get(), context); }
      catch (error) { return { block: true, reason: (error as Error).message }; }
      const decision = decideToolCallPermission({ mode: 'default', planExecuting: false,
        engineToolName: event.toolName, input: event.input as Record<string, unknown>, cwd: context.cwd,
        workspaceContext: context, resolveFilePath: candidate => resolvePiToolPath(event.toolName, candidate, context.cwd),
        allowSkillRead: candidate => canReadDiscoveredSkill(candidate, getSkills?.() ?? []) ||
          ctx.cliInstructionReadAllowed?.(context.workspaceId, candidate) === true,
        hostToolIds: [], hostClassOf: () => 'edit' });
      if (decision.decision === 'deny') return { block: true, reason: decision.ruleReason ?? t('用户拒绝了本次工具调用') };
      if (decision.decision === 'prompt') {
        const allow = t('允许');
        const answer = await ctx.orchestrator?.requestUserQuestion({ approval: true, questions: [{
          id: 'directory-permission', question: t('请求执行 ') + event.toolName,
          detail: [decision.ruleReason, JSON.stringify(decision.updatedInput, null, 2)].filter(Boolean).join('\n\n'),
          options: [{ label: allow }, { label: t('拒绝') }], intent: { kind: 'plan-review', approve: allow }
        }] }, context.workspaceId);
        if (answer?.kind === 'timedOut') return { block: true, reason: HUMAN_RESPONSE_TIMEOUT_MESSAGE };
        const response = answer?.kind === 'answered' && answer.answers.length === 1 ? answer.answers[0] : undefined;
        const confirmed = response?.id === 'directory-permission' && response.custom === undefined &&
          response.selected.length === 1 && response.selected[0] === allow;
        if (!confirmed) return { block: true, reason: t('用户拒绝了本次工具调用') };
        // An approval await cannot preserve a removed or retargeted source folder.
        try { assertWorkspaceExecutionContextCurrent(ctx.config.get(), context); }
        catch (error) { return { block: true, reason: (error as Error).message }; }
      }
      if (decision.updatedInput !== event.input) {
        for (const key of Object.keys(event.input)) delete (event.input as Record<string, unknown>)[key];
        Object.assign(event.input, decision.updatedInput);
      }
    });
  };
}
