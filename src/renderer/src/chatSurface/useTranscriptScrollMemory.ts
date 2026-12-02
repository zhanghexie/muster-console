import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { visibleTranscriptAnchor } from './transcriptScrollAnchor';
import { rememberTranscriptScroll, resetOneTranscriptScroll, takeTranscriptScroll, type TranscriptScrollMemory } from './transcriptScrollMemory';

/** Own a transcript's reading-position memory and its delayed anchor measurement. */
export function useTranscriptScrollMemory(input: {
  node: HTMLDivElement | null;
  sessionId: string;
  clipExtra: number;
  interactionActive: boolean;
  pendingRestore: MutableRefObject<TranscriptScrollMemory | null>;
  stickBottom: MutableRefObject<boolean>;
  atBottom: (node: HTMLDivElement) => boolean;
}): (node: HTMLDivElement) => void {
  const current = useRef(input);
  useLayoutEffect(() => { current.current = input; }, [input]);
  const timer = useRef<number | null>(null);
  const clear = (): void => { if (timer.current != null) window.clearTimeout(timer.current); timer.current = null; };
  useEffect(() => {
    const { node, sessionId } = input;
    if (!node) return;
    return () => {
      clear();
      // The same node can already display the next session when passive cleanup
      // runs; its geometry must never erase the previous session's memory.
      if (current.current.sessionId !== sessionId) return;
      // Do not discard a position still waiting to be restored (including StrictMode replay).
      if (input.pendingRestore.current) return;
      if (input.stickBottom.current) resetOneTranscriptScroll(sessionId);
      // A detached or hidden node reports 0/0/0. It cannot verify the tail or
      // replace the last reading position captured while visible.
      else if (node.clientHeight > 0) {
        if (input.atBottom(node)) resetOneTranscriptScroll(sessionId);
        else if (!takeTranscriptScroll(sessionId)) {
          rememberTranscriptScroll(sessionId, { top: node.scrollTop, clipExtra: current.current.clipExtra, anchorMid: null, anchorOffset: 0 });
        }
      }
    };
  }, [input.node, input.sessionId]);
  return useCallback((node: HTMLDivElement) => {
    const { sessionId, clipExtra, atBottom } = current.current;
    if (atBottom(node)) { clear(); resetOneTranscriptScroll(sessionId); return; }
    rememberTranscriptScroll(sessionId, { top: node.scrollTop, clipExtra, anchorMid: null, anchorOffset: 0 });
    clear();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      const latest = current.current;
      if (latest.node !== node || latest.sessionId !== sessionId || !latest.interactionActive || node.clientHeight <= 0 || latest.atBottom(node)) return;
      const memory = takeTranscriptScroll(sessionId);
      if (!memory) return;
      const anchor = visibleTranscriptAnchor(node);
      rememberTranscriptScroll(sessionId, { ...memory, anchorMid: anchor?.node.dataset.mid ?? null, anchorOffset: anchor?.offset ?? 0 });
    }, 150);
  }, []);
}
