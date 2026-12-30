/** Layout-space measurements, unaffected by the float panel's entry scale.
 * Both the first transcript pin and the composer's ResizeObserver use this so
 * the first pin never uses the CSS fallback height before the real overlay. */
export function syncChatSurfaceLayout(
  root: HTMLElement | null,
  options?: { wrap?: HTMLElement | null; skipScrollbar?: boolean }
): void {
  const wrap = options?.wrap ?? root?.querySelector<HTMLElement>('.agent-chat-composer-wrap');
  if (!root || !wrap) return;
  const overlayHeight = `${wrap.offsetHeight}px`;
  if (root.style.getPropertyValue('--composer-overlay-h') !== overlayHeight) {
    root.style.setProperty('--composer-overlay-h', overlayHeight);
  }
  if (options?.skipScrollbar && root.style.getPropertyValue('--chat-sb')) return;
  const list = root.querySelector<HTMLElement>('.chat-list');
  const listWidth = list?.offsetWidth || 0;
  const scrollbar = list && listWidth > 0 ? `${listWidth - list.clientWidth}px` : null;
  if (scrollbar !== null && root.style.getPropertyValue('--chat-sb') !== scrollbar) {
    root.style.setProperty('--chat-sb', scrollbar);
  }
}
