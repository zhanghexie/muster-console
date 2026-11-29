import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatImageAttachment } from '../../../shared/types';
import { composerAttachmentDraft } from '../composerAttachmentDrafts';

/** Subscribe to the current attachment draft and own its read lifecycle. */
export function useComposerAttachmentSnapshot(scope: string | null | undefined, remember: boolean, seed: ChatImageAttachment[] | undefined,
  onError?: (message: string) => void) {
  const initial = useRef(seed);
  const draft = remember && scope ? composerAttachmentDraft(scope) : undefined;
  const [images, setImagesState] = useState<ChatImageAttachment[]>(() => draft?.images ?? initial.current ?? []);
  const imagesRef = useRef(images);
  const [loading, setLoading] = useState(() => (draft?.pending ?? 0) > 0);
  const generation = useRef(0), pending = useRef(0);
  const onErrorRef = useRef(onError); onErrorRef.current = onError;
  useLayoutEffect(() => {
    generation.current++; pending.current = 0;
    const sync = (): void => {
      const next = draft?.images ?? initial.current ?? [];
      imagesRef.current = next; setImagesState(next); setLoading((draft?.pending ?? 0) > 0);
      if (draft?.error) { const error = draft.error; draft.error = undefined; onErrorRef.current?.(error); }
    };
    draft?.listeners.add(sync); sync();
    return () => { generation.current++; draft?.listeners.delete(sync); };
  }, [scope, draft]);
  // A bucket switch must render the current draft before the subscription moves.
  return {
    draft, images: draft?.images ?? images, loading: draft ? draft.pending > 0 : loading,
    setImagesState, imagesRef, setLoading, generation, pending, onErrorRef
  };
}
