await lift();
const b = frame().locator('#failed');
await b.waitFor({ timeout: 3300 });
await native('all');
await record(
  'report',
  async () => {
    await sleep(740);
    await b.click();
    await rest(980);
    assert.ok(await frame().locator('#why').isVisible());
  },
  3840
);
await native('details');
