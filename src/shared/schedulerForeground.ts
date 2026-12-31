import type { ChatMessage } from './types';
import { resolveChatHistoryBounds } from './chatHistory';
import { uiRenderWidgetFromToolCall } from './uiArtifactLink';
import { uiWidgetIdentity } from './uiWidgetProtocol';

export const SCHEDULER_PUBLIC_MESSAGE_PREFIX = 'scheduler-public-';

export type SchedulerHistoryScope = 'foreground' | 'all';

/** Queue authorization belongs to the scheduler store, never to a chat reader. */
export function schedulerHistoryMessage(message: ChatMessage): ChatMessage {
  if (message.schedulerMobileProof === undefined) return message;
  const { schedulerMobileProof: _proof, ...visible } = message;
  return visible;
}

export function schedulerConversationMessage(message: ChatMessage): ChatMessage {
  return schedulerStoredMessage(schedulerHistoryMessage(message));
}

/** Keep conversation content and translate card anchors from the interleaved parts. */
export function schedulerStoredMessage(message: ChatMessage): ChatMessage {
  if (message.role !== 'assistant') return message;
  const parts = message.parts;
  if (!parts?.some(part => part.kind !== 'text') && !message.toolCalls && !message.thinking &&
      !message.archived && !message.archivedTools && !message.archiveSummary && !message.retryHint) return message;
  const { parts: _parts, toolCalls: _tools, thinking: _thinking, archived: _archived,
    archivedTools: _archivedTools, archiveSummary: _summary, retryHint: _retryHint, ...visible } = message;
  const textParts = parts?.filter(part => part.kind === 'text');
  const anchor = (index: number): number => parts?.slice(0, Math.max(0, index)).filter(part => part.kind === 'text').length ?? 0;
  if (visible.userQuestion?.anchorPartIndex !== undefined) {
    visible.userQuestion = { ...visible.userQuestion, anchorPartIndex: anchor(visible.userQuestion.anchorPartIndex) };
  }
  if (visible.interactionHistory?.length) {
    visible.interactionHistory = visible.interactionHistory.map(item => item.card.anchorPartIndex === undefined ? item :
      { ...item, card: { ...item.card, anchorPartIndex: anchor(item.card.anchorPartIndex) } } as typeof item);
  }
  if (visible.displayItems?.length) {
    visible.displayItems = visible.displayItems.map(item => ({ ...item, anchorPartIndex: anchor(item.anchorPartIndex) }));
  }
  const widgets = new Set(visible.displayItems?.filter(item => item.kind === 'widget').map(item => item.id));
  const tools = parts?.length ? parts.flatMap((part, index) => part.kind === 'tool' ? [{ tool: part.toolCall, index }] : [])
    : message.toolCalls?.map(tool => ({ tool, index: 0 })) ?? [];
  for (const { tool, index } of tools) {
    if (tool.status !== 'ok') continue;
    const match = uiRenderWidgetFromToolCall(tool.name, tool.result);
    if (!match) continue;
    const id = `widget:${uiWidgetIdentity(match.path)}`;
    if (widgets.has(id)) continue;
    widgets.add(id);
    (visible.displayItems ??= []).push({ kind: 'widget', id, match, anchorPartIndex: anchor(index) });
  }
  return textParts?.length ? { ...visible, parts: textParts } : visible;
}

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
  if (!isSchedulerBackgroundMessage(message, previous)) return schedulerConversationMessage(message);
  if (message.role !== 'assistant' || (!message.userQuestion && !message.plan)) return undefined;
  return {
    id: message.id, role: message.role, content: '', createdAt: message.createdAt,
    ...(message.finishedAt !== undefined ? { finishedAt: message.finishedAt } : {}),
    ...(message.userQuestion ? { userQuestion: { ...message.userQuestion, anchorPartIndex: 0 } } : {}),
    ...(message.interactionHistory?.length ? {
      interactionHistory: message.interactionHistory.map(item => ({ ...item, card: { ...item.card, anchorPartIndex: 0 } } as typeof item))
    } : {}),
    ...(message.plan ? { plan: message.plan } : {})
  };
}

/** Rank rows without projecting text, tools or cards outside the requested page. */
export function hasSchedulerForegroundMessage(message: ChatMessage, previous?: ChatMessage): boolean {
  return !isSchedulerBackgroundMessage(message, previous) ||
    (message.role === 'assistant' && !!(message.userQuestion || message.plan));
}

export function schedulerForegroundHistoryPage(display: readonly ChatMessage[], before?: number, limit?: number, target?: string) {
  let total = 0;
  let targetRank = target ? -1 : undefined;
  for (let i = 0; i < display.length; i++) {
    const row = display[i];
    if (!hasSchedulerForegroundMessage(row, display[i - 1])) continue;
    if (targetRank === -1 && row.id === target) targetRank = total;
    total++;
  }

  const { start, end } = resolveChatHistoryBounds(total, before, limit, targetRank);
  const messages: ChatMessage[] = [];
  const backwards = total - end < start;
  let skip = backwards ? total - end : start;
  for (let i = backwards ? display.length - 1 : 0; messages.length < end - start; i += backwards ? -1 : 1) {
    const row = display[i], previous = display[i - 1];
    if (!hasSchedulerForegroundMessage(row, previous)) continue;
    if (skip > 0) { skip--; continue; }
    messages.push(projectSchedulerForegroundMessage(row, previous)!);
  }
  if (backwards) messages.reverse();
  return { messages, before: start, total, hasEarlier: start > 0 };
}
