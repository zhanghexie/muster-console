export default async function ({ page, capture, assert, check, locale }) {
  const mail = page.locator('[data-case="mailbox"] .chat-msg');
  const events = page.locator('[data-case="events"] .chat-msg');
  const first = mail.locator('summary');
  const second = events.locator('summary');
  const body = '.chat-disclosure-scroll';
  await first.waitFor();
  const hostName = locale === 'en' ? 'Host' : '宿主';
  assert.equal(await first.locator('.host-reminder-label').innerText(), locale === 'en' ? 'Mail reminder' : '收信提醒');
  assert.equal(await second.locator('.host-reminder-label').innerText(), locale === 'en' ? 'Orchestration events' : '编排事件');
  assert.equal(await page.locator('.is-host .chat-text').count(), 0);
  assert.equal(await page.locator('.is-host [data-mail-letter]').count(), 0);
  for (const row of [first, second]) {
    assert.ok(await row.evaluate(el => el.clientHeight >= 30 && el.clientHeight <= 44));
    const avatar = row.getByRole('img', { name: hostName, exact: true });
    assert.equal(await avatar.getAttribute('data-avatar-sender'), 'host');
    assert.equal(await avatar.textContent(), '');
    assert.ok(await avatar.evaluate(el => {
      const box = el.getBoundingClientRect();
      const icon = el.querySelector('svg')?.getBoundingClientRect();
      return icon && box.width === 28 && box.height === 28 && icon.width === 16 && icon.height === 16
        && icon.x - box.x === 6 && icon.y - box.y === 6;
    }), '宿主头像图标应在原有头像位内居中');
    // A negative summary inset must not shrink-wrap the label into an ellipsis.
    for (const selector of ['.chat-msg-avatar', '.host-reminder-label']) {
      assert.ok(await row.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector);
    }
  }
  await check('[data-case="mailbox"] summary', { inside: true, fitX: true, clickable: true, font: 'OPPO Sans' });
  await check('[data-case="events"] summary', { inside: true, fitX: true, clickable: true });
  await capture('reminders-closed');
  await first.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-case=mailbox] .chat-hoverbar')).opacity === '1');
  assert.equal(await mail.locator(body).count(), 0);
  await check('[data-case="mailbox"] .chat-hoverbar-btn', { clickable: true, avoid: '[data-case="mailbox"] summary' });
  await first.locator('.chat-msg-avatar svg').click();
  await mail.locator(body).waitFor();
  assert.ok((await mail.locator(body).textContent()).startsWith('【宿主收信提醒】邮箱收到 12 封新信。'));
  assert.equal(await events.locator(body).count(), 0);
  assert.equal(await mail.locator('h1,h2,h3,h4,h5,h6, .md-body, a').count(), 0);
  const metrics = await page.evaluate(() => {
    const font = s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize);
    return { host: font('[data-case=mailbox] .chat-text'), normal: font('[data-case=normal] .chat-text') };
  });
  assert.ok(metrics.host <= metrics.normal, '收信提醒不能放大为标题');
  await page.mouse.move(2, 2);
  await capture('mail-reminder-open');
  await second.focus();
  await page.keyboard.press('Enter');
  const scroll = events.locator(body);
  await scroll.waitFor();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-case=events] .details-anim-body')).opacity === '1');
  await page.waitForFunction(() => document.querySelector('[data-case=events] .chat-disclosure-scroll')?.dataset.fadeBottom === 'true');
  assert.equal(await page.locator('.host-reminder[open]').count(), 2);
  assert.ok(await scroll.evaluate(el => el.clientHeight <= 168 && el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await check('[data-case="events"] .chat-disclosure-body', {
    inside: true, fitX: true, styles: { fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap' }
  });
  await page.keyboard.press('Tab');
  assert.ok(await scroll.evaluate(el => el === document.activeElement));
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('[data-case=events] .chat-disclosure-scroll')?.dataset.fadeBottom === 'false');
  assert.equal(await scroll.getAttribute('data-fade-top'), 'true');
  await capture('events-scrolled', { target: '[data-case="events"] .chat-msg' });
  await page.keyboard.press('Escape');
  await scroll.waitFor({ state: 'detached' });
  assert.ok(await second.evaluate(el => el === document.activeElement));
  assert.equal(await mail.locator('.host-reminder[open]').count(), 1);
  await page.keyboard.press('Space');
  await scroll.waitFor();
  await second.click();
  await second.click();
  await page.waitForFunction(() => document.querySelector('[data-case=events] .details-anim-body')?.dataset.mpStage === 'in');
  await second.click();
  await scroll.waitFor({ state: 'detached' });
  await first.click();
  await mail.locator(body).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.is-host .chat-text').count(), 0);
}
