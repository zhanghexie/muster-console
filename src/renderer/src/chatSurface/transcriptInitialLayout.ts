/** Realize just the initial bottom viewport before the first pin. Keep these
 * rows realized through one paint so Chromium can replace CV estimates without
 * moving visible text; all older history keeps its normal skipped layout. */
export function prepareTranscriptBottom(root: HTMLElement): () => void {
  return prepareTranscriptRows(root.querySelector('.agent-chat-col')?.lastElementChild ?? null,
    root.clientHeight, 'previousElementSibling');
}

/** Realize the viewport at a restored reading anchor before clamping its
 * scroll target. Otherwise skipped rows below it can underestimate the tail. */
export function prepareTranscriptReading(root: HTMLElement, anchor: HTMLElement, offset: number): () => void {
  return prepareTranscriptRows(anchor, root.clientHeight + Math.max(0, offset), 'nextElementSibling');
}

function prepareTranscriptRows(start: Element | null, height: number, sibling: 'previousElementSibling' | 'nextElementSibling'): () => void {
  const rows: HTMLElement[] = [];
  let covered = 0;
  for (let row = start; row && covered < height; row = row[sibling]) {
    if (!(row instanceof HTMLElement)) continue;
    row.classList.add('chat-positioning-row');
    rows.push(row);
    covered += row.offsetHeight;
  }
  let frame: number | null = null;
  const release = (): void => {
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    for (const row of rows) row.classList.remove('chat-positioning-row');
  };
  if (rows.length) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(release); });
  return release;
}
