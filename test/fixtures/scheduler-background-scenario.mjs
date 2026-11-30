export default async function ({ page, capture, assert }) {
  const toolbar = page.locator('.agent-composer-toolbar');
  const composer = page.getByRole('textbox');
  const foregroundStop = toolbar.getByRole('button', { name: '停止', exact: true });
  await foregroundStop.waitFor();
  const stopElement = await foregroundStop.elementHandle();
  const geometry = () => toolbar.evaluate(el => {
    const controls = el.querySelectorAll('.agent-composer-tb-left > *, .agent-composer-tb-right > *, button');
    return [el, ...controls].map(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [node.tagName, x, y, width, height];
    });
  });
  await capture('foreground');
  const before = await geometry();
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:start-background')));
  const backgroundStop = toolbar.getByRole('button', { name: /停止后台处理/ });
  await backgroundStop.waitFor();
  assert.ok(await backgroundStop.evaluate((el, original) => el.isSameNode(original), stopElement));
  assert.match(await backgroundStop.getAttribute('title'), /停止后台处理/);
  const placeholder = await composer.getAttribute('aria-placeholder');
  assert.match(placeholder, /后台/);
  assert.match(placeholder, /排队/);
  assert.equal(await composer.getAttribute('data-placeholder'), placeholder);
  await capture('background');
  assert.deepEqual(await geometry(), before, 'background activity must keep the existing toolbar controls and geometry');
  await backgroundStop.click();
  assert.equal(await toolbar.getByRole('button', { name: '发送' }).count(), 1);
  assert.equal(await page.getByText('两个 Worker 已分别接手。验收时我会核对各自的测试结果。').count(), 1);
}
