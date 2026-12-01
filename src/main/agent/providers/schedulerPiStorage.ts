import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { CustomEntry, FileEntry, SessionEntry, SessionManager, SessionMessageEntry } from '@earendil-works/pi-coding-agent';
import { SCHEDULER_PUBLIC_MESSAGE_PREFIX } from '../../../shared/schedulerForeground';
import { SCHEDULER_PUBLISH_TOOL } from './schedulerPublication';

export type SchedulerPublishedEntry = SessionMessageEntry & { schedulerPublishedReplyId?: string };

export function schedulerPublicationId(text: string): string | undefined {
  try {
    const id: unknown = JSON.parse(text)?.messageId;
    if (typeof id === 'string' && id.startsWith(SCHEDULER_PUBLIC_MESSAGE_PREFIX)) return id;
  } catch { /* A failed or obsolete receipt does not publish a reply. */ }
  return undefined;
}

function publishedReply(manager: SessionManager, entry: SessionMessageEntry): SchedulerPublishedEntry | undefined {
  const result = entry.message;
  if (result.role !== 'toolResult' || result.isError || result.toolName !== SCHEDULER_PUBLISH_TOOL || !entry.parentId) return;
  const id = schedulerPublicationId(result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join(''));
  if (!id) return;
  for (const previous of manager.getBranch(entry.parentId).reverse()) {
    if (previous.type !== 'message') continue;
    if (previous.message.role === 'user') break;
    if (previous.message.role !== 'assistant') continue;
    const call = previous.message.content.find(part => part.type === 'toolCall' && part.id === result.toolCallId && part.name === SCHEDULER_PUBLISH_TOOL);
    if (call?.type === 'toolCall' && typeof call.arguments.text === 'string' && call.arguments.text.trim()) {
      return { ...entry, schedulerPublishedReplyId: id, message: { ...previous.message, stopReason: 'stop',
        content: [{ type: 'text', text: call.arguments.text.trim() }] } };
    }
  }
}

function contextBoundary({ id, parentId, timestamp }: SessionEntry): CustomEntry {
  // Retain branch/compaction anchors without putting a tool message in restored model context.
  return { type: 'custom', customType: 'muster.scheduler.context-boundary.v1', id, parentId, timestamp };
}

function conversationEntry(entry: SessionEntry, manager?: SessionManager): SessionEntry {
  if (entry.type === 'message') {
    const message = entry.message;
    if (message.role === 'toolResult') return (manager && publishedReply(manager, entry)) ?? contextBoundary(entry);
    if (message.role === 'bashExecution') return contextBoundary(entry);
    if (message.role === 'assistant' && message.content.some(part => part.type !== 'text')) {
      const content = message.content.filter(part => part.type === 'text');
      const stopReason = message.stopReason === 'toolUse' ? 'stop' : message.stopReason;
      return content.length ? { ...entry, message: { ...message, content, stopReason } } : contextBoundary(entry);
    }
  }
  if (entry.type === 'context_edit' && entry.replacement) {
    if (!manager) return contextBoundary(entry);
    const target = manager.getEntry(entry.targetId);
    if (target?.type === 'message' && target.message.role === 'toolResult') return { ...entry, replacement: null };
    if (target?.type === 'message' && target.message.role === 'assistant') {
      const content = (entry.replacement.content as AssistantMessage['content']).filter(part => part.type === 'text');
      return { ...entry, replacement: content.length ? { content } : null };
    }
  }
  return entry;
}

/** Compaction snapshots are read-only references and may include legacy entries. */
export function schedulerSnapshotEntry(entry: FileEntry): FileEntry {
  return entry.type === 'session' ? entry : conversationEntry(entry);
}

/** Use the SDK's normal file lifecycle. The live tree and tool loop continue to
 * see the original entries. Muster forks use their own dialogue seed writer. */
export function persistSchedulerConversation(manager: SessionManager): void {
  const persist = manager._persist.bind(manager);
  manager._persist = entry => {
    const saved = conversationEntry(entry, manager);
    if (saved !== entry) Object.defineProperty(entry, 'toJSON', { value: () => saved });
    persist(entry);
  };
}
