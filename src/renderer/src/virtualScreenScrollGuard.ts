/** Repair an actual ancestor scroll without probing layout on dock changes. */
export function resetVirtualScreenScroll(node: HTMLElement): void {
  if (node.scrollLeft !== 0) node.scrollLeft = 0;
}
