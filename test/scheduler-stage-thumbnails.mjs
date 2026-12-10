import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [path.resolve(import.meta.dirname, '../src/renderer/src/panels/schedulerStageThumbnails.ts')],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { schedulerStageThumbnails } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const desktop = { width: 1840, height: 990, inlinePadding: 48, gap: 12, labelHeight: 26 };
assert.deepEqual(schedulerStageThumbnails(2, desktop), { columns: 1, rows: 2, previewWidth: 336, visible: 2 });

for (const viewport of [desktop, { ...desktop, width: 1364, height: 840 }, { ...desktop, width: 1280, height: 710 }]) {
  for (let count = 1; count <= 15; count++) {
    const { columns, rows, previewWidth, visible } = schedulerStageThumbnails(count, viewport);
    assert.equal(visible, count);
    assert.equal(rows, Math.ceil(count / columns));
    const railWidth = columns * previewWidth + (columns - 1) * viewport.gap;
    const mainWidth = viewport.width - viewport.inlinePadding - Math.min(30, Math.max(16, viewport.width * 0.0165)) - railWidth;
    assert.ok(mainWidth >= 360);
    const scaledHeight = viewport.height * previewWidth / Math.min(1240, mainWidth);
    assert.ok(rows * (scaledHeight + viewport.labelHeight + viewport.gap) <= viewport.height);
  }
}

const narrow = schedulerStageThumbnails(15, { ...desktop, width: 708, height: 586 });
assert.equal(narrow.columns, 2);
assert.equal(narrow.rows, 8);
assert.ok(narrow.previewWidth >= 104);
assert.ok(narrow.visible >= 6 && narrow.visible < 15);
assert.equal(schedulerStageThumbnails(27, desktop).rows, 9);
console.log('scheduler stage thumbnails: OK');
