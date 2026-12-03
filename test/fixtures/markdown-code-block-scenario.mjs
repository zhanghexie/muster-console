export default async function ({ page, capture, assert }) {
  const message = page.locator('.chat-msg.is-scheduler-reply');
  const pre = message.locator('.md-code-block pre');
  const code = pre.locator('code');
  const copy = message.getByRole('button', { name: '复制代码' });
  const guiPre = page.locator('[data-fixture-surface="gui"] .md-code-block pre');
  await code.waitFor();
  await code.hover();
  await capture('wrapped-code');
  assert.equal(await message.locator('.chat-text').count(), 1, 'both prose segments and the code share one reply bubble');
  assert.deepEqual(await message.locator('.chat-text p').allTextContents(), ['我先确认一下内容。', '可以直接复制这段内容。']);

  const layout = await pre.evaluate(block => {
    const code = block.querySelector('code');
    const text = code.firstChild;
    const firstLine = document.createRange();
    firstLine.setStart(text, 0);
    firstLine.setEnd(text, text.textContent.indexOf('\n'));
    const rects = Array.from(firstLine.getClientRects());
    const characterLeft = source => {
      const offset = text.textContent.indexOf(source);
      const character = document.createRange();
      character.setStart(text, offset);
      character.setEnd(text, offset + 1);
      return character.getBoundingClientRect().left;
    };
    const copyBounds = block.parentElement.querySelector('button').getBoundingClientRect();
    return {
      visualRows: new Set(rects.map(rect => rect.top)).size,
      indentation: characterLeft('console') - characterLeft('if (ready)'),
      firstRowRight: rects[0].right,
      copyLeft: copyBounds.left,
      clientWidth: block.clientWidth,
      scrollWidth: block.scrollWidth,
      color: getComputedStyle(code).color,
      background: getComputedStyle(block).backgroundColor,
      bubble: getComputedStyle(block.closest('.md-body.chat-text')).backgroundColor
    };
  });
  const gui = await guiPre.evaluate(block => ({
    panel: getComputedStyle(block.closest('main')).backgroundColor,
    background: getComputedStyle(block).backgroundColor,
    color: getComputedStyle(block.querySelector('code')).color,
    scrollsHorizontally: block.scrollWidth > block.clientWidth
  }));
  assert.equal(layout.bubble, gui.panel, 'scheduler replies use the ordinary chat canvas');
  assert.equal(layout.background, gui.background, 'scheduler and ordinary code blocks share their background');
  assert.equal(layout.color, gui.color, 'scheduler and ordinary code blocks share their text color');
  assert.ok(gui.scrollsHorizontally, 'ordinary sessions keep their original code layout');
  assert.ok(layout.visualRows > 1, 'the first source line wraps to multiple visual rows');
  assert.ok(layout.indentation > 0, 'code indentation remains visible');
  assert.ok(layout.scrollWidth <= layout.clientWidth + 1, 'an unbroken identifier stays within the code block');
  assert.ok(layout.firstRowRight < layout.copyLeft, 'the copy action does not cover the code');
  assert.ok(contrast(layout.color, layout.background) >= 4.5, 'code text contrasts with the block surface');

  const source = await code.textContent();
  assert.match(source, /\n\nif \(ready\) \{\n {2}console\.log/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async text => { window.copiedCode = text; } }
    });
  });
  await copy.click();
  await message.getByRole('button', { name: '已复制' }).waitFor();
  assert.equal(await page.evaluate(() => window.copiedCode), source, 'copy keeps the original newlines and indentation');
}

function contrast(foreground, background) {
  const luminance = color => color.match(/\d+/g).slice(0, 3).map(value => Number(value) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const levels = [luminance(foreground), luminance(background)];
  return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}
