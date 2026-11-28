import { useEffect, useRef } from 'react';

/** Consume each pending insertion once after the editor has committed. */
export function usePendingComposerInsert(text: string | null | undefined, disabled: boolean | undefined,
  insertAtCaret: (text: string) => void, consumed?: () => void): void {
  const delivered = useRef<string | null>(null);
  const callbacks = useRef({ insertAtCaret, consumed });
  callbacks.current = { insertAtCaret, consumed };
  useEffect(() => {
    if (!text) { delivered.current = null; return; }
    if (disabled || delivered.current === text) return;
    delivered.current = text;
    callbacks.current.insertAtCaret(text);
    callbacks.current.consumed?.();
  }, [text, disabled]);
}
