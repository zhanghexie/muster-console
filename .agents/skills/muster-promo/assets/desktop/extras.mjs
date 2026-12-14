await enableTools();
await lift();
const noChat = async () => {
  const btn = page.locator('.extension-surface .ui-btn:visible').first();
  if ((await btn.count()) && /关闭 AI|close AI|hide AI/i.test(await btn.innerText())) await touch(btn);
  await rest(410);
};
await xtool(0);
await noChat();
const day = frame();
const input = day.locator('input:visible').first();
for (const text of [
  t('核对音乐节三座舞台的演出时间', 'Verify all three stages'),
  t('收藏时间冲突提示 · 手机验收', 'Test overlap warnings on mobile'),
]) {
  await input.fill(text);
  await day
    .locator('button')
    .filter({ hasText: /添加|^Add$/i })
    .first()
    .click();
  await sleep(430);
}
await see('daily');
await record(
  'daily',
  async () => {
    await input.fill(t('检查东门的无障碍路线', 'Check access from East Gate'));
    await sleep(420);
    await day
      .locator('button')
      .filter({ hasText: /添加|^Add$/i })
      .first()
      .click();
    await rest(520);
  },
  2400
);
await xtool(1);
await noChat();
await see('animation');
await record(
  'animation',
  async () => {
    await page.mouse.move(583, 527);
    await sleep(220);
    await page.mouse.wheel(0, 285);
    await sleep(855);
    await page.mouse.wheel(0, -285);
    await rest(250);
  },
  2450
);
await xtool(2);
await noChat();
await see('cube');
await record(
  'cube',
  async () => {
    await frame()
      .locator('button')
      .filter({ hasText: /打乱|Scramble|Shuffle/i })
      .first()
      .click();
    await rest(1850);
  },
  3100
);
await xtool(3);
await rest(500);
await see('media');
await record(
  'media',
  async () => {
    await frame()
      .locator('button')
      .filter({ hasText: /^排期$|^Schedule$/i })
      .first()
      .click();
    await rest(710);
    await frame()
      .locator('button')
      .filter({ hasText: /^灵感$|^Ideas$|^Inspiration$/i })
      .first()
      .click();
    await rest(500);
  },
  2730
);

await touch('.utility-library-toggle');
