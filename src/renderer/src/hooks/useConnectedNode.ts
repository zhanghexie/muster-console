import { useEffect, useLayoutEffect, useRef } from 'react';
/** Notify when a tracked DOM node is removed, including ancestor removal. */
export function useConnectedNode(node: Node | null, onRemove: () => void): void {
  const callback = useRef(onRemove);
  useLayoutEffect(() => { callback.current = onRemove; }, [onRemove]);
  useEffect(() => {
    if (!node) return;
    const check = () => { if (!node.isConnected) callback.current(); };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [node]);
}
