await stack();
await touch('.chrome-settings');
await touch(page.locator('.settings-nav-item').nth(2));
await rest(1380);
await record(
  'harness',
  async () => {
    await sleep(310);
    await page.mouse.click(467, 201);
    await rest(745);
    await page.mouse.move(473, 424);
    await page.mouse.wheel(0, 400);
    await sleep(760);
    await page.mouse.wheel(0, -450);
    await rest(640);
  },
  4200
);
await see('harness');
await touch('.settings-back');
await rest(530);
await record(
  'manual',
  async () => {
    await press('Control+Shift+N');
    const title = q('input:visible[placeholder*="命名"],input:visible[placeholder*="Auto" i]');
    if (await title.isVisible()) await title.fill(t('窄屏验收', 'Mobile review'));
    const ed = page.locator('.composer-editable:visible').last();
    await fill(
      ed,
      t(
        '检查 390 像素宽的演出表。两场重叠时，收藏按钮和时间都要看得清。',
        'Review the schedule at 390 px. Check that the times and both stars remain visible.'
      ),
      zh ? 75 : 36
    );
    await rest(350);
    await page.mouse.click(853, 535);
    await rest(500);
  },
  4800
);
await see('manual');
await press('Escape');
await press('Escape');
