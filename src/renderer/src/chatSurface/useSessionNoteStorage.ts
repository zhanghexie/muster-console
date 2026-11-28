import { useEffect, useLayoutEffect, useRef } from 'react';
import { stripOrphanNoteTokens } from '../../../shared/noteAnnotations';
import { PENDING_NOTE_ID, unwrapNoteAnchor } from '../agentChat/noteAnchors';
import { getDraft, replaceDraft } from '../composerDrafts';
import { putFileNoteRecord } from '../components/fileNoteEntry';
import type { ChatNote } from './useSessionNotes';

const CLI_NOTE_KEY = 'muster.cli-notes.v1:';
export function loadCliNotes(sessionId: string): ChatNote[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CLI_NOTE_KEY + sessionId) || '[]');
    return Array.isArray(value) ? value.filter((n): n is ChatNote =>
      !!n && typeof n.id === 'string' && typeof n.seq === 'number' &&
      typeof n.quote === 'string' && typeof n.note === 'string' && typeof n.messageId === 'string') : [];
  } catch { return []; }
}

/** Own persisted CLI notes, restored file records and the pending DOM anchor. */
export function useSessionNoteStorage(sessionId: string, persist: boolean, notes: ChatNote[], bucket: string, onError: () => void): void {
  const current = useRef({ notes, bucket, onError });
  useLayoutEffect(() => { current.current = { notes, bucket, onError }; }, [notes, bucket, onError]);
  useEffect(() => {
    if (!persist || !sessionId) return;
    try {
      if (notes.length) localStorage.setItem(CLI_NOTE_KEY + sessionId, JSON.stringify(notes));
      else localStorage.removeItem(CLI_NOTE_KEY + sessionId);
    } catch { current.current.onError(); }
  }, [persist, notes, sessionId]);
  useEffect(() => {
    if (persist) for (const note of current.current.notes) {
      if (note.file) putFileNoteRecord({ noteId: note.id, seq: note.seq, quote: note.quote, note: note.note,
        path: note.file.path, fileRef: note.file.fileRef, line: note.file.line ?? null, endLine: note.file.endLine ?? null, sessionId });
    }
    if (sessionId) {
      const draft = getDraft(current.current.bucket);
      const cleaned = stripOrphanNoteTokens(draft, persist ? current.current.notes.map(note => note.seq) : []);
      if (cleaned !== draft) replaceDraft(current.current.bucket, cleaned);
    }
    return () => unwrapNoteAnchor(PENDING_NOTE_ID);
  }, [persist, sessionId]);
}
