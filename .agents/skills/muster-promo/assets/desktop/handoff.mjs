await verifyLayout();
const source = q('[data-cnode="' + workers[1] + '"]');
await source.hover();
await sleep(360);
const key = q('[data-cnode="' + workers[1] + '"] [data-fc-handle="s"]');
const handle = await key.boundingBox(),
  viewport = await q('.fc-viewport').boundingBox();
const sx = handle.x + handle.width / 2,
  sy = handle.y + handle.height / 2;
const [x, y] = await page.evaluate(
  ([v, sx, sy]) => {
    const dest = [];
    for (let x = v.x + 260; x < v.x + v.width - 260; x += 30)
      for (let y = v.y + 125; y < v.y + v.height - 110; y += 30) {
        const at = document.elementFromPoint(x, y);
        if (at?.closest('.fc-viewport') && !at?.closest('[data-cnode]') && !at?.closest('button'))
          dest.push([x, y]);
      }
    const cost = ([x, y]) => Math.abs(x - sx - 235) + Math.abs(y - sy - 177);
    return dest.sort((a, b) => cost(a) - cost(b))[0];
  },
  [viewport, sx, sy]
);
console.log('drag', sx, sy, x, y);
await lift();
await source.hover();
await sleep(360);
await record(
  'handoff',
  async () => {
    await page.mouse.move(sx, sy);
    await sleep(260);
    await page.mouse.down();
    for (let k = 1; k <= 28; k++) {
      const t = k / 28;
      await page.mouse.move(sx + (x - sx) * t, sy + (y - sy) * t);
      await sleep(18);
    }
    await sleep(155);
    await page.mouse.up();
    await sleep(580);
    await touch(page.getByRole('menuitemcheckbox', { name: /交接|Handoff|Hand off/i }).first(), 600);
    const box = page.locator('.composer-editable:visible').last();
    await fill(box, t('接着核对导出的个人日程。', 'Check the calendar export.'), 38);
    await rest(420);
  },
  4800
);
await see('transferred');
await press('Escape');
await rest(460);
for (let i = 0; i < 2; i++) {
  if (!(await page.locator('.fc-viewport:visible').count())) break;
  await press('Escape', 680);
}
