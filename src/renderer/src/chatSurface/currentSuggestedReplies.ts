import { sanitizeSuggestedReplies } from '../../../shared/guiWorker';

/** Only suggestions attached to the most recent conversational turn are actionable. */
export function currentSuggestedReply(
  messages: readonly unknown[], busy: boolean, surfaceKind: string
): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as {
      id?: string; role?: string; queued?: boolean; error?: unknown; aborted?: boolean;
      suggestedReplies?: unknown; userQuestion?: { status?: string };
    };
    if (!message || message.queued) continue;
    if (message.role === 'user') return null;
    if (message.role !== 'assistant') continue;
    if (!message.id || message.error || message.aborted) return null;
    // Pending question cards may contain suggestions persisted by older versions.
    if (busy || (surfaceKind === 'dispatch' && message.userQuestion?.status === 'pending')) return null;
    return sanitizeSuggestedReplies(message.suggestedReplies)[0] ?? null;
  }
  return null;
}
