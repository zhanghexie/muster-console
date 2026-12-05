import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** Owns a canvas handover draft until explicitly closed or its board unmounts. */
export function useCanvasHandoverDraft(onError: (error: unknown) => void, scope?: string) {
  const draft = useRef<string>();
  const onErrorRef = useRef(onError);
  useLayoutEffect(() => { onErrorRef.current = onError; }, [onError]);
  const cancel = useCallback(() => {
    const id = draft.current;
    draft.current = undefined;
    if (id) void window.api.sessions.canvasHandoverCancel(id).catch(error => onErrorRef.current(error));
  }, []);
  useEffect(() => cancel, [cancel, scope]);
  return { draft, cancel };
}
