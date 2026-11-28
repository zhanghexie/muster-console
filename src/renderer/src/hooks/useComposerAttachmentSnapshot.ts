import { useEffect, useRef, useState } from 'react';
import type { ChatImageAttachment } from '../../../shared/types';
import { composerAttachmentDraft } from '../composerAttachmentDrafts';

/** Subscribe to the current attachment draft and own its read lifecycle. */
export function useComposerAttachmentSnapshot(scope: string | null | undefined, remember: boolean, seed: ChatImageAttachment[] | undefined,
  onError?: (message: string) => void) {
  const initial = useRef(seed);
  const [images, setImagesState] = useState<ChatImageAttachment[]>(() => remember && scope ? composerAttachmentDraft(scope).images : initial.current ?? []);
  const imagesRef = useRef(images);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0), pending = useRef(0);
  const onErrorRef = useRef(onError); onErrorRef.current = onError;
  useEffect(() => {
    generation.current++; pending.current = 0;
    const draft = remember && scope ? composerAttachmentDraft(scope) : undefined;
    const sync = (): void => {
      const next = draft?.images ?? initial.current ?? [];
      imagesRef.current = next; setImagesState(next); setLoading((draft?.pending ?? 0) > 0);
      if (draft?.error) { const error = draft.error; draft.error = undefined; onErrorRef.current?.(error); }
    };
    draft?.listeners.add(sync); sync();
    return () => { generation.current++; draft?.listeners.delete(sync); };
  }, [scope, remember]);
  return { images, setImagesState, imagesRef, loading, setLoading, generation, pending, onErrorRef };
}
