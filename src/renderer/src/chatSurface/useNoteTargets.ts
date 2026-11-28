import { useEffect, useLayoutEffect, useRef } from 'react';
import { registerChatNoteHandler, registerFileNoteTarget, registerWebNoteTarget, registerFileNoteEditor, type ChatNoteRequest, type FileNoteDelivery, type WebNoteDelivery } from '../agentChat/noteBridge';

type Handlers = { chat: (request: ChatNoteRequest) => void; file: (request: FileNoteDelivery) => number; web: (request: WebNoteDelivery) => number; update: (id: string, note: string) => boolean; remove: (id: string) => boolean };
/** Own all delivery and editing routes for the currently committed session. */
export function useNoteTargets(sessionId: string | undefined, handlers: Handlers): void {
  const current = useRef({ sessionId, handlers });
  useLayoutEffect(() => { current.current = { sessionId, handlers }; }, [sessionId, handlers]);
  useEffect(() => {
    if (!sessionId) return;
    registerChatNoteHandler(sessionId, request => { if (current.current.sessionId === sessionId) current.current.handlers.chat(request); });
    registerFileNoteTarget(sessionId, request => current.current.sessionId === sessionId ? current.current.handlers.file(request) : 0);
    registerWebNoteTarget(sessionId, request => current.current.sessionId === sessionId ? current.current.handlers.web(request) : 0);
    registerFileNoteEditor(sessionId, {
      update: (id, note) => current.current.sessionId === sessionId && current.current.handlers.update(id, note),
      remove: id => current.current.sessionId === sessionId && current.current.handlers.remove(id)
    });
    return () => { registerChatNoteHandler(sessionId, null); registerFileNoteTarget(sessionId, null); registerWebNoteTarget(sessionId, null); registerFileNoteEditor(sessionId, null); };
  }, [sessionId]);
}
