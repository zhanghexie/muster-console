import { setImmediate } from 'node:timers/promises';
import { CHAT_SEARCH_MAX_HITS, searchChatMessagesWithMeta, type ChatSearchableMessage, type ChatSearchHit, type ChatSearchOutcome } from '../shared/chatSearch';
import { CHAT_HISTORY_PAGE_SIZE } from '../shared/chatHistory';
import { projectSchedulerForegroundMessage } from '../shared/schedulerForeground';
import type { ChatMessage } from '../shared/types';

type Batch = { messages: readonly ChatSearchableMessage[]; before: number };
type Page = Batch & { total: number };
export type SearchCursor = { next(): Batch | null; close?(): void };
const historyChanged = 'Conversation changed during search; retry the search';

export function pagedSearchCursor(read: (before: number | undefined, limit: number) => Page | null): SearchCursor {
  const tail = read(undefined, 1);
  if (!tail || !Number.isSafeInteger(tail.total) || tail.total < 0) throw new Error('Conversation history is unavailable');
  const total = tail.total;
  let start = 0;
  function next(): Batch | null {
    if (start === total) return null;
    const end = Math.min(total, start + CHAT_HISTORY_PAGE_SIZE);
    const page = read(end, end - start);
    if (!page || page.total < total || page.before !== start) throw new Error(historyChanged);
    start = end;
    return page;
  }
  return { next };
}

/** Each query visits its original raw prefix once. Hidden rows consume scan
 * budget but only foreground rows consume a position in the UI transcript. */
export function schedulerSearchCursor(display: readonly ChatMessage[], isCurrent: () => boolean): SearchCursor {
  const length = display.length;
  let index = 0;
  let visibleCount = 0;
  function next(): Batch | null {
    if (!isCurrent() || display.length < length) throw new Error(historyChanged);
    if (index === length) return null;
    const before = visibleCount;
    const messages: ChatMessage[] = [];
    const end = Math.min(length, index + CHAT_HISTORY_PAGE_SIZE);
    for (; index < end; index++) {
      const visible = projectSchedulerForegroundMessage(display[index], display[index - 1]);
      if (visible) messages.push(visible);
    }
    visibleCount += messages.length;
    return { before, messages };
  }
  return { next };
}

/** Only one batch and the capped snippets survive between event-loop turns. */
export async function searchHistoryBatches(
  open: () => SearchCursor,
  query: string,
  session: { id: string; name: string },
  active: () => boolean
): Promise<ChatSearchOutcome<ChatSearchHit[]>> {
  const hits: ChatSearchHit[] = [];
  if (typeof query !== 'string' || !query.trim() || !active()) return { hits, truncated: false };
  if (query.length > 4096) throw new Error('Search query exceeds 4096 characters');
  const cursor = open();
  try {
    for (;;) {
      await setImmediate();
      if (!active()) return { hits: [], truncated: false };
      const page = cursor.next();
      if (!page) return { hits, truncated: false };
      const result = searchChatMessagesWithMeta(page.messages, query, session);
      if (!result.hits.length) continue;
      const ordinals = new Map(page.messages.map((message, index) => [message.id, page.before + index]));
      for (const hit of result.hits) hit.messageIndex = ordinals.get(hit.messageId);
      const remaining = CHAT_SEARCH_MAX_HITS - hits.length;
      hits.push(...result.hits.slice(0, remaining));
      if (result.truncated || result.hits.length > remaining) return { hits, truncated: true };
    }
  } finally { cursor.close?.(); }
}
