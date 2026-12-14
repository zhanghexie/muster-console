await lift();
await rest(360);
const focus = page.locator('.browser-home:visible .browser-home-columns').last();
await focus.focus();
await record(
  'browser',
  async () => {
    await sleep(470);
    await press('j', 666);
    await press('j', 658);
    await press('k', 711);
    await press('l', 812);
    await press('j', 978);
    const details = page.locator('.browser-home:visible .browser-home-details').last();
    assert.ok((await details.innerText()).includes(t('演出时间表', 'Set times')));
    await press('Enter', 740);
    await page.locator('webview:visible').first().waitFor({ timeout: 3900 });
  },
  6200
);
// Keep the selected folder visible, before opening the page. The actual timestamps vary.
const shelf = path.join(studio, lang + '-browser');
const samples = fs
  .readdirSync(shelf)
  .filter((f) => /^\d+\.png$/.test(f))
  .sort();
const selected = samples.findLast((f) => Number.parseInt(f) <= 2500);
assert.ok(selected && Number.parseInt(selected) > 1450, 'Missing a settled folder selection');
fs.copyFileSync(path.join(shelf, selected), path.join(studio, lang + '-browser-home.png'));
await rest(460);
global.festTab = await page.evaluate(
  async (url) => (await window.api.browser.restore()).tabs.find((t) => t.url.startsWith(url))?.id,
  url
);
assert.ok(festTab);
console.log('Festival tab', festTab);
await see('ready');
