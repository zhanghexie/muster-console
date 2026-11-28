import { useEffect, useRef, useState } from 'react';
import type { BrowserTabsPayload } from '../../../shared/browser';

/** Own the native tab stream and its initial snapshot as one ordered resource. */
export function useBrowserTabs(onError: (error: unknown) => void): { payload: BrowserTabsPayload; nativeReady: boolean } {
  const [payload, setPayload] = useState<BrowserTabsPayload>({ tabs: [], activeId: null });
  const [nativeReady, setNativeReady] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  useEffect(() => {
    let live = true;
    let revision = 0;
    const unsubscribe = window.api.on('browser:tabs', next => {
      revision++;
      setPayload(next);
      setNativeReady(true);
    });
    void window.api.browser.restore().then(next => {
      if (!live) return;
      if (revision === 0 && next) setPayload(next);
      setNativeReady(true);
    }).catch(error => { if (live) errorRef.current(error); });
    return () => { live = false; unsubscribe(); };
  }, []);
  return { payload, nativeReady };
}
