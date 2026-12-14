global.filmRun = true;
await startSet(1620, 900);
await flow();
const buttons = page.locator('.workflow-sidebar-item:not(.workflow-sidebar-run)');
assert.equal(await buttons.count(), 3);
await rest(580);
await native('sequential');
const test = page
  .locator('button.workflow-graph-node')
  .filter({ hasText: t('测试时间冲突', 'Test overlaps') })
  .first();
await record(
  'flowtypes',
  async () => {
    await sleep(680);
    await touch(buttons.nth(1), 210);
    await rest(1140);
    await touch(buttons.nth(2), 200);
    await rest(1140);
    await q('.workflow-definition-settings').waitFor({ timeout: 1600 });
    await touch(test, 300);
    await rest(1130);
  },
  6400
);
await native('config');
await press('Escape', 410);
await rest();
await native('graph');
const history = page.locator('.workflow-sidebar-run').first();
await history.waitFor({ timeout: 2000 });
await record(
  'flowrun',
  async () => {
    await sleep(310);
    await touch(history, 320);
    await rest(590);
    await page.getByTestId('workflow-run-workspace').waitFor({ timeout: 1850 });
    await touch('.workflow-run-workspace .is-report-expanded .workflow-workspace-bottom-header button', 260);
    await rest(875);
    assert.equal(await page.locator('.workflow-run-workspace .is-report-expanded').count(), 0);
    await touch(test, 340);
    await rest(1560);
  },
  5550
);
await native('flowrun');
