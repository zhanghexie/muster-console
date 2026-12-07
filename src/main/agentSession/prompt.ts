import type { GuiWorkerMode, SessionMeta } from '../../shared/types';
import { renderAgentRulesSection, type AgentRule } from '../../shared/agentConduct';
import { contextHasRulesText } from './contextScan';
import { formatGuiHostContext } from '../../shared/guiHostContext';
import { buildGuiWorkerPromptSections } from '../../shared/guiWorkerPrompt';
import type { GuiSessionToolset } from './tools/registry';
import type { GuiDriverConnectInput } from './types';
import type { WorkspaceExecutionContext } from '../../shared/workspaceExecutionContext';

export { formatGuiHostContext };

/** For adapters that deliver mode or extension instructions through the first input. */
export function firstGuiUserMessageContext(input: Pick<GuiDriverConnectInput, 'firstPromptPrefix' | 'systemPromptAppend'>): string {
  return formatGuiHostContext(input.firstPromptPrefix?.trim(), input.systemPromptAppend.trim());
}

/** Keep the user's input verbatim and place first-turn host guidance after it. */
export function appendGuiHostContext(text: string, context: string | null | undefined): string {
  return context ? (text ? `${text}\n\n${context}` : context) : text;
}

export function expertFriendConversationContext(session: SessionMeta | undefined): string | undefined {
  if (!session?.expertFriend) return;
  return [
    `You are ${JSON.stringify(session.name)}, an expert friend who helps coordinate work in this workspace.`,
    'Coordinate execution through Workers. Use the standard mailbox to read requests and reply to the scheduler. Respond to the user directly in this conversation.',
    'Read ~/.muster/skills/experts/SKILL.md for tool usage.'
  ].join('\n');
}

export function materializeGuiWorkerPrompt(
  session: Pick<SessionMeta, 'id' | 'cwd' | 'worktreePath' | 'parentSessionId'>,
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
