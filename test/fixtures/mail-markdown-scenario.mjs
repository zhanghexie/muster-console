export default async function ({ page, capture, assert }) {
  await page.bringToFront();
  const headers = page.locator('[data-mail-letter] summary');
  await headers.first().waitFor();
  assert.equal(await page.locator('.md-body').count(), 0);
  assert.ok(await headers.last().evaluate(el => {
    const peer = el.querySelector('.read-mail-peer');
    return peer.scrollWidth > peer.clientWidth && getComputedStyle(peer).textOverflow === 'ellipsis'
      && el.querySelector('.chat-disclosure-chevron').getBoundingClientRect().right <= innerWidth;
  }), 'the long name truncates without pushing the indicator off screen');
  await page.getByRole('button', { name: '展示信封' }).click();
  await page.waitForFunction(() => document.querySelector('.mail-envelope-scene')?.dataset.phase === 'preview');
  assert.equal(await page.locator('.mail-envelope-scene').textContent(), '设计师→工程师');
  assert.equal(await page.locator('.md-body, .es-letter-slice').count(), 0);
  await capture('markdown-hidden');
  await page.locator('.mail-envelope-scene').waitFor({ state: 'detached' });
  await headers.first().click();
  await headers.last().click();
  assert.equal(await page.locator('.read-mail-letter-body strong').count(), 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.ok(await page.locator('.read-mail-letter').first().evaluate(el => el.getBoundingClientRect().right <= innerWidth), 'mail bubble must stay inside viewport');
  const code = page.locator('.read-mail-letter-body pre').first();
  await code.scrollIntoViewIfNeeded();
  assert.ok(await code.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto'), 'long code scrolls within the bubble');
  assert.ok(await page.locator('.chat-disclosure-scroll').first().evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
  await capture('markdown-expanded');
}
