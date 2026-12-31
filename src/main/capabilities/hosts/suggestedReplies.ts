import type { AppContext } from '../../context';
import { currentPrincipal } from '../../agent/agentScope';
import { sanitizeSuggestedReplies } from '../../../shared/guiWorker';

/** Only the trusted caller's current interactive assistant may receive suggestions. */
export const suggestedRepliesHost = {
  'ui.suggestReplies': (ctx: AppContext, args: { replies?: unknown }) => {
    if (!Array.isArray(args.replies) || args.replies.length !== 1 ||
        args.replies.some(reply => typeof reply !== 'string' || reply.length > 300)) {
      throw new Error('Provide exactly one reply of at most 300 UTF-16 code units.');
    }
    const replies = sanitizeSuggestedReplies(args.replies);
    if (!replies.length) throw new Error('At least one non-empty reply is required.');
    const principal = currentPrincipal();
    if (principal.kind === 'worker') {
      const { sessionId } = principal;
      if (!ctx.agentSessions?.setSuggestedReplies(sessionId, replies) &&
          !ctx.sessions?.setCliSuggestedReplies?.(sessionId, replies)) {
        throw new Error('The calling session has no active assistant or CLI available for suggestions.');
      }
    } else {
      const workspaceId = principal.workspaceId;
      if (principal.kind !== 'scheduler' || !workspaceId || !ctx.orchestrator?.setSuggestedReplies(workspaceId, replies)) {
        throw new Error('No active interactive scheduler conversation is available for suggestions.');
      }
    }
    return { count: replies.length };
  }
};
