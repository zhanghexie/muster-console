global.pickExpert = async () => {
  await lift();
  await page.mouse.move(700, 15);
  await sleep(620);

  await page.locator('[data-stage-panel=main] .expert-friends-trigger').click();
  await sleep(710);
  const row = page
    .locator('.expert-friends-row')
    .filter({ hasText: t('交互设计', 'Interaction design') })
    .first();
  await row.locator('.expert-friends-pin').click();
  await sleep(485);
  await row.locator('.expert-friends-open').click();
  await page.mouse.move(700, 14);
  await sleep(950);
};
global.toBoard = async () => {
  await page.keyboard.press('Escape');
  await sleep(490);
  if (await page.locator('.scheduler-overview-modes').count()) await page.keyboard.press('Control+Shift+O');
  await sleep(730);
  await board();
};
