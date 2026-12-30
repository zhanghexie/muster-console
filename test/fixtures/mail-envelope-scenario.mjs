export default async function ({ page, capture, assert }) {
  await page.bringToFront();
  const phase = name => page.waitForFunction(name => document.querySelector('.mail-envelope-scene')?.dataset.phase === name, name);
  const reset = async () => {
    await page.evaluate(() => window.mailFixture.reset());
    await page.waitForFunction(() => !document.querySelector('.mail-envelope-scene'));
  };
  const pose = async progress => {
    await page.waitForFunction(progress => {
      const el = document.querySelector('.mail-envelope-scene');
      if (!el || el.dataset.phase !== 'motion') return false;
      const value = Number(el.dataset.progress);
      return el.dataset.direction === 'send' ? value >= progress : value <= progress;
    }, progress);
    await page.evaluate(() => window.mailFixture.freeze());
    return page.evaluate(() => {
      const matrix = selector => {
        const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(selector)).transform);
        return { x: m.m41, y: m.m42, vertical: m.m22, a: m.m11, b: m.m12 };
      };
      return { lid: matrix('.es-lid-pivot'), flight: matrix('.es-flight'),
        font: getComputedStyle(document.querySelector('.mail-letter-route')).fontSize,
        overflow: document.documentElement.scrollWidth > innerWidth };
    });
  };
  const checkEnvelope = async () => {
    const scene = page.locator('.mail-envelope-scene');
    assert.equal(await scene.textContent(), '像素 · 界面设计→罗盘 · 交互核对', 'only participants and direction are visible');
    assert.equal(await scene.locator('.es-sheet-depth,.md-body,input,button').count(), 0);
    assert.equal(await scene.locator('.es-flight').count(), 3);
    assert.equal(await scene.getAttribute('data-count'), '3');
  };
  await page.getByRole('button', { name: '寄三封信' }).click(); await phase('preview');
  await page.waitForTimeout(330);
  await checkEnvelope();
  const stationery = await page.locator('.mail-letter-route').evaluate(el => {
    const pocket = el.parentElement.getBoundingClientRect(), label = el.getBoundingClientRect();
    return {
      seam: getComputedStyle(document.querySelector('.es-pocket-surface'), '::before').backgroundImage,
      decoration: getComputedStyle(document.querySelector('.es-pocket-surface'), '::after').content,
      inside: pocket.left < label.left && pocket.right > label.right && label.bottom < pocket.bottom,
      fits: [...el.children].every(node => node.scrollWidth <= node.clientWidth)
    };
  });
  assert.ok(stationery.inside && stationery.fits, 'the address fits on the envelope');
  assert.ok(stationery.seam.includes('svg'), 'fold seams remain part of the envelope surface');
  assert.equal(stationery.decoration, 'none', 'the envelope has no extra decoration');
  await capture('send-envelopes', { animations: 'allow' });
  const sent = await pose(.55);
  assert.equal(sent.flight.x, 0); assert.equal(sent.flight.b, 0); assert.equal(sent.flight.a, 1);
  assert.ok(sent.flight.y < 0);
  assert.equal(sent.font, '13px'); assert.equal(sent.overflow, false);
  await checkEnvelope();
  await capture('send-in-flight', { animations: 'allow' });
  await reset();
  await page.evaluate(() => window.mailFixture.hold());
  await page.getByRole('button', { name: '寄三封信' }).click();
  await page.waitForFunction(() => window.mailFixture.waiting());
  assert.equal(await page.locator('.es-flight').first().evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42), 0,
    'the native flight track stays at zero until the write is acknowledged');
  await checkEnvelope();
  await capture('send-awaiting-commit', { animations: 'allow' });
  await page.evaluate(() => window.mailFixture.release());
  await page.waitForFunction(() => {
    const el = document.querySelector('.es-flight');
    return el && new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 < -1;
  });
  await reset();
  await page.getByRole('button', { name: '查看收件方' }).click();
  await page.getByRole('button', { name: '寄三封信' }).click();
  const arrival = await pose(.64);
  assert.ok(arrival.flight.y < 0); assert.equal(arrival.flight.x, 0); await checkEnvelope();
  await capture('receive-envelope-arriving', { animations: 'allow' });
  await reset();
  await page.getByRole('button', { name: '寄三封信' }).click();
  const landed = await pose(.3);
  assert.equal(landed.flight.y, 0);
  assert.ok(landed.lid.vertical < -.99, 'the received envelope opens its flap');
  assert.ok(arrival.lid.vertical > 0, 'the flying envelope starts with the flap closed');
  await checkEnvelope();
  await capture('receive-lid-open', { animations: 'allow' });
  await reset();
  await page.getByRole('button', { name: '寄三封信' }).click(); await phase('preview');
  await checkEnvelope();
  await capture('receive-envelope', { animations: 'allow' });
  await page.waitForTimeout(1200); assert.equal(await page.locator('.mail-envelope-scene').getAttribute('data-phase'), 'preview');
  await page.waitForFunction(() => !document.querySelector('.mail-envelope-scene'));
  await page.getByRole('button', { name: '切换前台' }).click(); await page.getByRole('button', { name: '寄三封信' }).click();
  await page.getByRole('button', { name: '切换前台' }).click(); assert.equal(await page.locator('.mail-envelope-scene').count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '查看发送方' }).click(); await page.getByRole('button', { name: '寄三封信' }).click();
  await phase('preview'); await checkEnvelope(); await capture('reduced-motion-static', { animations: 'allow' });
  await page.waitForFunction(() => !document.querySelector('.mail-envelope-scene'));
}
