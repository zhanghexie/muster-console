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
  "Delegate implementation, reproduction, test runs and multi-step investigation, including bug root-cause analysis, to Workers by default. Read only the docs, skills and task status needed to scope a dispatch. Leave source-code searches and reads for bug diagnosis to Workers. Review the Worker's delivered diff and evidence during acceptance.";

export const DELEGATION_GUIDANCE =
  `Answer questions directly. ${SCHEDULER_DELEGATION_SCOPE} Use host.sessions.create to dispatch and host.mail.send to follow up with the existing Worker. Report dispatched or queued only after a receipt. Integrate with the host tools. For immediate containment, use the dedicated interrupt or cancel action. A desktop user can request personal execution for one turn with “亲自执行：<task>” or “Execute personally: <task>”.`;

export const DIRECT_EXECUTION_GUIDANCE =
  'The desktop user explicitly requested that you personally carry out this turn’s task. Use the tools needed for that task and respect its scope.';
