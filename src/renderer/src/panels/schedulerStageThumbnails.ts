const MIN_PREVIEW_WIDTH = 104;
const PREFERRED_PREVIEW_WIDTH = 176;
const MAX_MAIN_WIDTH = 1240;
const MIN_MAIN_WIDTH = 360;
const MAX_COLUMNS = 3;

export type SchedulerStageViewport = {
  width: number;
  height: number;
  inlinePadding: number;
  gap: number;
  labelHeight: number;
};

export function schedulerStageThumbnails(count: number, viewport: SchedulerStageViewport) {
  const { width, height, inlinePadding, gap, labelHeight } = viewport;
  const mainGap = Math.max(16, Math.min(30, width * 0.0165));
  const naturalWidth = Math.max(MIN_PREVIEW_WIDTH, Math.min(336, width * 0.2));
  const availableWidth = width - inlinePadding - mainGap;
  const railLimit = Math.min(Math.max(naturalWidth, availableWidth * 0.4), Math.max(MIN_PREVIEW_WIDTH, availableWidth - MIN_MAIN_WIDTH));
  const rowOverhead = labelHeight + gap;
  let best = { columns: 1, rows: count, previewWidth: MIN_PREVIEW_WIDTH, visible: 0 };

  for (let columns = 1; columns <= Math.min(MAX_COLUMNS, count); columns++) {
    const widthBeforeCards = availableWidth - (columns - 1) * gap;
    const limit = Math.floor(Math.min(naturalWidth, (railLimit - (columns - 1) * gap) / columns));
    if (limit < MIN_PREVIEW_WIDTH) break;
    const rows = Math.ceil(count / columns);
    const mainWidthAtMinimum = Math.max(1, Math.min(MAX_MAIN_WIDTH, widthBeforeCards - columns * MIN_PREVIEW_WIDTH));
    const minimumRowHeight = height * MIN_PREVIEW_WIDTH / mainWidthAtMinimum + rowOverhead;
    const visibleRows = Math.min(rows, Math.floor(height / minimumRowHeight));
    // The thumbnail also takes width from the main panel it scales. Solve the
    // height limit against both the capped canvas and the remaining main width.
    const scale = visibleRows > 0 ? (height / visibleRows - rowOverhead) / height : 0;
    const fittingWidth = Math.floor(Math.min(scale * MAX_MAIN_WIDTH, scale * widthBeforeCards / (1 + scale * columns)));
    const previewWidth = Math.max(MIN_PREVIEW_WIDTH, Math.min(limit, fittingWidth));
    const candidate = { columns, rows, previewWidth, visible: Math.min(count, visibleRows * columns) };
    if (candidate.visible === count && previewWidth >= Math.min(naturalWidth, PREFERRED_PREVIEW_WIDTH)) return candidate;
    if (candidate.visible > best.visible || candidate.visible === best.visible && previewWidth > best.previewWidth) best = candidate;
  }
  return best;
}
