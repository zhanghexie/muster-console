/** Two frames at the ticker's maximum rate; a snap or trim moves well past this. */
const MAX_SAMPLE_STEP_PX = 32;

export default async function ({ page, capture, assert, theme, width }) {
  const indicator = page.locator('.thinking-indicator');
  const viewport = page.locator('.thinking-live-text');
  const track = page.locator('.thinking-live-content');
  const call = (method, delta) => page.evaluate(({ method, delta }) => window.thinkingFixture[method](delta), { method, delta });
  const positions = () => page.evaluate(() => {
    const read = selector => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box && { y: box.y, height: box.height };
    };
    return {
      before: read('[data-testid="previous-content"]'),
      after: read('[data-testid="following-content"]'),
      row: read('.thinking-indicator'),
      group: read('.tool-call-group-details > summary')
    };
  });

  await indicator.waitFor();
  // Neighboring Markdown paragraphs may still use their intrinsic size on the first frame.
  await page.waitForFunction(() => ['previous-content', 'following-content'].every(testId =>
    document.querySelector(`[data-testid="${testId}"] .md-body > p`)?.checkVisibility({ contentVisibilityAuto: true })
  ));
  const initial = await positions();
  assert.equal(initial.row.height, 24);
  assert.equal(await indicator.evaluate(el => getComputedStyle(el).contain), 'layout paint');
  assert.equal(await track.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
  assert.equal(await track.evaluate(el => getComputedStyle(el).transitionProperty), 'opacity');
  assert.match(await viewport.evaluate(el => getComputedStyle(el).maskImage), /^linear-gradient\(to right, rgba\(0, 0, 0, 0\).+, rgba\(0, 0, 0, 0\)\)$/);

  await page.evaluate(() => {
    const track = document.querySelector('.thinking-live-content');
    const samples = [];
    let active = true;
    function sample(timestamp) {
      if (!active) return;
      requestAnimationFrame(sample);
      // Read the box after the rendering phase, including its ResizeObserver.
      setTimeout(() => {
        if (!active || !track.textContent) return;
        const { x, y } = track.getBoundingClientRect();
        // Read the clock at the read itself: the rAF timestamp can be far older than the
        // paint this box reflects, which would fabricate a huge per-sample jump.
        samples.push({ timestamp: performance.now(), x, y });
      }, 0);
    }
    requestAnimationFrame(sample);
    window.finishThinkingSample = () => { active = false; return samples; };
  });
  const thoughtText = '先检查正在执行的任务，再核对改动范围和对应测试用例。记录每一项通过的验证，并确认未覆盖的运行环境。最后汇总结果，确认没有遗漏的边界，再把结论整理成简洁的说明交给用户，确保输出稳定。';
  const chunks = thoughtText.match(/.{1,2}/g);
  for (const chunk of chunks) {
    await call('push', chunk);
    await page.waitForTimeout(100);
  }
  await page.waitForFunction(expected => document.querySelector('.thinking-live-content').textContent === expected, thoughtText);
  const samples = await page.evaluate(() => window.finishThinkingSample());
  const last = samples.at(-1);
  assert.ok(samples.length > 60, `only ${samples.length} frame samples`);
  assert.ok(samples[0].x - last.x > 170, 'slow chunks move visibly to the left');
  assert.ok(samples.every(sample => Math.abs(sample.y - last.y) < 0.01), 'glyphs stayed on the same line');
  const deltas = samples.slice(1).map((sample, index) => samples[index].x - sample.x);
  assert.ok(Math.min(...deltas) >= -0.75, `track moved backwards by ${-Math.min(...deltas)}px`);
  // The ticker clamps a frame to MAX_RENDER_RATE * (1/30s) and trims the track by at least
  // MIN_TRACK_KEEP, so a snap would move the track far more than any animated step. Samples
  // can also span several frames on a loaded runner or cluster when reads catch up, so bound
  // the step itself instead of deriving a rate from the sampling clock.
  const maxStep = Math.max(...deltas);
  assert.ok(maxStep <= MAX_SAMPLE_STEP_PX, `track jumped ${maxStep.toFixed(2)}px in one sample`);
  const intervals = samples.slice(1).map((sample, index) => sample.timestamp - samples[index].timestamp).sort((a, b) => a - b);
  console.log(`[thinking ${theme}/${width}] frames=${samples.length} p50=${intervals[Math.floor(intervals.length * 0.5)].toFixed(1)}ms p95=${intervals[Math.floor(intervals.length * 0.95)].toFixed(1)}ms maxStep=${Math.max(...deltas).toFixed(2)}px`);
  assert.deepEqual(await positions(), initial);
  await capture('text', { animations: 'allow' });

  const wide = (await viewport.boundingBox()).width;
  await call('narrow');
  await page.waitForFunction(previous => document.querySelector('.thinking-live-text').getBoundingClientRect().width < previous, wide);
  assert.deepEqual(await positions(), initial);
  await call('narrow');
  await page.waitForFunction(expected => document.querySelector('.thinking-live-text').getBoundingClientRect().width === expected, wide);

  await call('push', '大量思考内容'.repeat(240));
  await page.waitForFunction(() => {
    const band = document.querySelector('.thinking-indicator-band');
    return getComputedStyle(band).opacity === '1' && getComputedStyle(band, '::after').animationPlayState === 'running';
  });
  assert.equal(await viewport.getAttribute('data-mode'), 'band');
  assert.equal((await track.textContent()).length, 0);
  assert.equal(await track.evaluate(el => getComputedStyle(el).opacity), '0');
  assert.deepEqual(await positions(), initial);
  const bandShape = await page.locator('.thinking-indicator-band').evaluate(el => {
    const css = getComputedStyle(el);
    const sweep = getComputedStyle(el, '::after');
    return { height: el.clientHeight, radius: parseFloat(css.borderRadius), gradient: sweep.backgroundImage, filter: sweep.filter };
  });
  assert.equal(bandShape.height, initial.row.height - 2, 'the sweep fills the row vertically');
  assert.ok(bandShape.radius > 0);
  assert.match(bandShape.gradient, /^linear-gradient\(.+oklab/);
  assert.equal(bandShape.filter, 'none');
  await page.waitForFunction(() => {
    const band = document.querySelector('.thinking-indicator-band');
    const { m41 } = new DOMMatrixReadOnly(getComputedStyle(band, '::after').transform);
    return Math.abs(m41 - band.clientWidth * 0.27) < band.clientWidth * 0.1;
  });
  const sweepDelta = await page.locator('.thinking-indicator-band').evaluate(async el => {
    const x = () => new DOMMatrixReadOnly(getComputedStyle(el, '::after').transform).m41;
    const before = x();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return x() - before;
  });
  assert.ok(sweepDelta > 0, 'the highlight sweeps from left to right');
  await capture('band', { animations: 'allow' });

  const fade = await page.evaluate(() => {
    const layer = document.querySelector('.thinking-indicator-live');
    const badge = document.querySelector('.thinking-indicator-result');
    window.thinkingFixture.finish();
    return new Promise(resolve => {
      const samples = [];
      const until = performance.now() + 750;
      function sample(now) {
        if (!layer.isConnected || now >= until) { resolve(samples); return; }
        samples.push({ text: Number(getComputedStyle(layer).opacity), badge: Number(getComputedStyle(badge).opacity) });
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
  });
  assert.ok(fade.some(({ text }) => text > 0.05 && text < 0.95), 'live layer faded before detaching');
  assert.ok(fade.some(({ badge }) => badge > 0.05 && badge < 0.95), 'badge faded in at the same slot');
  assert.match(await page.locator('.thinking-indicator-badge').textContent(), /^已思考 · \d+\.\ds$/);
  assert.deepEqual(await positions(), initial);
  await capture('finished');

  // 字阶契约（2026-10-31 截图回归）：带工具数的完成徽章与普通徽章必须同字号/同行高。
  // 此前分组摘要行没声明字号，继承正文 15px → 整个徽章大一圈；计数又单独降成 13px。
  const typeScale = () => page.evaluate(() => {
    const read = selector => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const css = getComputedStyle(el);
      return { fontSize: css.fontSize, lineHeight: css.lineHeight, height: el.getBoundingClientRect().height };
    };
    return {
      control: getComputedStyle(document.documentElement).getPropertyValue('--font-control').trim(),
      badge: read('.thinking-indicator-badge'),
      count: read('.tool-call-group-count'),
      row: read('.thinking-indicator')
    };
  });
  const plainScale = await typeScale();
  assert.equal(plainScale.badge.fontSize, plainScale.control, 'the plain badge sits on the control type token');
  await call('startToolGroup');
  await call('startThinkingInGroup');
  await call('push', '确认测试状态');
  await page.waitForFunction(() => document.querySelector('.thinking-live-content')?.textContent === '确认测试状态');
  const count = page.locator('.tool-call-group-details > summary .tool-call-group-count');
  assert.equal(await count.isVisible(), true, 'the count is visible during live thinking');
  assert.equal(await count.textContent(), '1 次工具调用');
  const liveCountBox = await count.boundingBox();
  assert.ok(liveCountBox.x + liveCountBox.width <= (await indicator.boundingBox()).x, 'the ticker has its own space');
  await call('finish');
  await page.locator('.thinking-indicator-live').waitFor({ state: 'detached' });
  const countedScale = await typeScale();
  assert.equal(await count.textContent(), '1 次工具调用');
  assert.deepEqual(await count.boundingBox(), liveCountBox, 'the count stays in place when thinking finishes');
  assert.equal(countedScale.badge.fontSize, plainScale.badge.fontSize, 'the counted badge must not enlarge over the plain badge');
  assert.equal(countedScale.badge.lineHeight, plainScale.badge.lineHeight);
  assert.equal(countedScale.badge.height, plainScale.badge.height, 'the counted badge must not grow taller');
  assert.equal(countedScale.count.fontSize, plainScale.badge.fontSize, 'the tool count shares the row type scale');
  assert.equal(countedScale.row.height, 24, 'the summary row keeps its 24px slot');
  await capture('finished-with-tools');
  await call('restart');
  await page.locator('.tool-call-group-details').waitFor({ state: 'detached' });

  await call('startToolGroup');
  const summary = page.locator('.tool-call-group-details > summary');
  await page.waitForFunction(() => document.querySelector('.tool-call-group-details')?.closest('.turn-fold-item').getBoundingClientRect().height === 24);
  const toolIdle = await positions();
  await call('startThinkingInGroup');
  await indicator.waitFor();
  await call('push', '确认测试状态');
  await page.waitForFunction(() => document.querySelector('.thinking-live-content')?.textContent === '确认测试状态');
  assert.equal((await positions()).after.y, toolIdle.after.y);
  await call('startNextTool');
  await summary.locator('.tool-lite-detail').waitFor();
  assert.equal(await count.textContent(), '2 次工具调用');
  assert.equal(await summary.locator('.tool-lite-detail').textContent(), 'npm test');
  assert.equal((await positions()).after.y, toolIdle.after.y);
  assert.equal((await positions()).group.height, 24);
  if (width === 390) await capture('tool-summary');
  await summary.press('Space');
  const entries = await page.locator('.tool-call-group-list > *').allTextContents();
  assert.equal(entries.length, 3);
  assert.ok(entries[0].includes('git status'));
  assert.equal(entries[1], '进行了一段思考');
  assert.ok(entries[2].includes('npm test'));

  // The count belongs to the completed thought above the live line, even as calls arrive.
  await call('restart');
  await summary.waitFor({ state: 'detached' });
  const initialLine = await viewport.boundingBox();
  await call('startToolGroup', true);
  await call('startThinkingInGroup');
  await call('push', '确认测试状态');
  const heading = page.locator('.thinking-card .thinking-indicator-result');
  const calls = heading.getByRole('button', { name: /次工具调用/ });
  await calls.waitFor();
  await page.waitForFunction(() => document.querySelector('.tool-call-group-details .thinking-live-content')?.textContent === '确认测试状态');
  assert.match(await heading.textContent(), /^1 次工具调用 · 已思考 · \d+\.\ds$/);
  assert.equal(await count.count(), 0);
  const liveLine = await summary.locator('.thinking-live-text').boundingBox();
  assert.equal(liveLine.x, initialLine.x);
  assert.equal(liveLine.width, initialLine.width);
  const badgeBox = await heading.locator('.thinking-indicator-badge').boundingBox();
  const callsBox = await calls.boundingBox();
  assert.equal(callsBox.y, badgeBox.y);
  assert.ok(callsBox.x + callsBox.width <= badgeBox.x);
  if (width === 390) await capture('count-before-thinking');
  await calls.press('Enter');
  assert.equal(await calls.getAttribute('aria-expanded'), 'true');
  await call('startNextTool');
  await summary.locator('.tool-lite-detail').waitFor();
  assert.equal(await calls.textContent(), '2 次工具调用');
  assert.equal(await page.locator('.tool-call-block').count(), 2);
  await summary.press('Space');
  assert.equal(await calls.getAttribute('aria-expanded'), 'false');

  await call('keepHistory', true);
  await call('startToolGroup');
  await page.waitForFunction(() => document.querySelector('.tool-call-group-details') && !document.querySelector('.thinking-indicator'));
  await call('startThinkingInGroup');
  await indicator.waitFor();
  await call('push', '保留原始思考文本');
  await summary.press('Space');
  await page.waitForFunction(() => {
    const body = document.querySelector('.tool-call-group-details .details-anim-body');
    return body && !body.getAnimations().some(animation => animation.playState === 'running');
  });
  const openGroup = await positions();
  await call('finish');
  await page.locator('.thinking-indicator[data-complete]').waitFor();
  assert.deepEqual(await positions(), openGroup);
  await page.locator('.tool-call-group-list .thinking-card > summary').press('Space');
  assert.equal(await page.locator('.tool-call-group-list .thinking-body').textContent(), '保留原始思考文本');

  await call('keepHistory', false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.documentElement.dataset.uiMotion === 'reduced');
  await call('restart');
  await summary.waitFor({ state: 'detached' });
  await track.waitFor({ state: 'attached' });
  const reduced = await positions();
  await call('push', '减少动态效果'.repeat(100));
  assert.equal(await viewport.getAttribute('data-mode'), 'waiting');
  assert.equal(await track.textContent(), '');
  assert.equal(await page.locator('.thinking-indicator-band').evaluate(el => getComputedStyle(el, '::after').animationName), 'none');
  await call('finish');
  await page.locator('.thinking-indicator-live').waitFor({ state: 'detached' });
  assert.deepEqual(await positions(), reduced);
}
