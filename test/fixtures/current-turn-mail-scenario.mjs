export default async function ({ page, capture, assert }) {
  const row = page.locator('[data-mid="answer"]');
  await row.locator('[data-mail-read] summary').waitFor();
  for (const selector of ['[data-mid="host"] .chat-msg', '[data-mid="scheduler"] .chat-msg', '[data-mid="agent"] .chat-msg']) {
    const positions = await page.locator(selector).first().evaluate(node => ({
      avatar: node.querySelector('.chat-msg-avatar').getBoundingClientRect().left,
      text: node.querySelector('.host-reminder-label, .chat-text').getBoundingClientRect().left,
      direction: getComputedStyle(node).flexDirection
    }));
    assert.equal(positions.direction, 'row', `${selector} left aligned`);
    assert.ok(positions.avatar < positions.text, `${selector} avatar on the left`);
  }
  const letter = row.locator('[data-mail-read]');
  const reminder = page.locator('[data-mid="host"]');
  assert.equal(await reminder.locator('.chat-text').count(), 0);
  assert.equal(await reminder.locator('summary').textContent(), '提醒');
  assert.equal(await reminder.getByRole('img', { name: '宿主' }).locator('svg').count(), 1);
  assert.ok(await reminder.evaluate(row => {
    const trigger = row.querySelector('summary');
    const rect = trigger.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    return rect.left >= bounds.left && rect.right <= bounds.right;
  }), 'the contained transcript row must not clip the hover background or focus ring');
  assert.equal(await letter.locator('summary > .chat-msg-avatar').count(), 1);
  assert.equal(await letter.locator('summary').textContent(), '宿主 来信');
  const hostMark = letter.locator('summary > [data-avatar-sender="host"] svg');
  assert.ok(await hostMark.evaluate(icon => {
    const rect = icon.getBoundingClientRect();
    return rect.width === 16 && rect.height === 16;
  }));
  assert.equal(await letter.locator('.read-mail-letter').count(), 0);
  await capture('mail-closed');
  await hostMark.click();
  await letter.getByText('编排事件：任务状态已更新。').waitFor();
  await reminder.locator('summary').click();
  await reminder.getByText('邮箱收到一封新信').waitFor();
  assert.equal(await letter.locator('details[open]').count(), 1, 'reminder and mail are independent');
  await page.keyboard.press('Escape');
  await reminder.locator('.chat-text').waitFor({ state: 'detached' });
  assert.equal(await letter.locator('details[open]').count(), 1);
  assert.ok(await letter.evaluate(node => Math.abs(node.getBoundingClientRect().left -
    node.querySelector('.read-mail-letter').getBoundingClientRect().left) < 1));
  assert.equal(await page.locator('[data-mid="user"] .chat-msg').evaluate(node => getComputedStyle(node).flexDirection), 'row-reverse');
  assert.equal(await row.locator('.tool-card').count(), 0);
  assert.equal(await row.locator('[data-mail-read]').count(), 1);
  await capture('folded');
  await row.locator('.turn-fold').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-mid="answer"] .turn-fold-body .tool-call-group').length === 2);
  assert.equal(await row.locator('[data-mail-read]').count(), 1);
  await capture('expanded');
  assert.equal(await letter.locator('details[open]').count(), 1, 'opening the tools keeps the viewed mail open');
  await letter.locator('summary').click();
  await letter.locator('.read-mail-letter').waitFor({ state: 'detached' });
  assert.equal(await row.locator('.turn-fold-body .tool-call-group').count(), 2, 'closing the letter leaves tools open');
}
