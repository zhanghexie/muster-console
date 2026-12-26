/** Exercise encrypted custom gateway selection and a same-host, different-path conflict. */
export default async function ({ page, capture, assert, check }) {
  const pane = page.locator('.account-sync');
  await pane.getByRole('textbox', { name: /登录邮箱|Email/i }).waitFor();
  await page.evaluate(() => window.__uiFixture.show('ready', true));
  const relay = pane.getByRole('checkbox', { name: 'Team Relay · API Key' });
  await relay.waitFor();
  assert.equal(await relay.isChecked(), false);
  assert.equal(await pane.getByRole('checkbox', { name: 'Local Gateway · API Key' }).count(), 0);
  await pane.getByText('relay.example.test:8443', { exact: true }).waitFor();
  await relay.check();
  assert.equal(await relay.isChecked(), true);
  const right = el => el.evaluate(node => node.getBoundingClientRect().right);
  assert.ok(Math.abs(await right(relay) - await right(pane.getByRole('checkbox', { name: 'DeepSeek · API Key' }))) < 1);
  const fit = { expect: { fitX: true, inside: true } };
  const content = '.account-view .s-sec:has(.account-actions .btn.primary)';
  await check('.account-actions .btn.primary', { fitX: true, clickable: true });
  const english = await page.evaluate(() => navigator.language.startsWith('en'));
  if (english) assert.doesNotMatch(await pane.innerText(), /[\u4e00-\u9fff]/);
  await capture('custom-providers', { ...fit, target: content });
  await pane.locator('.account-actions .btn.primary').click();
  const group = pane.getByRole('group', { name: 'Team Relay' });
  await group.waitFor();
  await pane.locator('.account-view[aria-hidden=true]').waitFor({ state: 'detached' });
  const confirm = pane.locator('.account-actions .btn.primary');
  assert.ok(await confirm.isDisabled());
  assert.equal(await pane.getByRole('group', { name: 'Team Relay' }).count(), 1);
  assert.match(await pane.innerText(), /team\/a\/v1/);
  assert.match(await pane.innerText(), /team\/b\/v1/);
  assert.equal(await group.getByRole('button').count(), 2);
  await group.getByRole('button').first().click();
  assert.equal(await group.getByRole('button').first().getAttribute('aria-pressed'), 'true');
  assert.ok(await confirm.isEnabled());
  await check('.account-actions .btn.primary', { fitX: true, clickable: true });
  if (english) assert.doesNotMatch(await pane.innerText(), /[\u4e00-\u9fff]/);
  await capture('custom-address-choice', fit);
}
