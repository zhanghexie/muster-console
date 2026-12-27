import { resolveToolCallArgs } from '../../capabilities/catalog/toolCallArgs';

/** Interactive scheduler policy. Host actions such as review, integration, workflow
 * control and session interruption remain available for acceptance and containment. */
const IMPLEMENTATION_TOOLS = new Set([
  'edit', 'write', 'apply_patch', 'execute',
  'host_terminal_create', 'host_terminal_write', 'host_mcp_call'
]);

export function isSchedulerImplementationTool(name: string): boolean {
  return IMPLEMENTATION_TOOLS.has(name);
}

/** Use only the original desktop user's instruction. Quoting a request later in a
 * message, in a tool result, or in an expanded prompt cannot open the tool set. */
export function requestsSchedulerExecution(text: string | undefined): boolean {
  const first = text?.trimStart().split(/\r?\n/, 1)[0] ?? '';
  if (/^(?:亲自执行|execute personally)\s*[:：]/i.test(first)) return true;
  const clause = first.split(/[,，。！!；;：:]/, 1)[0].trim();
  if (/[?？]|(?:吗|么|没有|为什么|怎么样|会怎样|的话|的时候|了没)/.test(clause)) return false;
  return /^(?:(?:这次|这次的任务|这件事|这个任务)\s*)?(?:请|麻烦)?你(?:自己(?:来)?|亲自(?:来)?)(?:做|执行|处理|修复|修|改|写|跑|运行|检查|测试|把|完成)/.test(clause)
    || /^(?:please\s+)?(?:do (?:this|it|this task) yourself|(?:personally (?:implement|execute|fix|run|edit|handle))\b)/i.test(clause);
}

/** These domain tools also expose ordinary inspection and orchestration actions. */
export function isSchedulerImplementationAction(tool: string, input: Record<string, unknown> = {}): boolean {
  if (tool !== 'host_extensions_run' && tool !== 'host_browser_run') return false;
  const result = resolveToolCallArgs(input);
  if (!result.ok || !result.args || typeof result.args !== 'object' || !('action' in result.args)) return false;
  const action = result.args.action;
  return tool === 'host_extensions_run' ? ['create', 'write', 'removeFile', 'discardDraft'].includes(String(action)) : action === 'evaluate';
}

export const SCHEDULER_DELEGATION_SCOPE =
  `- Answer questions directly from the conversation and available evidence. Use the conversation to decide who should do the work. Dispatch directly to a Worker when the goal is clear and one Worker can execute and verify it. Route work needing continued judgment, repeated Worker coordination, follow-up on recurring checks or exception handling to an Expert Friend. Create one if needed.
- Limit your role to quick dispatch and mail follow-up, reporting progress, blockers and decisions to the user, host acceptance and integration actions, and a final check of the user-visible result. Report failures with their actual status and send technical follow-up to the responsible party.
- Delegate all substantive work, including implementation, reproduction, test runs, root-cause analysis and code review. Assign code review to a dedicated Expert Friend or a Worker with an explicit review brief. Leave source-code searches, source reads, diff inspection and diagnostic commands to the assignee.
- Read only the skills, docs, task and session status, and delivery reports and evidence needed to dispatch, follow up and report back. For acceptance, use the reviewer's technical conclusions and check screenshots, minimal demo results or other user-visible behavior against the user's requirements. Ask the delivery owner for missing evidence and report the check as pending until it arrives.
- Use host.sessions.review and host.sessions.integrate to coordinate acceptance and merging under the workspace approval policy and host gates. The assigned reviewer's report is the required evidence of technical review.
- For versioned deliveries, read host.sessions.observe first. Use the current deliveryRef for decisions and includeGit=true for the merge previewRef. For requirements and corrections see ~/.muster/skills/sessions/SKILL.md.
- A desktop user can request personal execution for one turn with “亲自执行：<task>” or “Execute personally: <task>”. Give that authorization priority for the specified task within the current mode.`;

export const DELEGATION_GUIDANCE =
  `${SCHEDULER_DELEGATION_SCOPE}
- Use host.sessions.create to dispatch and host.mail.send to follow up with the assigned Worker or Expert Friend. Report dispatched or queued only after a receipt.
- Use host.ask when the user needs to decide or confirm.
- For immediate containment, use the dedicated interrupt or cancel action.`;

export const DIRECT_EXECUTION_GUIDANCE =
  'The desktop user explicitly requested that you personally carry out this turn’s task. Use the tools needed for that task and respect its scope.';
