import type { AppContext } from './context';
import { expertCaller, getExpertWorker, requireExpertCaller } from './expertFriends';

export const EXPERT_ONLY_TOOLS = ['experts.status', 'experts.workers', 'automations.run'] as const;

/** Existing GUI abilities with targets the expert can use under normal host guards. */
export const EXPERT_GUI_TOOLS = new Set([
  'sessions.create', 'sessions.message', 'sessions.readMessages', 'workers.options', 'waitFor',
  'events.subscribe', 'events.unsubscribe', 'events.list', 'events.read',
  'attachments.convert', 'memory.search', 'memory.get', 'memory.list', 'memory.note', 'memory.journal',
  'llm.quota', 'browser.run', 'desktop.run', 'github.run', 'turnChanges.trackFiles',
  'ui.reminders', 'ui.render', 'ui.inspect', 'mcp.search', 'mcp.call',
  ...EXPERT_ONLY_TOOLS
]);

const scopedDomains = ['automations.', 'browser.', 'desktop.', 'github.'];

/** Recheck the actual action and target after run envelopes have been expanded. */
export function authorizeExpertTool(ctx: AppContext, name: string, args: Record<string, unknown>): void {
  if (!expertCaller(ctx)) return;
  const expert = requireExpertCaller(ctx);
  if (!EXPERT_GUI_TOOLS.has(name) && !scopedDomains.some(prefix => name.startsWith(prefix))) {
    throw new Error('This tool is outside the expert friend’s authority.');
  }
  const rootId = expert.sourceRoot?.rootId;
  if (args.workspaceId !== undefined && args.workspaceId !== expert.workspaceId) {
    throw new Error('The request is outside the expert friend’s workspace.');
  }
  if (name === 'sessions.create') {
    if (!rootId || (args.rootId !== undefined && args.rootId !== rootId) ||
        args.isolationGroups && (!Array.isArray(args.isolationGroups) || args.isolationGroups.some(group => group?.rootId !== rootId))) {
      throw new Error('A Worker must use the expert friend’s authorized source folder.');
    }
    if (args.asSubagent !== true || args.force === true || typeof args.task !== 'string' || !args.task.trim()) {
      throw new Error('Delegate a task with asSubagent=true and an allowed Worker target.');
    }
    args.workspaceId = expert.workspaceId;
    args.rootId = rootId;
    args.select = false;
  }
  if (name === 'sessions.message') {
    const target = typeof args.to === 'string' ? args.to.trim() : '';
    if (target !== 'scheduler' && target !== `orchestrator:${expert.workspaceId}`) getExpertWorker(ctx, expert, target);
    else if (args.interrupt) throw new Error('An expert friend cannot interrupt the workspace scheduler.');
  }
}
