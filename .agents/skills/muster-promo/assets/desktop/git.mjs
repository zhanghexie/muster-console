await touch(page.getByRole('tab', { name: 'Git', exact: true }).first(), 540);
await touch('.git-repo-tree-leaf', 720);
await touch('.git-change-tree .is-file');
await page.mouse.click(80, 384);
await rest(860);
await select(1);
await rest(760);
if ((await q('.right-tab').boundingBox()).x > 1400) {
  await touch('.chrome-right-toggle');
  await rest(820);
}
await page.mouse.click(1377, 350);
await rest(800);
if ((await page.locator('.git-change-tree:visible').count()) === 0) {
  await touch(page.getByRole('tab', { name: 'Git', exact: true }).first());
  await touch('.git-repo-tree-leaf', 720);
  await touch('.git-change-tree .is-file');
}
await page.mouse.click(80, 384);
await rest(850);
await native('code');
await record(
  'virtual',
  async () => {
    await sleep(390);
    await page.mouse.click(1378, 350);
    await rest(1960);
    await page.mouse.click(80, 384);
    await rest(830);
  },
  4500
);
await rest(490);
