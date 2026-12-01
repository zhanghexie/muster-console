import { SCHEDULER_PUBLIC_MESSAGE_PREFIX } from '../../../shared/schedulerForeground';
import { randomUUID } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { ChatDisplayPart, ChatMessage } from '../../../shared/types';
import { HOST_NOTIFICATION_TRIGGER } from '../../../shared/hostNotification';
import { SCHEDULER_PUBLISH_TOOL, SCHEDULER_TURN_SOURCE } from './schedulerPublication';
import { schedulerPublicationId, type SchedulerPublishedEntry } from './schedulerPiStorage';

function entryText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
      parts.push(String((block as { text?: string }).text ?? ''));
    }
  }
  return parts.join('');
}

/** Project native assistant text in the original block order. */
function entryParts(content: unknown): ChatDisplayPart[] {
  if (!Array.isArray(content)) return [];
  const out: ChatDisplayPart[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const type = (block as { type?: string }).type;
    if (type === 'text') {
      const text = String((block as { text?: string }).text ?? '');
      if (text) out.push({ kind: 'text', text });
    }
  }
  return out;
}

/** Project only the selected native branch. A tool request becomes a public message
 * after its successful receipt, including when native history is imported after a restart. */
export function nativeSchedulerDisplay(entries: SessionEntry[]): ChatMessage[] {
  const display: ChatMessage[] = [];
  const pending = new Map<string, string>();
  const published = new Set<string>();
  let nextBackground: boolean | undefined;
  let background = false;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === SCHEDULER_TURN_SOURCE) {
      nextBackground = (entry.data as { background?: boolean } | undefined)?.background === true;
      continue;
    }
    const timestamp = Date.parse(entry.timestamp);
    const createdAt = Number.isFinite(timestamp) ? timestamp : Date.now();
    if (entry.type !== 'message') continue;
    const msg = entry.message;
    const publicId = (entry as SchedulerPublishedEntry).schedulerPublishedReplyId;
    if (msg.role === 'assistant' && typeof publicId === 'string' && publicId.startsWith(SCHEDULER_PUBLIC_MESSAGE_PREFIX)) {
      const content = entryText(msg.content);
      if (content && !published.has(publicId)) {
        published.add(publicId);
        display.push({ id: publicId, role: 'assistant', content, createdAt, finishedAt: createdAt });
      }
      continue;
    }
    if (msg.role === 'toolResult') {
      const content = pending.get(msg.toolCallId);
      pending.delete(msg.toolCallId);
      if (content && !msg.isError && msg.toolName === SCHEDULER_PUBLISH_TOOL) {
        const id = schedulerPublicationId(entryText(msg.content));
        if (id && !published.has(id)) {
          published.add(id);
          display.push({ id, role: 'assistant', content, createdAt, finishedAt: createdAt });
        }
      }
      continue;
    }
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const text = entryText(msg.content).trim();
    if (msg.role === 'user') {
      background = nextBackground ?? text.startsWith(HOST_NOTIFICATION_TRIGGER);
      nextBackground = undefined;
      pending.clear();
    } else if (background) {
      for (const block of msg.content) {
        if (block.type === 'toolCall' && block.name === SCHEDULER_PUBLISH_TOOL && typeof block.arguments.text === 'string') {
          pending.set(block.id, block.arguments.text.trim());
        }
      }
    }
    if (!text) continue;
    const parts = msg.role === 'assistant' ? entryParts(msg.content) : [];
    display.push({ id: randomUUID(), role: msg.role, content: text, createdAt,
      ...(parts.length ? { parts } : {}),
      ...(background ? { schedulerBackground: true as const, ...(msg.role === 'user' ? { host: true } : {}) } : {}) });
  }
  return display;
}
