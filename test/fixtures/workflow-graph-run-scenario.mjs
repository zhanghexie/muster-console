export default async function ({ page, capture, assert }) {
  const first = page.getByRole('tab', { name: /规划与校验/ });
  const build = page.getByRole('tab', { name: /构建 Windows/ });
  const drawer = page.getByRole('tabpanel', { name: '节点详情' });
  const graph = page.locator('.workflow-graph-viewport');
  const zoom = page.getByRole('button', { name: '重置缩放' });
  const content = page.locator('.workflow-run-content');
  const events = page.locator('.workflow-graph-event-scroll');
  await first.waitFor();
  assert.equal(await drawer.count(), 0);
  await page.getByRole('button', { name: '适配图宽' }).click();
  assert.ok(await graph.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return [...element.querySelectorAll('[data-node-id]')].every(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= bounds.left && rect.right <= bounds.right + 1;
    });
  }));
  await capture('overview');

  let viewport = await graph.boundingBox();
  assert.ok(viewport.height > 180);
  const zoomBefore = await zoom.innerText();
  await page.mouse.move(viewport.x + viewport.width * .45, viewport.y + 24);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(before => document.querySelector('button[aria-label="重置缩放"]').textContent !== before, zoomBefore);
  await page.getByRole('button', { name: '适配图宽' }).click();
  const beforePan = await graph.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
  viewport = await graph.boundingBox();
  const fromX = viewport.x + viewport.width * .65;
  await page.mouse.move(fromX, viewport.y + 12);
  await page.mouse.down();
  await page.mouse.move(fromX - 70, viewport.y + 44, { steps: 6 });
  await page.mouse.up();
  const afterPan = await graph.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
  assert.ok(afterPan.left > beforePan.left + 20 && afterPan.top < beforePan.top - 20, 'a diagonal drag pans a fitted graph');
  assert.equal(await drawer.count(), 0, 'panning does not activate a node');

  await page.getByRole('button', { name: '适配图宽' }).click();
  const beforeDrawer = await graph.boundingBox();
  await build.click();
  await drawer.waitFor();
  await drawer.and(page.locator('[data-mp-stage="in"]')).waitFor();
  await drawer.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
  });
  assert.deepEqual(await graph.boundingBox(), beforeDrawer, 'the drawer leaves canvas geometry unchanged');
  const card = await drawer.boundingBox();
  assert.ok(card.x + card.width <= beforeDrawer.x + beforeDrawer.width + 1);
  assert.ok(card.y + card.height > beforeDrawer.y + beforeDrawer.height + 24, 'the card extends beyond the graph into the timeline level');
  const worker = await drawer.getByRole('button', { name: '打开会话 构建 Worker' }).boundingBox();
  assert.ok(worker.y >= card.y && worker.y + worker.height <= card.y + card.height, 'the Worker link fits in the initial card');
  const body = drawer.locator('.workflow-side-card-body');
  const output = drawer.getByRole('region', { name: '节点产物' }).locator('pre.workflow-node-json');
  assert.ok(await output.evaluate(element => {
    const style = getComputedStyle(element);
    return style.whiteSpace === 'pre-wrap' && element.clientHeight > 100 &&
      element.scrollHeight === element.clientHeight && element.textContent.includes('\n  "checks"');
  }), 'structured output renders full-height indented lines');
  await capture('selected-worker');

  const bodyBox = await body.boundingBox();
  const timelineBefore = await events.evaluate(element => element.scrollTop);
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.mouse.wheel(0, 10000);
  await page.waitForFunction(() => {
    const detail = document.querySelector('.workflow-side-card-body');
    return detail?.scrollTop > 0 && detail.scrollTop >= detail.scrollHeight - detail.clientHeight - 1;
  });
  await page.mouse.wheel(0, 300);
  assert.equal(await events.evaluate(element => element.scrollTop), timelineBefore, 'scroll chaining does not move the timeline');
  assert.equal(await content.evaluate(element => element.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.deepEqual(await graph.boundingBox(), beforeDrawer);
  await drawer.getByText(/执行尝试/).click();
  await drawer.getByRole('button', { name: '构建 Worker', exact: true }).waitFor();
  await capture('selected-worker-history');

  const heading = await drawer.getByRole('heading', { name: '构建 Windows / macOS / Linux', exact: true }).boundingBox();
  await page.mouse.click(heading.x + heading.width / 2, heading.y + heading.height / 2);
  assert.equal(await drawer.count(), 1, 'clicking inside the detail card keeps it open');
  assert.equal(await page.evaluate(() => document.body.dataset.openedSession), undefined, 'a primary node click only opens details');

  viewport = await graph.boundingBox();
  const blank = { x: viewport.x + 3, y: viewport.y + 12 };
  await page.mouse.move(blank.x, blank.y);
  await page.mouse.down();
  await page.mouse.move(blank.x, blank.y + 60, { steps: 6 });
  await page.mouse.up();
  assert.equal(await drawer.count(), 1, 'dragging canvas blank space retains node details');
  assert.deepEqual(await graph.boundingBox(), beforeDrawer, 'dragging with details open keeps canvas geometry stable');
  await page.mouse.click(blank.x, blank.y);
  await drawer.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: '适配图宽' }).click();
  await build.click();
  await drawer.waitFor();
  await page.locator('.workflow-run-meta').getByText('fixture', { exact: true }).click();
  await drawer.waitFor({ state: 'detached' });

  await build.dblclick({ delay: 90 });
  assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.openedSession ?? 'null')),
    { sessionId: 'worker', runName: '发布审查' }, 'native agent double-click opens its exact linked Worker');
  assert.equal(await page.evaluate(() => document.body.dataset.sessionOpenCount), '1', 'double-click opens the Worker once');
  await drawer.waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });

  await first.focus();
  await first.press('ArrowRight');
  assert.equal(await build.getAttribute('aria-selected'), 'true');
  const selected = await build.boundingBox();
  viewport = await graph.boundingBox();
  assert.ok(selected.x >= viewport.x && selected.x + selected.width <= viewport.x + viewport.width + 1, 'keyboard selection stays fully visible');
  assert.equal(await drawer.count(), 0);
  assert.equal(await page.getByText('候选配置校验通过').count(), 1);
  const graphBeforeLog = await graph.boundingBox();
  const logBounds = await events.boundingBox();
  const zoomBeforeLog = await zoom.innerText();
  await page.mouse.move(logBounds.x + logBounds.width / 2, logBounds.y + logBounds.height / 2);
  await page.mouse.wheel(0, 10000);
  await page.waitForFunction(() => {
    const log = document.querySelector('.workflow-graph-event-scroll');
    return log.scrollTop > 0 && log.scrollTop >= log.scrollHeight - log.clientHeight - 1;
  });
  await page.mouse.wheel(0, 300);
  assert.deepEqual(await graph.boundingBox(), graphBeforeLog);
  assert.equal(await content.evaluate(element => element.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.equal(await zoom.innerText(), zoomBeforeLog);
  await capture('scrolled-log');

  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const dispatchTouch = (type, touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  await page.getByRole('button', { name: '重置缩放' }).click();
  const frame = await graph.boundingBox();
  const x = frame.x + frame.width * .5, y = frame.y + 32;
  const scrollLeft = await graph.evaluate(element => element.scrollLeft);
  await dispatchTouch('touchStart', [{ x, y, id: 1 }]);
  await dispatchTouch('touchMove', [{ x: x - 52, y: y + 26, id: 1 }]);
  await dispatchTouch('touchEnd', []);
  assert.ok(await graph.evaluate(element => element.scrollLeft) >= scrollLeft + 40, 'touch input pans the graph');
  assert.equal(await drawer.count(), 0, 'touch panning does not activate a node');
  const initialZoom = await zoom.innerText();
  await dispatchTouch('touchStart', [{ x: x - 38, y, id: 1 }, { x: x + 38, y, id: 2 }]);
  await dispatchTouch('touchMove', [{ x: x - 60, y, id: 1 }, { x: x + 60, y, id: 2 }]);
  await dispatchTouch('touchEnd', []);
  await page.waitForFunction(before => document.querySelector('button[aria-label="重置缩放"]').textContent !== before, initialZoom);
  assert.ok(Number.parseInt(await zoom.innerText(), 10) > Number.parseInt(initialZoom, 10), 'two touch points zoom the graph');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await touch.detach();
  await capture('pinch-zoom');

  assert.equal(await page.getByRole('button', { name: '调整运行计划' }).count(), 0);
  await page.getByRole('button', { name: '取消运行', exact: true }).click();
  await page.getByRole('dialog', { name: '取消运行' }).waitFor();
  await capture('cancel-confirmation');
}
