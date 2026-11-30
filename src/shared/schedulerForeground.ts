import type { ChatMessage } from './types';
import { resolveChatHistoryWindow } from './chatHistory';

export const SCHEDULER_PUBLIC_MESSAGE_PREFIX = 'scheduler-public-';

export type SchedulerHistoryScope = 'foreground' | 'all';

/** wake.ts reserved these IDs for a dedicated mailbox wake. Inline event digests,
 * steers and queued entries cannot establish who an adjacent reply belongs to. */
export function isLegacyMailboxReply(message: ChatMessage, previous?: ChatMessage): boolean {
  return previous?.role === 'user' && previous.host === true && !previous.queued && !previous.steering &&
    message.role === 'assistant' && !message.id.startsWith(SCHEDULER_PUBLIC_MESSAGE_PREFIX) &&
    !message.local && !message.queued && !message.steering && !message.source &&
    /^mailbox-wake-[0-9a-f]{64}$/.test(previous.id);
}

export function isSchedulerBackgroundMessage(message: ChatMessage, previous?: ChatMessage): boolean {
  return message.schedulerBackground === true || message.host === true || message.steering === 'host' ||
    message.hostEvent === 'pending' || message.hostEvent === 'consumed' ||
    (message.role === 'user' && (message.source === 'scheduler' || message.source === 'agent')) || isLegacyMailboxReply(message, previous);
}

/** Preserve human interactions on their real message IDs, keeping internal
 * reasoning, tool payloads and suggested replies out of the foreground card. */
export function projectSchedulerForegroundMessage(message: ChatMessage, previous?: ChatMessage): ChatMessage | undefined {
  if (!isSchedulerBackgroundMessage(message, previous)) return message;
  if (message.role !== 'assistant' || (!message.userQuestion && !message.plan)) return undefined;
  return {
    id: message.id, role: message.role, content: '', createdAt: message.createdAt,
    ...(message.finishedAt !== undefined ? { finishedAt: message.finishedAt } : {}),
    ...(message.userQuestion ? { userQuestion: { ...message.userQuestion, anchorPartIndex: 0 } } : {}),
    ...(message.plan ? { plan: message.plan } : {})
  };
}

export function schedulerForegroundHistoryPage(display: readonly ChatMessage[], before?: number, limit?: number, target?: string) {
  const messages: ChatMessage[] = [];
  for (const [index, item] of display.entries()) {
    const visible = projectSchedulerForegroundMessage(item, display[index - 1]);
    if (visible) messages.push(visible);
  }
  const { start, end } = resolveChatHistoryWindow(messages, before, limit, target);
  return { messages: messages.slice(start, end), before: start, total: messages.length, hasEarlier: start > 0 };
}
