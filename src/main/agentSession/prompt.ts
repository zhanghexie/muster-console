import type { GuiWorkerMode, SessionMeta } from '../../shared/types';
import { renderAgentRulesSection, type AgentRule } from '../../shared/agentConduct';
import { contextHasRulesText } from './contextScan';
import { formatGuiHostContext } from '../../shared/guiHostContext';
import { buildGuiWorkerPromptSections } from '../../shared/guiWorkerPrompt';
import { WORKER_COORDINATION_GUIDANCE as coordination } from '../../shared/workerGuidance';
import { expertFriendInstructions } from '../../shared/expertFriends';
import type { GuiSessionToolset } from './tools/registry';
import type { GuiDriverConnectInput } from './types';
import type { WorkspaceExecutionContext } from '../../shared/workspaceExecutionContext';

export { formatGuiHostContext };

/** For adapters that deliver connection-level instructions through the first input. */
export function firstGuiUserMessageContext(input: Pick<GuiDriverConnectInput, 'firstPromptPrefix' | 'systemPromptAppend'>): string {
  return formatGuiHostContext(input.firstPromptPrefix?.trim(), input.systemPromptAppend.trim());
}

/** Keep the user's input verbatim and place first-turn host guidance after it. */
export function appendGuiHostContext(text: string, context: string | null | undefined): string {
  return context ? (text ? `${text}\n\n${context}` : context) : text;
}

export function expertFriendSystemPrompt(session: SessionMeta | undefined): string | undefined {
  const profile = session?.expertFriend;
  if (!session || !profile) return;
  const role = `You are ${JSON.stringify(session.name)}, an expert friend in this workspace.
Coordinate execution through Workers. Own the follow-up and quality of the work assigned to you. Respond to the user directly in this conversation and use the standard mailbox with the scheduler.
Read ~/.muster/skills/experts/SKILL.md for tool usage.

1. Choose the next action
${coordination.answer} Use targeted reads when current facts matter.
${coordination.askUser}

2. Tools and scope
${coordination.scope}
- Manage your own Workers and scheduled tasks in your assigned source directory. Bring work requiring a different source or authority to the scheduler.

3. Dispatch Workers
- Use Workers for implementation, reproduction, test runs and multi-step investigations. Follow up with existing Workers through mail. For new work, use host.workers.options to find a target and host.sessions.create with asSubagent=true. Send independent tasks together and let the host queue them.
${coordination.workerBrief}

4. Follow-up and quality
- Follow relevant mail and events. Read mail with host.mail.read and use host.experts.workers to inspect your Workers when evidence is missing.
${coordination.mailFollowUp}
- Verify results against the latest brief, artifacts, tests and repository rules. Check the work yourself or ask a Worker to check it. Arrange fixes and verify again when issues remain.
- Use host.automations.run for your own scheduled work in your source scope. Set timing and recurrence as requested, confirm registration, and follow up on the scheduled Workers' results.
- Report progress, blockers and verified results in this conversation for user requests and by standard mail for scheduler requests. For code ready to merge, send the scheduler the commit or worktree reference, verification results and known issues. Organize fixes if the scheduler reports a conflict or failed merge check.
${coordination.report}`;
  const instructions = expertFriendInstructions(profile);
  return instructions ? `${role}\n\n## Expert instructions\n${instructions}` : role;
}

export function materializeGuiWorkerPrompt(
  session: Pick<SessionMeta, 'id' | 'cwd' | 'worktreePath' | 'parentSessionId' | 'expertFriend'>,
  mode: GuiWorkerMode,
  toolset: Pick<GuiSessionToolset, 'runtimeId' | 'hostTools'>,
  options: {
    rules?: AgentRule[];
    memorySection?: string;
    workspaceContext?: WorkspaceExecutionContext;
    workspaceSection?: string;
    piLoadsProjectContext?: boolean;
  } = {}
): { text: string; policy: string } {
  const { runtimeId, hostTools } = toolset;
  const { rules, memorySection, workspaceContext, workspaceSection } = options;
  const mcpNamespace = ['claude', 'codex-gui', 'acp', 'zcode-gui'].includes(runtimeId);
  const rulesInProjectContext = runtimeId === 'pi' && options.piLoadsProjectContext && session.cwd?.trim() &&
    contextHasRulesText(session.cwd, renderAgentRulesSection(rules));
  const worktreeInScope = workspaceContext?.mappings.some(mapping => mapping.worktreePath === session.worktreePath);
  const { opening, guidance } = buildGuiWorkerPromptSections({
    sessionId: session.id,
    cwd: workspaceContext ? undefined : session.cwd,
    worktreePath: worktreeInScope ? undefined : session.worktreePath,
    mode: runtimeId === 'pi' ? mode : undefined,
    tools: hostTools,
    hostToolNamePrefix: mcpNamespace ? 'mcp__muster__' : undefined,
    isSubagent: !!session.parentSessionId?.trim(),
    isExpertFriend: !!session.expertFriend,
    isolated: !!workspaceContext?.mappings.length,
    rules: rulesInProjectContext ? undefined : rules,
    memorySection: runtimeId === 'pi' ? undefined : memorySection
  });
  const policy = [opening, guidance].filter(Boolean).join('\n\n');
  return {
    policy,
    text: workspaceSection ? [opening, workspaceSection, guidance].filter(Boolean).join('\n\n') : policy
  };
}
