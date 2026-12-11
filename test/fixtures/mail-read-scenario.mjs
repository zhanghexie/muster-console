export default async function ({ page, capture, assert }) {
  const bubbleStyle = el => {
    const css = getComputedStyle(el);
    return { padding: parseFloat(css.paddingLeft), radius: parseFloat(css.borderTopLeftRadius), background: css.backgroundColor };
  };
  await page.locator('[data-mail-read]').first().waitFor();
  await page.locator('[data-mail-read]').getByText('收信结尾：回归检查通过。').waitFor();
  await page.locator('[data-mail-sent]').getByText('信件结尾：验证完成后请回信。').waitFor();
  assert.equal(await page.getByText(/信件节选|已读取正文片段/).count(), 0);
  assert.equal(await page.locator('[data-mail-read]').count(), 2);
  const incoming = page.locator('[data-mail-read]');
  assert.equal(await incoming.locator('.read-mail-letter-heading .chat-msg-avatar img').count(), 2,
    'incoming avatars are inside the letter headings');
  const bubble = await page.locator('[data-mail-read] .chat-text').first().evaluate(bubbleStyle);
  const outgoing = page.locator('[data-mail-sent]');
  const letterGeometry = el => {
    const heading = el.querySelector('.read-mail-letter-heading');
    const icon = heading.firstElementChild.getBoundingClientRect();
    return {
      left: el.querySelector('.read-mail-letter').getBoundingClientRect().left,
      iconLeft: icon.left,
      iconWidth: icon.width,
      labelLeft: heading.querySelector('span').getBoundingClientRect().left
    };
  };
  const sentGeometry = await outgoing.evaluate(letterGeometry);
  for (const letter of await incoming.all()) {
    assert.deepEqual(await letter.evaluate(letterGeometry), sentGeometry, 'sent and received cards align at the left edge');
  }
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
  assert.equal(await page.locator('.read-mail-letter .read-mail-letter-heading').count(), 3);
  assert.match(await page.locator('[data-mail-read]').first().innerText(), /普通信件/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await capture('read-mail-collapsed');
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
  await capture('read-mail-expanded');
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'letters remain visible while closing');
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'reversing mid-transition must not duplicate letters');
  await capture('read-mail-reversed', { animations: 'allow' });
  await toggle.click();
  assert.equal(await page.locator('[data-mail-read]').count(), 2, 'letters remain visible after refolding');
}
