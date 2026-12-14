import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default async function ({ page, capture, assert, check, locale }) {
  const assets = fileURLToPath(new URL('../../src/renderer/src/assets/harness-brands/', import.meta.url));
  await page.route('**/assets/harness-brands/*', route =>
    route.fulfill({ path: path.join(assets, path.basename(new URL(route.request().url()).pathname)) }));
  const trigger = page.locator('.agent-composer-model-trigger');
  const popup = page.locator('.model-picker-popup');
  const column = id => popup.locator('[data-picker-column="' + id + '"]');
  const frame = async () => popup.evaluate(el => {
    function bounds(node) {
      if (!node) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    }
    return [el, el.querySelector('.harness-picker-actions'), ...el.querySelectorAll('[data-picker-column]')].map(bounds);
  });
  await trigger.click();
  await popup.getByRole('radio', { name: 'high' }).waitFor();
  await popup.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await page.mouse.move(4, 4);
  const full = await frame();
  await check('.model-picker-search', { font: 'OPPO Sans' });
  assert.equal(await popup.getByText('ZCode', { exact: true }).count(), 0);
  await popup.evaluate(el => {
    const sample = () => {
      if (!el.isConnected || !el.frames) return;
      const rects = [el, el.querySelector('.harness-picker-actions'), ...el.querySelectorAll('[data-picker-column]')]
        .map(node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        });
      el.frames.push([rects, getComputedStyle(el).opacity]);
      requestAnimationFrame(sample);
    };
    el.frames = [];
    sample();
  });
  assert.ok(await popup.locator('.model-picker-parameter-group h3 span').evaluateAll(labels =>
    labels.length === 2 && labels.every(label => label.scrollWidth <= label.clientWidth)));
  await capture('core');
  await popup.getByRole('tab', { name: 'Claude Code' }).click();
  await popup.getByRole('button', { name: locale === 'en' ? 'Load models' : '读取模型目录' }).waitFor();
  await page.mouse.move(4, 4);
  const missing = await frame();
  await capture('missing');
  await popup.getByRole('button', { name: locale === 'en' ? 'Load models' : '读取模型目录' }).click();
  await popup.locator('.brand-loader').waitFor();
  const pending = await frame();
  await popup.getByRole('option', { name: 'Sonnet' }).waitFor();
  const ready = await frame();
  assert.equal(await popup.getByRole('option', { name: 'Sonnet' }).count(), 1);
  await page.mouse.move(4, 4);
  await popup.getByRole('searchbox').fill('sonnet');
  const searched = await frame();
  await capture('search');
  await popup.getByRole('searchbox').clear();
  await popup.getByRole('tab', { name: 'Muster Core' }).click();
  await popup.getByRole('radio', { name: 'high' }).waitFor();
  assert.deepEqual(await frame(), full);
  const frames = await popup.evaluate(el => {
    const recorded = el.frames;
    delete el.frames;
    return recorded;
  });
  assert.ok(frames.length > 4);
  for (const [bounds, opacity] of frames) {
    assert.deepEqual(bounds, full);
    assert.equal(opacity, '1');
  }
  assert.ok(await column('models').evaluate(el => el.scrollHeight > el.clientHeight));
  assert.deepEqual(missing, full);
  assert.deepEqual(pending, full);
  assert.deepEqual(ready, full);
  assert.deepEqual(searched, full);
  // The staged compact layout keeps its shell while navigating and discovering.
  await page.setViewportSize({ width: 390, height: 520 });
  const stages = popup.locator('.harness-picker-stages');
  await stages.waitFor();
  const compact = await popup.boundingBox();
  const steps = stages.getByRole('button');
  await steps.nth(1).click();
  await column('models').waitFor();
  await steps.nth(2).click();
  await popup.getByRole('radio', { name: 'high' }).waitFor();
  assert.deepEqual(await popup.boundingBox(), compact);
  await capture('compact');
  await steps.first().click();
  await popup.getByRole('tab', { name: 'Claude Code' }).click();
  await popup.locator('.picker-reload').click();
  await popup.locator('.brand-loader').waitFor();
  await check('.harness-picker-actions', { fitX: true, inside: true });
  await popup.locator('.brand-loader').waitFor({ state: 'detached' });
  assert.deepEqual(await popup.boundingBox(), compact);
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
}
