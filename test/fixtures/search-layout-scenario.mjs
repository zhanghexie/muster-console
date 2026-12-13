export default async function ({ page, assert, capture }) {
  const panel = page.locator('.git-branch-pop');
  const search = panel.locator('.git-branch-search').first();
  const settled = async () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
  });
  await panel.locator('.git-branch-item').first().waitFor();
  await settled();
  const bounds = await panel.boundingBox();
  for (const query of ['report-41', 'none']) {
    await search.fill(query);
    await settled();
    assert.equal(await panel.locator('.git-branch-item').count(), query === 'none' ? 0 : 1);
    assert.deepEqual(await panel.boundingBox(), bounds);
    if (query === 'report-41') await capture('branch');
  }
  await search.press('Escape');
  const palette = page.locator('.quick-open');
  const input = palette.getByRole('combobox');
  await input.fill('re');
  await palette.getByRole('option').first().waitFor();
  await settled();
  const full = await palette.boundingBox();
  await input.fill('rep');
  await palette.locator('[aria-busy="true"]').waitFor();
  await page.waitForFunction(() => typeof window.__uiFixture.release === 'function');
  assert.deepEqual(await palette.boundingBox(), full);
  assert.equal(await palette.locator('[role="option"]:disabled').count(), 42);
  await capture('pending', { target: '.quick-open' });
  await page.evaluate(() => window.__uiFixture.release());
  await palette.locator('[role="option"]:enabled').first().waitFor();
  assert.deepEqual(await palette.boundingBox(), full);
  await input.fill('none');
  await palette.locator('[aria-busy="false"]').waitFor();
  assert.equal(await palette.getByRole('option').count(), 0);
  assert.deepEqual(await palette.boundingBox(), full);
}
