await launchStory('mail9');
global.switchBack = async () => {
  await vote(1);
  await vote(0);
  await rest(620);
  await record(
    'ride',
    async () => {
      await sleep(200);
      await vote(0);
      await rest(415);
      await vote(1);
      await rest(1050);
      await page.mouse.click(80, 384);
      await rest(1600);
      assert.ok((await page.locator('webview').boundingBox()).x > 1200);
      await page.mouse.click(1378, 326);
      await rest(1320);
      assert.ok((await page.locator('webview').boundingBox()).x < 600);
      const state = await page.evaluate(() =>
        document
          .querySelector('webview')
          .executeJavaScript("Array.from(document.querySelectorAll('input')).map(e=>e.checked)")
      );
      assert.deepEqual(state, [true, true, false]);
      console.log('Stars remained selected', state);
    },
    6800
  );
};
await showProject();
