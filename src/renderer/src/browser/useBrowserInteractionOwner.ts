import { useEffect } from 'react';
import { setBrowserNavActive } from '../browserNav';
/** Own native pick cancellation and global browser navigation for a mounted browser page. */
export function useBrowserInteractionOwner(active: boolean): void {
  useEffect(() => {
    if (!active) void window.api.browser.cancelPick();
  }, [active]);
  useEffect(() => () => { void window.api.browser.cancelPick(); }, []);
  useEffect(() => { setBrowserNavActive(active); return () => setBrowserNavActive(false); }, [active]);
}
