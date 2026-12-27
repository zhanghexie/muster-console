export default async function ({ page, capture, assert, check }) {
  const pane = page.locator('.account-sync');
  const change = async state => page.evaluate(state => window.__uiFixture.show(state), state);
  const fit = { expect: { fitX: true, inside: true } };
  const accountButton = name => pane.getByRole('button', { name });
  const fade = async () => {
    await pane.locator('.acc[aria-hidden=true] input').first().waitFor({ state: 'detached' });
    await pane.evaluate(async root => {
      await Promise.all(root.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {})));
    });
  };
  const submit = pane.locator('button[type=submit]');
  const current = pane.locator('input[autocomplete=current-password]');
  const password = pane.locator('input[autocomplete=new-password]');
  await current.waitFor();
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await pane.locator('input[autocomplete=one-time-code]').count(), 0);
  await pane.locator('input[type=email]').fill('demo@example.test');
  await page.keyboard.press('Tab');
  assert.ok(await current.evaluate(el => el === document.activeElement));
  await current.fill('mock passphrase for a new computer');
  assert.equal(await submit.isEnabled(), true);
  await capture('login', fit);
  await accountButton(/^(注册|Register)$/).click();
  await password.first().waitFor();
  await fade();
  assert.equal(await password.first().inputValue(), '');
  const send = pane.locator('.account-line .btn');
  await send.click();
  await pane.locator('.account-banner[role=status]').waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.match(await send.innerText(), /\d+/);
  await pane.locator('input[autocomplete=one-time-code]').fill('12345678');
  await password.first().fill('mock only correct horse');
  assert.equal(await submit.isDisabled(), true);
  await password.last().fill('mock only correct horse');
  assert.equal(await submit.isEnabled(), true);
  await capture('register', fit);
  await accountButton(/^(登录|Sign in)$/).click();
  await current.waitFor();
  await fade();
  assert.equal(await current.inputValue(), '');
  await accountButton(/^(忘记密码|Forgot password)$/).click();
  await pane.locator('.account-confirm input').waitFor();
  await fade();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await submit.isDisabled(), true);
  const aligned = await pane.locator('.account-confirm').evaluate(node => {
    const center = el => { const r = el.getBoundingClientRect(); return r.y + r.height / 2; };
    return Math.abs(center(node) - center(node.querySelector('input'))) < 1;
  });
  assert.ok(aligned, 'The confirmation control should stay beside its label');
  await capture('reset', fit);
  await change('ready');
  const key = page.getByRole('checkbox', { name: 'DeepSeek · API Key' });
  await key.waitFor();
  assert.equal(await key.isChecked(), false);
  await key.check();
  assert.equal(await key.isChecked(), true);
  const right = control => control.evaluate(el => el.getBoundingClientRect().right);
  assert.ok(Math.abs(await right(key) - await right(page.getByRole('checkbox', { name: 'OpenAI · API Key' }))) < 1);
  await check('.account-actions .btn.primary', { fitX: true, clickable: true });
  if (await page.evaluate(() => navigator.language.startsWith('en'))) assert.doesNotMatch(await pane.innerText(), /[\u4e00-\u9fff]/);
  await capture('providers', fit);
  const modify = accountButton(/^(修改密码|Change password)$/);
  await modify.click();
  await password.first().waitFor();
  await fade();
  assert.equal(await password.first().inputValue(), '');
  // Opening the change form extends beyond one viewport. Scroll the actual settings
  // panel and check the entire section and its bottom control, including on a narrow display.
  const changeSection = '.account-view .s-sec:has(input[autocomplete=new-password])';
  await pane.locator(changeSection).evaluate(node => node.scrollIntoView({ block: 'end', behavior: 'instant' }));
  await check(changeSection + ' .account-actions .btn', { fitX: true, inside: true });
  await capture('change-password', { ...fit, target: changeSection });
  await modify.click();
  await fade();
  await page.locator('.account-actions .btn.primary').click();
  await pane.locator('.account-view:not([aria-hidden=true]) .account-actions .btn.primary').waitFor();
  await page.locator('.account-view[aria-hidden=true]').waitFor({ state: 'detached' });
  const confirm = page.locator('.account-actions .btn.primary');
  assert.equal(await page.locator('.account-code, .account-confirm input').count(), 0);
  assert.ok(await confirm.isEnabled());
  assert.equal(await page.evaluate(() => window.__uiFixture.calls.at(-1)), 'preview');
  await capture('preview', fit);
}
