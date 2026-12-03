/** Layout-space measurements, unaffected by the float panel's entry scale.
 * Both the first transcript pin and the composer's ResizeObserver use this so
 * the first pin never uses the CSS fallback height before the real overlay. */
export function syncChatSurfaceLayout(root: HTMLElement | null): void {
  const wrap = root?.querySelector<HTMLElement>('.agent-chat-composer-wrap');
  if (!root || !wrap) return;
  const overlayHeight = wrap.offsetHeight;
  const composer = wrap.querySelector<HTMLElement>('[data-reserve-reply-suggestions="true"]');
  const header = composer?.querySelector<HTMLElement>('.composer-actions-header');
  let filler = 0;
  if (composer) {
    // One 28px capsule row plus its 10px inset. Normalize the natural content
    // height before comparing with the spring-driven physical overlay.
    const rowReserve = Math.max(0, 38 - (header?.offsetHeight ?? 0));
    const dockPadding = Number.parseFloat(getComputedStyle(wrap).paddingBottom) || 0;
    filler = Math.max(0, Math.round(composer.offsetHeight + dockPadding + rowReserve) - overlayHeight);
  }
  const list = root.querySelector<HTMLElement>('.chat-list');
  const listWidth = list?.offsetWidth || 0;
  const scrollbar = list && listWidth > 0 ? `${listWidth - list.clientWidth}px` : null;
  if (root.style.getPropertyValue('--composer-overlay-h') !== `${overlayHeight}px`) root.style.setProperty('--composer-overlay-h', `${overlayHeight}px`);
  if (root.style.getPropertyValue('--composer-suggestion-filler') !== `${filler}px`) root.style.setProperty('--composer-suggestion-filler', `${filler}px`);
  if (scrollbar !== null && root.style.getPropertyValue('--chat-sb') !== scrollbar) root.style.setProperty('--chat-sb', scrollbar);
}
