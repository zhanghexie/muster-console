// Use real keyboard events, a pointer drag and mixed-script wrapping without writing to a workspace.
export default async function ({ page, assert, check, capture, motion, locale }) {
  const field = page.getByRole('textbox');
  await field.click();
  const selector = '[contenteditable="true"][role="textbox"]';
  await check(selector, { clickable: true, focused: true, inside: true });
  const first = await motion('first-key', '.chat-input-shell', () => field.press('a'), {
    continuous: true,
    tailFrames: 8
  });
  assert.ok(first.inputs.some((i) => i.type === 'keydown'));
  assert.equal(await field.textContent(), 'a');
  await field.press('ControlOrMeta+z');
  assert.equal(await field.textContent(), '');
  await field.press('ControlOrMeta+Shift+z');
  assert.equal(await field.textContent(), 'a');
  await field.pressSequentially('bcdefghij');
  const points = await field.evaluate((el) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    const point = (i) => {
      const range = document.createRange();
      range.setStart(text, i);
      range.collapse(true);
      const r = range.getBoundingClientRect();
      return { x: r.x, y: r.y + r.height / 2 };
    };
    return [point(1), point(6)];
  });
  const [a, b] = points;
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  try {
    await page.mouse.move(b.x, b.y, { steps: 8 });
  } finally {
    await page.mouse.up();
  }
  assert.equal(await page.evaluate(() => getSelection().toString()), 'bcdef');
  await capture('selected', { expect: { inside: true, fitX: true } });
  await field.press('End');
  await field.press('Shift+Enter');
  await field.pressSequentially(
    (locale === 'en' ? 'Long wrapping line 输入框 ' : '中英文混排 long line ').repeat(4)
  );
  await check(selector, { fitX: true, focused: true });
  await capture('wrapped', { expect: { fitX: true, inside: true } });
}
