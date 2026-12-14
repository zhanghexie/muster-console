if (await page.locator('.agent-phone-toggle').count()) {
  if (await page.locator('.ap-record,.ap-detail').count()) await touch('.agent-phone-toggle');
  await touch('.agent-panel-side-right');
}
await rest(460);
