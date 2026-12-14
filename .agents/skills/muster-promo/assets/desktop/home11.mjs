await startSet();
await import('./shelf.mjs');
await page.evaluate(async ([id, other]) => {
  await window.api.workspaces.switch(other);
  await window.api.workspaceFile.patch(
    { focusMode: true, focusRatio: 0.365, hVirtualScreen: false, sideToolsTab: 'browser' },
    id
  );
  await window.api.workspaces.switch(id);
}, works);
await rest(1080);
await firstTask();
const collapse = page.locator('.chrome-sessions-toggle.is-open');
if (await collapse.count()) await touch(collapse);
if (!(await page.locator('.chrome-right-toggle.is-open').count())) await touch('.chrome-right-toggle');
const sideBar = page
  .locator(
    '[aria-label="收起资源面板"],[title="收起资源面板"],[aria-label="Collapse resource panel"],[title="Collapse resource panel"],[aria-label*="Collapse resources" i]'
  )
  .first();
if (await sideBar.isVisible()) await touch(sideBar);
if (!(await page.locator('.main-view.is-focus').count())) {
  await q('.split-expand-btn').focus();
  await press('Enter', 300);
  await press('End', 120);
  await press('Enter');
}
await page.evaluate(async (id) => {
  await window.api.workspaceFile.patch({ focusMode: true, focusRatio: 0.365, hVirtualScreen: false }, id);
  await window.api.workspaces.switch(id);
}, workspaceId);
await rest(970);
await probe('.pane-split-hit,.right-tab,.browser-home-columns,.browser-home-current button', 12);
if (!(await page.locator('.browser-home:visible').count())) {
  await page.evaluate(
    async ([workspaceId, sessionId]) => window.api.browser.open({ newTab: true, workspaceId, sessionId }),
    [workspaceId, workers[1]]
  );
  await rest(730);
}
await shelfStart();
await see('dir');
