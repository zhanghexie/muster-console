import type { ChatDisplayPart, ChatMessage } from '../../../shared/types';
import { useScopedState } from '../hooks/useScopedState';

export interface ThinkingSlot {
  key: number;
  /** Count of preceding non-thinking parts, also valid in a filtered snapshot. */
  before: number;
  startedAt: number;
  durationMs: number | null;
}

type ThinkingSlots = ReadonlyMap<number, ThinkingSlot>;
const NO_SLOTS: ThinkingSlots = new Map();

/** Only segments witnessed live in this turn get a local duration. */
export function useThinkingActivity(message: ChatMessage, streaming: boolean, transcriptKey: string | undefined, retain: boolean): ThinkingSlots {
  let key: number | null = null;
  let before = 0;
  if (streaming && message.role === 'assistant') {
    if (message.parts?.at(-1)?.kind === 'thinking') {
      key = -1;
      for (const part of message.parts) {
        if (part.kind === 'thinking') key += 1;
        else before += 1;
      }
    } else if (!message.parts && message.thinking && !message.content && !message.toolCalls?.length) {
      key = -1;
    }
  }

  const [state, setState] = useScopedState<{ active: number | null; slots: ThinkingSlots }>([transcriptKey, message.id], { active: null, slots: NO_SLOTS });
  if (!retain) {
    if (state.slots.size) setState({ active: null, slots: NO_SLOTS });
    return NO_SLOTS;
  }
  if (key === state.active) return state.slots;
  const now = performance.now();
  const slots = new Map(state.slots);
  const ended = state.active === null ? undefined : slots.get(state.active);
  if (ended) slots.set(ended.key, { ...ended, durationMs: now - ended.startedAt });
  if (key !== null) slots.set(key, { key, before, startedAt: now, durationMs: null });
  setState({ active: key, slots });
  return slots;
}

export function projectThinkingActivity(message: ChatMessage, slots: ThinkingSlots): {
  message: ChatMessage;
  byPart: ThinkingSlots;
  insertions: readonly number[];
} {
  if (!message.parts || !slots.size) return { message, byPart: NO_SLOTS, insertions: [] };
  const byPart = new Map<number, ThinkingSlot>();
  const nonThinking: number[] = [];
  let ordinal = 0;
  message.parts.forEach((part, index) => {
    if (part.kind === 'thinking') {
      const slot = slots.get(ordinal++);
      if (slot) byPart.set(index, slot);
    } else nonThinking.push(index);
  });
  const missing = [...slots.values()].filter(slot => slot.key >= ordinal && slot.durationMs !== null);
  if (!missing.length) return { message, byPart, insertions: [] };

  // A final snapshot can omit the raw thought. Restore its visual slot with
  // duration metadata alone and keep subsequent parts and inline cards ordered.
  const parts: ChatDisplayPart[] = [];
  const shifted = new Map<number, ThinkingSlot>();
  const insertions: number[] = [];
  const ordered = missing.sort((a, b) => a.before - b.before || a.key - b.key);
  let previous = 0;
  const copyParts = (end: number): void => {
    for (; previous < end; previous += 1) {
      const slot = byPart.get(previous);
      if (slot) shifted.set(parts.length, slot);
      parts.push(message.parts![previous]);
    }
  };
  for (const slot of ordered) {
    const index = nonThinking[slot.before] ?? message.parts.length;
    copyParts(index);
    shifted.set(parts.length, slot);
    insertions.push(index);
    parts.push({ kind: 'thinking', text: '' });
  }
  copyParts(message.parts.length);
  return { message: { ...message, parts }, byPart: shifted, insertions };
}

/** Find the tool runs whose existing summary row holds an observed thought. */
export function toolsSharingThinkingSlots(parts: readonly ChatDisplayPart[], slots: ThinkingSlots, cuts: ReadonlySet<number>): ReadonlySet<number> {
  const retained = new Set<number>();
  let firstTool = -1;
  let hasSlot = false;
  for (let i = 0; i <= parts.length; i += 1) {
    const part = parts[i];
    if (cuts.has(i) || !part || part.kind === 'text') {
      if (hasSlot) {
        for (let j = firstTool; j < i; j += 1) if (parts[j].kind === 'tool') retained.add(j);
      }
      firstTool = -1;
      hasSlot = false;
    }
    if (part?.kind === 'tool' && firstTool < 0) {
      firstTool = i;
      // An observed thought immediately above this group already carries its count.
      hasSlot = !cuts.has(i) && slots.has(i - 1);
    }
    if (part?.kind === 'thinking' && firstTool >= 0 && slots.has(i)) hasSlot = true;
  }
  return retained;
}
