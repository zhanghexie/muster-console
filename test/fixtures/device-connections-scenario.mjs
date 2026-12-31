export default async function ({ page, capture, assert, check, locale }) {
  const en = locale === 'en';
  const trigger = page.getByRole('button', { name: en ? 'Execution devices' : '执行设备', exact: true });
  const dialog = page.locator('dialog.ssh-ws-dialog[open]');
  await trigger.click();
  await dialog.locator('.device-switch input:enabled').waitFor();
  const settled = () => dialog.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(el.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations < Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  await settled();
  await check('dialog .device-action > button', { fitX: true, clickable: true, inside: true });
  await check('dialog .device-switch input', { fitX: true, clickable: true, inside: true });
  await capture('actions', { target: 'dialog[open]', expect: { inside: true, fitX: true } });
  const toggle = dialog.getByRole('switch');
  assert.equal(await toggle.isChecked(), false);
  await toggle.focus();
  await page.keyboard.press('Space');
  await dialog.locator('.acc.is-open .device-grant').waitFor();
  await settled();
  const confirm = dialog.locator('.device-grant .btn.primary');
  await confirm.scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => window.__uiFixture.calls.filter(call => call.path === 'sshWorkspace.change').length), 0);
  await capture('confirmation', { target: 'dialog[open]', expect: { inside: true, fitX: true } });
  await dialog.getByRole('button', { name: en ? 'Increase concurrency' : '增加并发数' }).click();
  await confirm.click();
  await dialog.locator('.device-switch input:checked').waitFor();
  await settled();
  assert.equal(await page.evaluate(() => window.__uiFixture.calls.find(call => call.path === 'sshWorkspace.change')?.args[1].limit), 3);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
  if (!en) await capture('settings', { target: '.settings-section', expect: { fitX: true, inside: true } });
}
