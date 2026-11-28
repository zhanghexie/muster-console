import { useEffect, useRef, type RefObject } from 'react';
/** Own a native guest binding and retire it only after the webview disconnects. */
export function useBrowserGuest(tabId: string, ref: RefObject<Electron.WebviewTag | null>, updateAppearance: () => void): void {
  const attached = useRef<number | null>(null), generation = useRef(0);
  // The guest accepts messages only after dom-ready. Resend on visibility changes
  // and at each navigation, and unregister the listener when it is replaced.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener('dom-ready', updateAppearance);
    updateAppearance();
    return () => { el.removeEventListener('dom-ready', updateAppearance); };
  }, [ref, updateAppearance]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const version = ++generation.current;
    const attach = (): void => {
      if (attached.current != null) return;
      try { attached.current = el.getWebContentsId(); } catch { return; }
      void window.api.browser.guestAttach({ tabId, webContentsId: attached.current });
    };
    try { if (Number.isInteger(el.getWebContentsId())) attach(); } catch { /* Wait for dom-ready. */ }
    el.addEventListener('dom-ready', attach);
    return () => {
      el.removeEventListener('dom-ready', attach);
      const webContentsId = attached.current;
      queueMicrotask(() => {
        if (generation.current !== version || el.isConnected || webContentsId == null) return;
        if (attached.current === webContentsId) attached.current = null;
        void window.api.browser.guestDetach({ tabId, webContentsId });
      });
    };
  }, [tabId, ref]);
}
