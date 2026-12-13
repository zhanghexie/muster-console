export default async function ({ page, capture, assert }) {
  const name = '跨平台发布审查工作流与构建检查';
  const parent = page.getByRole('button', { name: new RegExp(`^${name}`) });
  const toggle = page.locator('.workflow-sidebar-toggle');
  const active = page.locator('[data-workflow-run-id="current"]');
  const previous = page.locator('[data-workflow-run-id="previous"]');
  const iconOpacity = () => toggle.evaluate(async element => {
    const icons = [...element.querySelectorAll('svg')];
    await Promise.all(icons.flatMap(icon => icon.getAnimations().map(animation => animation.finished)));
    return icons.map(icon => Number(getComputedStyle(icon).opacity));
  });

  await active.waitFor();
  assert.equal(await active.getAttribute('aria-current'), 'page');
  await active.evaluate(async element => {
    await Promise.all(element.closest('.acc').getAnimations().map(animation => animation.finished));
  });
  const title = parent.locator('.workflow-sidebar-name');
  await title.hover();
  assert.deepEqual(await iconOpacity(), [1, 0], 'hovering the name leaves the workflow icon visible');
  assert.ok(await active.locator('time').evaluate(element => element.scrollWidth <= element.clientWidth), 'the full timestamp fits the sidebar');
  assert.ok((await active.locator('time').boundingBox()).x > (await title.boundingBox()).x + 5);
  await capture('runs-expanded');

  await toggle.hover();
  assert.deepEqual(await iconOpacity(), [0, 1], 'hovering the icon alone reveals the chevron');
  await toggle.click();
  await active.waitFor({ state: 'detached' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await capture('runs-collapsed');

  await title.hover();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await iconOpacity(), [0, 1], 'keyboard focus also reveals the chevron');
  await page.keyboard.press('Space');
  await previous.waitFor();
}
