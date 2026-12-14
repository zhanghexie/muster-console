import type { ChatMessage } from '../../shared/types';

export type SchedulerDisplayEdit<T extends { id: string } = ChatMessage> = {
  upsert?: Array<{ message: T; index?: number }>;
  removeIds?: string[];
  moveToTail?: string[];
};

/** Structural commands carry changed messages/IDs, never historical bodies. */
export function applySchedulerDisplayEdit<T extends { id: string }>(display: T[], edit: SchedulerDisplayEdit<T>): T[] {
  const removed = new Set(edit.removeIds ?? []);
  const moved = new Set(edit.moveToTail ?? []);
  let next = removed.size ? display.filter(message => !removed.has(message.id)) : [...display];

  // Single edits need no history-sized Map. Bulk updates reuse the index
  // until an insertion changes positions.
  let indexes: Map<string, number> | undefined;
  const updates = edit.upsert ?? [];
  for (const { message, index } of updates) {
    if (updates.length > 1) indexes ??= new Map(next.map((row, i) => [row.id, i]));
    const existing = indexes ? (indexes.get(message.id) ?? -1) : next.findIndex(item => item.id === message.id);
    if (existing >= 0) next[existing] = message;
    else {
      indexes = undefined;
      next.splice(index === undefined ? next.length : Math.max(0, Math.min(index, next.length)), 0, message);
    }
  }
  if (moved.size) {
    const byId = new Map(next.filter(message => moved.has(message.id)).map(message => [message.id, message]));
    next = [...next.filter(message => !moved.has(message.id)), ...[...moved].flatMap(id => byId.has(id) ? [byId.get(id)!] : [])];
  }
  return next;
}
