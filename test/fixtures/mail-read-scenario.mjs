export default async function ({ page, capture, assert }) {
  const bubbleStyle = el => {
    const css = getComputedStyle(el);
    return { padding: parseFloat(css.paddingLeft), radius: parseFloat(css.borderTopLeftRadius), background: css.backgroundColor };
  };
  const incoming = page.locator('[data-mail-read]');
  const outgoing = page.locator('[data-mail-sent]');
  const rows = page.locator('[data-mail-letter] summary');
  const first = incoming.first();
  const second = incoming.last();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await incoming.count(), 2);
  assert.equal(await incoming.locator('summary .chat-msg-avatar img').count(), 2);
  assert.equal(await outgoing.locator('summary .read-mail-letter-mark').count(), 1);
  assert.equal(await page.locator('[data-mail-letter] .md-body, [data-mail-letter] [role="status"], .read-mail-subject').count(), 0);
  assert.ok((await rows.evaluateAll(nodes => nodes.map(node => node.offsetHeight))).every(h => h >= 30 && h <= 44));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await second.locator('summary').hover();
  assert.deepEqual(await page.evaluate(() => window.bodyReads), []);
  await page.mouse.move(2, 2);
  await capture('read-mail-collapsed');

  await second.locator('summary').click();
  const scroll = second.locator('.chat-disclosure-scroll');
  await scroll.getByText('收信结尾：回归检查通过。').waitFor();
  assert.deepEqual(await page.evaluate(() => window.bodyReads), ['m-2']);
  assert.equal(await page.locator('[data-mail-letter] details[open]').count(), 1);
  await page.waitForFunction(() => document.querySelector('.chat-disclosure-scroll')?.dataset.fadeBottom === 'true');
  assert.equal(await scroll.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight), true);
  await page.mouse.move(2, 2);
  await capture('read-mail-one-long');
  await scroll.getByText('这里是实际信件的开头。').click();
  assert.equal(await second.locator('details[open]').count(), 1, 'clicking text cannot collapse the letter');
  await second.locator('summary').focus();
  await page.keyboard.press('Tab');
  assert.ok(await scroll.evaluate(el => document.activeElement === el), 'the overflowing letter is keyboard scrollable');
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('.chat-disclosure-scroll')?.dataset.fadeBottom === 'false');
  assert.equal(await scroll.getAttribute('data-fade-top'), 'true');
  await capture('read-mail-end');
  await page.keyboard.press('Escape');
  await second.locator('.chat-disclosure-scroll').waitFor({ state: 'detached' });
  assert.ok(await second.locator('summary').evaluate(el => document.activeElement === el));

  await first.locator('summary').press('Enter');
  await first.locator('.read-mail-letter-body').waitFor();
  await outgoing.locator('summary').press('Space');
  await outgoing.getByText('信件结尾：验证完成后请回信。').waitFor();
  assert.equal(await page.locator('[data-mail-letter] details[open]').count(), 2);
  assert.equal(await page.getByText(/信件节选|已读取正文片段/).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.bodyReads), ['m-2', 'm-3']);
  assert.equal(await first.locator('.read-mail-subject').innerText(), '首轮检查结果');
  assert.equal(await outgoing.locator('.read-mail-subject').innerText(), '回信：补充验证');
  await page.waitForFunction(() => [...document.querySelectorAll('.read-mail-disclosure .details-anim-body')].every(el =>
    el.classList.contains('is-open') && el.getAnimations().every(animation => animation.playState === 'finished')));
  const bubble = await first.locator('.chat-text').evaluate(bubbleStyle);
  const letterGeometry = el => {
    const heading = el.querySelector('summary');
    const icon = heading.firstElementChild.getBoundingClientRect();
    return {
      left: el.querySelector('.read-mail-letter').getBoundingClientRect().left,
      iconLeft: icon.left,
      iconWidth: icon.width,
      labelLeft: heading.querySelector(':scope > span:not(.chat-msg-avatar)').getBoundingClientRect().left
    };
  };
  const sentGeometry = await outgoing.evaluate(letterGeometry);
  assert.deepEqual(await first.evaluate(letterGeometry), sentGeometry, 'sent and received cards align at the left edge');
  assert.deepEqual(await outgoing.locator('.chat-text').evaluate(bubbleStyle), bubble);
  assert.equal(await outgoing.locator('.chat-msg-avatar').count(), 0);
  assert.equal(await outgoing.locator('time, footer').count(), 0, 'sent letters have no timestamp or footer row');
  assert.ok(await outgoing.evaluate(el => Math.abs(el.getBoundingClientRect().bottom -
    el.querySelector('.read-mail-letter').getBoundingClientRect().bottom) < 1), 'no space is reserved below the letter');
  assert.ok(await outgoing.evaluate(el => Math.abs(el.getBoundingClientRect().left -
    el.querySelector('.chat-text').getBoundingClientRect().left) < 1), 'outgoing bubble meets the left edge');
  assert.ok(bubble.padding > 0, 'quiet parent must not remove incoming mail padding');
  assert.ok(bubble.radius > 0, 'quiet parent must not flatten incoming mail corners');
  assert.notEqual(bubble.background, 'rgba(0, 0, 0, 0)');
  const corners = await page.locator('.read-mail-letter').first().evaluate(el => {
    const css = getComputedStyle(el);
    return [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius];
  });
  assert.equal(corners[0], corners[1]);
  assert.equal(corners[0], corners[3]);
  assert.ok(parseFloat(corners[0]) > 4, 'incoming mail uses the shared large chat corners');
  assert.equal(corners[2], corners[0]);
  const userCorners = await page.locator('.chat-msg.user .chat-text').first().evaluate(el => {
    const css = getComputedStyle(el);
    return [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius];
  });
  assert.deepEqual(userCorners, corners, 'user and mail bubbles share all four large corners');
  assert.equal(await page.locator('.read-mail-letter').count(), 2);
  assert.match(await page.locator('[data-mail-read]').first().innerText(), /普通信件/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await capture('read-mail-compare');
  const toggle = page.locator('button.turn-fold').first();
  await toggle.click();
  await page.locator('[data-mail-read]').first().waitFor();
  await page.locator('.turn-fold-body .tool-call-group').first().waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector('.turn-fold-body');
    return element && element.getAnimations().every(animation => animation.playState === 'finished');
  });
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'expanding must not duplicate letters');
  assert.equal(await outgoing.count(), 1);
  assert.equal(await outgoing.evaluate(el => {
    const replies = [...el.closest('.chat-msg.chat-quiet').querySelectorAll('.chat-text')];
    const before = replies.find(node => node.textContent.includes('正在核对'));
    const after = replies.find(node => node.textContent.includes('回信已提交'));
    return !!before && !!after && !!(before.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      !!(el.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), true, 'outgoing letter is between the replies around the send');
  assert.equal(await page.locator('[data-mail-letter] details[open]').count(), 2, 'tool folding keeps both anchored letters open');
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'letters remain visible while closing');
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'reversing mid-transition must not duplicate letters');
  assert.equal(await rows.count(), 3);
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'letters remain visible after refolding');
}
