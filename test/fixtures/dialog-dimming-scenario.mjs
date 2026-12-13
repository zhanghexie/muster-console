import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'playwright-core/lib/utilsBundle';

export default async function ({ page, capture, assert, theme, width, check }) {
  const assets = fileURLToPath(new URL('../../src/renderer/src/assets/harness-brands/', import.meta.url));
  await page.route('**/assets/harness-brands/*', route =>
    route.fulfill({ path: path.join(assets, path.basename(new URL(route.request().url()).pathname)) }));
  const task = page.locator('.new-task-form');
  const reference = page.locator('.worker-target-dialog');
  // Sample a corner outside the panel and its shadow, including the compositor's actual scrim.
  const background = async () => PNG.sync.read(await page.screenshot({
    clip: { x: 2, y: 2, width: 1, height: 1 }, animations: 'allow'
  })).data[0];
  const settled = async dialog => {
    await page.mouse.move(1, 1);
    await dialog.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(el.parentElement.getAnimations({ subtree: true })
        .filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    });
    assert.equal(await dialog.evaluate(el => getComputedStyle(el.parentElement).backdropFilter), 'none');
    assert.equal(await dialog.evaluate(el => getComputedStyle(el.parentElement).opacity), '1');
  };
  const original = await background();
  await page.locator('.open-task').click();
  const editor = task.getByRole('textbox', { name: '任务' });
  await editor.waitFor();
  await settled(task);
  await capture('task');
  const dimmed = await background();
  assert.ok(dimmed > 0 && dimmed < original * (theme === 'dark' ? 0.46 : 0.76), JSON.stringify({ original, dimmed }));
  const bounds = await task.boundingBox();
  await editor.fill('整理计划 @harness');
  await page.getByRole('option', { name: /harness/i }).click();
  await reference.getByRole('tab', { name: 'Muster Core' }).waitFor();
  await settled(reference);
  await capture('nested');
  assert.ok(Math.abs((await background()) - dimmed) <= 2);
  await page.keyboard.press('Escape');
  await reference.waitFor({ state: 'detached' });
  assert.deepEqual(await task.boundingBox(), bounds);
  assert.match(await editor.innerText(), /整理计划/);
  await editor.fill('@harness');
  await page.getByRole('option', { name: /harness/i }).click();
  await reference.getByRole('button', { name: '插入引用' }).click();
  await reference.waitFor({ state: 'detached' });
  await editor.getByRole('button', { name: /Muster Core/ }).click();
  await reference.getByRole('status').waitFor();
  await settled(reference);
  const validating = await reference.boundingBox();
  await page.evaluate(() => window.__uiFixture.finishValidation());
  await reference.getByRole('tab', { name: 'Muster Core' }).waitFor();
  await reference.getByText('查看调用方法').waitFor();
  assert.deepEqual(await reference.boundingBox(), validating);
  await page.keyboard.press('Escape');
  await reference.waitFor({ state: 'detached' });
  await task.locator('.modal-close').click();
  await task.waitFor({ state: 'detached' });
  await page.locator('.open-reference').click();
  await reference.getByRole('tab', { name: 'Muster Core' }).waitFor();
  await settled(reference);
  await capture('reference');
  assert.ok(Math.abs((await background()) - dimmed) <= 2);
  await check('.worker-target-dialog .model-picker-search', { font: 'OPPO Sans' });
  const tabs = reference.locator('.new-task-surfaces');
  const tabRect = await tabs.boundingBox();
  const searchRect = await reference.locator('.model-picker-search-box').boundingBox();
  assert.equal(tabRect.y, searchRect.y);
  assert.ok(tabRect.x + tabRect.width < searchRect.x);
  const size = await reference.boundingBox();
  const gui = tabs.getByRole('tab', { name: 'GUI' });
  const cli = tabs.getByRole('tab', { name: 'CLI' });
  await cli.click();
  await reference.getByRole('tab', { name: 'Codex CLI' }).waitFor();
  assert.ok(await cli.evaluate(el => el === document.activeElement));
  assert.deepEqual(await reference.boundingBox(), size);
  await cli.press('Home');
  await reference.getByRole('tab', { name: 'Muster Core' }).waitFor();
  assert.ok(await gui.evaluate(el => el === document.activeElement));
  assert.deepEqual(await reference.boundingBox(), size);
  if (width >= 720) {
    const models = reference.locator('[data-picker-column="models"]');
    const heading = models.getByRole('heading', { name: '模型' });
    const head = await heading.boundingBox();
    await models.getByRole('option', { name: '跟随引擎默认' }).press('End');
    await page.waitForFunction(() => document.querySelector('[data-picker-column="models"]').scrollTop > 0);
    assert.deepEqual(await heading.boundingBox(), head);
    await page.keyboard.press('Home');
    assert.ok((await models.locator(':focus').boundingBox()).y >= head.y + head.height);
  }
  await page.mouse.click(4, 4);
  await reference.waitFor({ state: 'detached' });
  assert.equal(await background(), original);
}
