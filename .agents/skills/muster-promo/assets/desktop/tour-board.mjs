await shotWork();
await sceneMulti();
await experts();
await pickExpert();
await toBoard();
const views = page.locator('.board-view-tab');
await views.last().click();
await touch('.fc-toolbar .fc-tool-btn', 900);
await rest(5750);
global.verifyLayout = async () => {
  const data = await page.evaluate(() => {
    const rects = (sel) =>
      Array.from(document.querySelectorAll(sel), (el) => {
        const { x, y, width: w, height: h } = el.getBoundingClientRect();
        return { x, y, w, h };
      });
    const zones = rects('.fc-hull'),
      cards = rects('[data-cnode]'),
      [vp] = rects('.fc-viewport');
    const clear = (items) =>
      items.every((a, i) =>
        items
          .slice(i + 1)
          .every((b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
      );
    const inside = (a, b) =>
      a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1;
    return {
      zones,
      cards: cards.length,
      ok:
        zones.length === 3 &&
        cards.length >= 6 &&
        clear(zones) &&
        clear(cards) &&
        zones.every((z) => inside(z, vp)) &&
        cards.every((c) => zones.some((z) => inside(c, z))),
    };
  });
  console.log('auto-arrange', JSON.stringify(data));
  assert.ok(data.ok, 'Auto layout did not separate the workspaces');
};
await verifyLayout();
await native('arranged');
await views.first().click();
await page.mouse.move(405, 9);
await sleep(900);
await native('board');
await record(
  'boardmove',
  async () => {
    await sleep(920);
    await views.last().click();
    await rest(1230);
    await verifyLayout();
  },
  4210
);
await native('canvas');
