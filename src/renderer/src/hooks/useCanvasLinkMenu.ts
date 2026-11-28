import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkMenuPayload } from '../panels/freeCanvas/types';

/** Own the delayed link menu and cancel its pending frame on teardown. */
export function useCanvasLinkMenu() {
  const value = useRef<LinkMenuPayload | null>(null);
  const frame = useRef(0);
  const [linkMenu, setLinkMenu] = useState<LinkMenuPayload | null>(null);
  const cancelLinkMenuRequest = useCallback(() => { if (frame.current) cancelAnimationFrame(frame.current); frame.current = 0; }, []);
  const closeLinkMenu = useCallback(() => { cancelLinkMenuRequest(); value.current = null; setLinkMenu(null); }, [cancelLinkMenuRequest]);
  const consumeLinkMenu = useCallback(() => { const menu = value.current; value.current = null; setLinkMenu(null); return menu; }, []);
  const requestLinkMenu = useCallback((payload: LinkMenuPayload) => {
    cancelLinkMenuRequest();
    frame.current = requestAnimationFrame(() => { frame.current = 0; value.current = payload; setLinkMenu(payload); });
  }, [cancelLinkMenuRequest]);
  const isLinkMenuOpen = useCallback(() => value.current != null, []);
  useEffect(() => cancelLinkMenuRequest, [cancelLinkMenuRequest]);
  return { linkMenu, consumeLinkMenu, closeLinkMenu, requestLinkMenu, cancelLinkMenuRequest, isLinkMenuOpen };
}
