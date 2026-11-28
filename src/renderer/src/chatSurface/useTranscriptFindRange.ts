import { useEffect, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import type { TranscriptScrollMemory } from './transcriptScrollMemory';

/** Own the zero-delay DOM reveal dispatch and cancel it when the search changes. */
export function useTranscriptFindRange(input: {
  sessionId: string;
  id: string | undefined;
  index: number;
  streamLength: number;
  clipWindow: number;
  virtualizer: MutableRefObject<boolean>;
  progressive: MutableRefObject<{ budget: number }>;
  pendingRestore: MutableRefObject<TranscriptScrollMemory | null>;
  scroll: RefObject<HTMLDivElement | null>;
  event: string;
  setProgressTick: Dispatch<SetStateAction<number>>;
  setClipExtra: Dispatch<SetStateAction<number>>;
  messagesIdentity: unknown;
  compactionsIdentity: unknown;
}): void {
  const { id, index, streamLength, clipWindow, virtualizer, progressive, pendingRestore, scroll, event, setProgressTick, setClipExtra } = input;
  useEffect(() => {
    if (!id) return;
    const need = Math.max(0, streamLength - index + 8 - clipWindow);
    if (index < 0 || virtualizer.current) {
      pendingRestore.current = null;
      const timer = window.setTimeout(() => scroll.current?.dispatchEvent(new CustomEvent(event, { detail: id })), 0);
      return () => window.clearTimeout(timer);
    }
    if (progressive.current.budget !== Infinity) {
      progressive.current.budget = Infinity;
      setProgressTick(n => n + 1);
    }
    pendingRestore.current = null;
    setClipExtra(cur => Math.max(cur, need));
  }, [input.sessionId, id, input.messagesIdentity, streamLength, input.compactionsIdentity]);
}
