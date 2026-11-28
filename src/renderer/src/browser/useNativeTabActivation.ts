import { useEffect, useLayoutEffect, useRef } from 'react';
/** Keep the native selected browser tab aligned with the visible workspace tab. */
export function useNativeTabActivation(tabId: string | null, activeId: string | null, enabled: boolean, onError: (error: unknown) => void): void {
  const currentActiveId = useRef(activeId);
  const currentError = useRef(onError);
  useLayoutEffect(() => { currentError.current = onError; currentActiveId.current = activeId; }, [onError, activeId]);
  useEffect(() => {
    if (!enabled || !tabId || currentActiveId.current === tabId) return;
    void window.api.browser.activate({ id: tabId }).catch(error => currentError.current(error));
  }, [tabId, enabled]);
}
