import { useEffect, useRef } from 'react';
import { isBookmarkFavicon } from '../../../shared/bookmarks';
import type { BookmarkNode } from '../../../shared/rightWorkspace';
import type { BrowserTabInfo } from '../../../shared/browser';
import type { RightWorkspaceBridge } from '../rightWorkspace';

/** Populate missing bookmark icons from the native browser, once per tab/icon/bookmark. */
export function useBookmarkFavicon(tab: BrowserTabInfo | null, nodes: BookmarkNode[] | undefined, bridge: RightWorkspaceBridge | null, onError: (error: unknown) => void): void {
  const attempted = useRef(new Set<string>());
  const current = useRef({ bridge, onError }); current.current = { bridge, onError };
  useEffect(() => {
    if (!bridge || !tab?.favicon || !nodes) return;
    const find = (items: BookmarkNode[]): BookmarkNode | undefined => {
      for (const item of items) {
        if (item.url === tab.url && !item.favicon) return item;
        const nested = item.children && find(item.children); if (nested) return nested;
      }
      return undefined;
    };
    const item = find(nodes); if (!item) return;
    const key = `${tab.id}:${tab.url}:${tab.favicon}:${item.id}`;
    if (attempted.current.has(key)) return;
    attempted.current.add(key);
    const workspaceId = bridge.model.workspaceId;
    let live = true;
    let settled = false;
    void window.api.browser.bookmarkFavicon({ id: tab.id }).then(result => {
      settled = true;
      if (live && result.dataUrl && isBookmarkFavicon(result.dataUrl)) current.current.bridge?.dispatch({ type: 'bookmarkChange', workspaceId, change: { kind: 'update', id: item.id, favicon: result.dataUrl } });
    }).catch(error => { settled = true; if (live) current.current.onError(error); });
    return () => { live = false; if (!settled) attempted.current.delete(key); };
  }, [tab?.id, tab?.url, tab?.favicon, nodes, bridge?.model.workspaceId]);
}
