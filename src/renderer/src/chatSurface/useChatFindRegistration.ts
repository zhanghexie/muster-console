import { useEffect } from 'react';
import { registerChatFindTarget, updateChatFindTarget } from './chatFindRegistry';
/** Register one searchable chat surface and keep its live target in sync. */
export function useChatFindRegistration(id: string, kind: 'dispatch' | 'gui-session', sessionId: string, enabled: boolean, el: HTMLElement | null): void {
  useEffect(() => registerChatFindTarget({ id, kind, sessionId, enabled, el }), [id, kind, sessionId]);
  useEffect(() => { updateChatFindTarget(id, { enabled, el, sessionId }); }, [id, enabled, el, sessionId]);
}
