export default async function ({ page, capture, assert }) {
  const first = page.getByRole('tab', { name: /规划与校验/ });
  const build = page.getByRole('tab', { name: /构建 Windows/ });
  const drawer = page.getByRole('tabpanel', { name: '节点详情' });
  const graph = page.locator('.workflow-graph-viewport');
  const scale = page.getByRole('region', { name: '执行地图' }).getByText('100%', { exact: true });
  const content = page.locator('.workflow-run-content');
  const recordScroll = page.locator('.workflow-execution-report');
  const report = page.getByRole('region', { name: '执行记录' });
  const assertCentered = async node => {
    const offset = await node.evaluate(element => {
      const scroller = element.closest('.workflow-graph-viewport');
      const canvas = scroller.getBoundingClientRect(), box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2 - canvas.left - scroller.clientLeft - scroller.clientWidth / 2,
        y: box.top + box.height / 2 - canvas.top - scroller.clientTop - scroller.clientHeight / 2 };
    });
    assert.ok(Math.abs(offset.x) <= 1 && Math.abs(offset.y) <= 1, `the node is centered on both axes: ${JSON.stringify(offset)}`);
  };
  await first.waitFor();
  await page.getByRole('region', { name: '图工作流运行' }).evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
  });
  assert.equal(await drawer.count(), 0);
  await report.getByRole('button', { name: '还原执行记录' }).waitFor();
  await scale.waitFor();
  assert.equal((await first.boundingBox()).width, 204);
  const resultColumns = await recordScroll.locator('.workflow-report-result').evaluateAll(results => results.map(result => {
    const textRight = element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().right;
    };
    const status = result.querySelector('.workflow-report-status');
    const duration = result.querySelector('.workflow-report-duration');
    return { statusRight: textRight(status), durationRight: duration ? textRight(duration) : null, duration: duration?.textContent };
  }));
  assert.ok(resultColumns.some(result => result.durationRight === null), 'the sample includes rows without a duration');
  assert.ok(new Set(resultColumns.map(result => result.duration).filter(Boolean)).size > 1, 'the sample includes different durations');
  const statusRight = resultColumns[0].statusRight;
  const durationRight = resultColumns.find(result => result.durationRight !== null).durationRight;
  assert.ok(resultColumns.every(result => Math.abs(result.statusRight - statusRight) <= 1), 'status text shares a right edge across rows');
  assert.ok(resultColumns.every(result => result.durationRight === null || Math.abs(result.durationRight - durationRight) <= 1), 'duration text shares a right edge across rows');
  assert.equal(await page.getByRole('tab', { name: /确认候选产物.*已跳过/ }).count(), 1);
  assert.equal(await recordScroll.getByText('确认候选产物', { exact: true }).count(), 0);
  await capture('overview');

  const summary = page.getByRole('button', { name: /^运行详情/ });
  const overview = page.getByRole('dialog', { name: '运行详情', exact: true });
  const beforeOverview = await graph.boundingBox();
  await summary.evaluate(trigger => {
    const recordMotion = event => {
      if (!event.target.matches('.workflow-run-overview') || event.propertyName !== 'transform') return;
      const transition = event.target.getAnimations().find(animation => animation.transitionProperty === 'transform');
      if (!transition) return;
      const offsets = transition.effect.getKeyframes().map(frame => {
        const matrix = new DOMMatrixReadOnly(frame.transform === 'none' ? undefined : frame.transform);
        return { x: matrix.m41, y: matrix.m42 };
      });
      const stage = event.target.dataset.mpStage;
      trigger.setAttribute(`data-test-motion-${stage}`, JSON.stringify(offsets));
      if (stage === 'out') document.removeEventListener('transitionrun', recordMotion);
    };
    document.addEventListener('transitionrun', recordMotion);
  });
  await summary.click();
  await overview.getByText('9a20fbc45e36a7c1').waitFor();
  await summary.and(page.locator('[data-test-motion-in]')).waitFor();
  const [openFrom, openTo] = JSON.parse(await summary.getAttribute('data-test-motion-in'));
  assert.equal(openFrom.x, 0, 'run details open without horizontal drift');
  assert.ok(openFrom.y < 0, 'run details open downward from the toolbar');
  assert.deepEqual(openTo, { x: 0, y: 0 });
  const transformOrigin = await overview.evaluate(async element => {
    await Promise.all(element.getAnimations().map(transition => transition.finished));
    return getComputedStyle(element).transformOrigin;
  });
  assert.equal(transformOrigin, '0px 0px');
  assert.deepEqual(await graph.boundingBox(), beforeOverview);
  const toolbarBounds = await page.locator('.workflow-graph-toolbar').boundingBox();
  assert.ok((await overview.boundingBox()).y >= toolbarBounds.y + toolbarBounds.height, 'run details stay below every toolbar row');
  await capture('run-details');
  await page.keyboard.press('Escape');
  await summary.and(page.locator('[data-test-motion-out]')).waitFor();
  const [closeFrom, closeTo] = JSON.parse(await summary.getAttribute('data-test-motion-out'));
  assert.deepEqual(closeFrom, { x: 0, y: 0 });
  assert.equal(closeTo.x, 0, 'run details close without horizontal drift');
  assert.ok(closeTo.y < 0, 'run details close toward the toolbar');
  await page.locator('.workflow-run-overview').waitFor({ state: 'detached' });
  assert.deepEqual(await graph.boundingBox(), beforeOverview);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await summary.click();
  assert.equal(await overview.getAttribute('data-mp-stage'), 'in');
  assert.deepEqual(await overview.evaluate(element => ({
    transform: getComputedStyle(element).transform, animations: element.getAnimations().length
  })), { transform: 'none', animations: 0 });
  await page.keyboard.press('Escape');
  await page.locator('.workflow-run-overview').waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const command = report.locator('details.workflow-report-row').filter({ hasText: '计算 4 + 6' });
  const commandSummary = command.locator(':scope > summary');
  assert.match(await commandSummary.innerText(), /10/);
  assert.equal(await commandSummary.locator('time').count(), 1);
  assert.equal(await report.getByText('本次运行 · 已暂停').count(), 1);
  await commandSummary.click();
  assert.equal(await command.locator('pre').innerText(), '10');
  assert.equal(await command.getByText('标准错误').count(), 0);
  assert.equal(await command.getByText('退出码').count(), 0);
  await capture('command-result');
  await commandSummary.click();

  const check = report.getByRole('button', { name: /规划与校验/ });
  await check.click();
  await check.getByText('条件满足', { exact: true }).waitFor();
  assert.equal(await first.getAttribute('aria-selected'), 'true');
  await assertCentered(first);
  assert.equal(await report.getByText('后续分支', { exact: true }).count(), 0);
  assert.equal(await report.getByText(/^步骤经过/).count(), 0);
  await capture('condition-result');

  let viewport = await graph.boundingBox();
  assert.ok(viewport.height > 180);
  const beforeWheel = await graph.evaluate(element => element.scrollTop);
  await page.mouse.move(viewport.x + viewport.width * .45, viewport.y + 24);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(before => document.querySelector('.workflow-graph-viewport').scrollTop > before, beforeWheel);
  assert.equal((await first.boundingBox()).width, 204);
  const beforePan = await graph.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
  viewport = await graph.boundingBox();
  const fromX = viewport.x + 12;
  await page.mouse.move(fromX, viewport.y + 12);
  await page.mouse.down();
  await page.mouse.move(fromX + 70, viewport.y + 44, { steps: 6 });
  await page.mouse.up();
  const afterPan = await graph.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
  assert.ok(afterPan.left < beforePan.left - 20 && afterPan.top < beforePan.top - 20,
    `a diagonal drag pans the graph at 100%: ${JSON.stringify({ beforePan, afterPan })}`);
  assert.equal(await drawer.count(), 0, 'panning does not activate a node');

  const beforeDrawer = await graph.boundingBox();
  await build.click();
  await drawer.waitFor();
  await assertCentered(build);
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
  const nodeOutput = drawer.getByRole('region', { name: '节点产物' });
  await nodeOutput.getByText('原始数据', { exact: true }).click();
  const output = nodeOutput.locator('pre.workflow-node-json');
  assert.ok(await output.evaluate(element => {
    const style = getComputedStyle(element);
    return style.whiteSpace === 'pre-wrap' && element.clientHeight > 100 &&
      element.scrollHeight === element.clientHeight && element.textContent.includes('\n  "checks"');
  }), 'structured output renders full-height indented lines');
  await capture('selected-worker');

  const bodyBox = await body.boundingBox();
  const recordBefore = await recordScroll.evaluate(element => element.scrollTop);
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.mouse.wheel(0, 10000);
  await page.waitForFunction(() => {
    const detail = document.querySelector('.workflow-side-card-body');
    return detail?.scrollTop > 0 && detail.scrollTop >= detail.scrollHeight - detail.clientHeight - 1;
  });
  await page.mouse.wheel(0, 300);
  assert.equal(await recordScroll.evaluate(element => element.scrollTop), recordBefore, 'scroll chaining does not move the execution record');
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

  await build.click();
  await drawer.waitFor();
  await page.getByRole('heading', { name: '执行地图' }).click();
  await drawer.waitFor({ state: 'detached' });

  await build.dblclick({ delay: 90 });
  const workerDialog = page.getByRole('dialog', { name: '构建 Worker' });
  await workerDialog.locator('[data-session-id="worker"]').waitFor();
  assert.equal(await workerDialog.locator('header, [role="toolbar"]').count(), 0);
  const workerBounds = await workerDialog.boundingBox();
  await page.mouse.click(workerBounds.x / 2, workerBounds.y + workerBounds.height / 2);
  await workerDialog.waitFor({ state: 'hidden' });
  await drawer.waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  const reviewRow = report.locator('details.workflow-report-row').filter({ hasText: '独立审查' });
  await reviewRow.locator(':scope > summary').click();
  await assertCentered(page.getByRole('tab', { name: /独立审查/ }));
  await reviewRow.getByText('步骤经过 · 24').click();
  await reviewRow.getByText('审查进度 1 / 24', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await capture('combined-record');
  await report.getByRole('button', { name: '还原执行记录' }).click();

  await first.focus();
  await first.press('ArrowRight');
  assert.equal(await build.getAttribute('aria-selected'), 'true');
  const selected = await build.boundingBox();
  viewport = await graph.boundingBox();
  assert.ok(selected.x >= viewport.x && selected.x + selected.width <= viewport.x + viewport.width + 1, 'keyboard selection stays fully visible');
  assert.equal(await drawer.count(), 0);
  const graphBeforeLog = await graph.boundingBox();
  const logBounds = await recordScroll.boundingBox();
  await page.mouse.move(logBounds.x + logBounds.width / 2, logBounds.y + logBounds.height / 2);
  await page.mouse.wheel(0, 10000);
  await page.waitForFunction(() => {
    const log = document.querySelector('.workflow-execution-report');
    return log.scrollTop > 0 && log.scrollTop >= log.scrollHeight - log.clientHeight - 1;
  });
  await page.mouse.wheel(0, 300);
  assert.deepEqual(await graph.boundingBox(), graphBeforeLog);
  assert.equal(await content.evaluate(element => element.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.equal((await build.boundingBox()).width, 204);
  await capture('scrolled-log');

  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const dispatchTouch = (type, touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  const frame = await graph.boundingBox();
  const x = frame.x + frame.width * .5, y = frame.y + 32;
  const scrollLeft = await graph.evaluate(element => element.scrollLeft);
  await dispatchTouch('touchStart', [{ x, y, id: 1 }]);
  await dispatchTouch('touchMove', [{ x: x - 52, y: y + 26, id: 1 }]);
  await dispatchTouch('touchEnd', []);
  assert.ok(await graph.evaluate(element => element.scrollLeft) >= scrollLeft + 40, 'touch input pans the graph');
  assert.equal(await drawer.count(), 0, 'touch panning does not activate a node');
  await dispatchTouch('touchStart', [{ x: x - 38, y, id: 1 }, { x: x + 38, y, id: 2 }]);
  await dispatchTouch('touchMove', [{ x: x - 60, y, id: 1 }, { x: x + 60, y, id: 2 }]);
  await dispatchTouch('touchEnd', []);
  assert.equal((await build.boundingBox()).width, 204, 'a pinch leaves the map at 100%');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await touch.detach();
  await capture('fixed-scale');

  assert.equal(await page.getByRole('button', { name: '调整运行计划' }).count(), 0);
  await summary.click();
  await page.getByRole('button', { name: '取消运行', exact: true }).click();
  await page.getByRole('dialog', { name: '取消运行' }).waitFor();
  await capture('cancel-confirmation');
}
