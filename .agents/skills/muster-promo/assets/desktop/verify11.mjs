await lift();
await rest(400);
const instructions = t(
  '试着收藏前两场，确认冲突提示是否正确。',
  'Save the first two sets and check the overlap warning.'
);
const pass = t(
  '**验收通过**\n\n两场演出都已收藏。页面提示重叠 **15 分钟**，与演出时间一致。',
  '**Check passed**\n\nBoth stars are on. The page shows a **15-minute overlap**, just as expected.'
);
const task = (action, params, delay) => ({
  name: 'host_browser_run',
  args: { action, params: { tabId: festTab, ...params } },
  delay,
});
const state = async () =>
  await page.evaluate(() =>
    document
      .querySelector('webview')
      .executeJavaScript(
        "({saved:Array.from(document.querySelectorAll('input')).map(e=>e.checked),message:document.querySelector('output').textContent})"
      )
  );
assert.deepEqual((await state()).saved, [false, false, false]);
let i = 0,
  good = false;
const getSave = (k) => 'input[aria-label="' + t('收藏 ', 'Save ') + k + '"]';
global.demoReply = (p) => {
  const last = p.messages.at(-1),
    body = JSON.stringify(last.content);
  const item = i++;
  console.log('browser step', item, new Date().toISOString().slice(11, 23), last.role, body.slice(0, 154));
  if (item && last.role === 'tool' && !body.includes('false,"error') && !body.includes('error\\":')) {
    if (item === 1 && body.includes('Echo Harbor'))
      return task('click', { target: getSave('Echo Harbor') }, 620);
    if (item === 2) return task('click', { target: getSave('Velvet Pines') }, 910);
    if (item === 3) return task('snapshot', {}, 505);
    if (item === 4 && body.includes(t('重叠 15 分钟', 'overlap by 15 minutes'))) {
      good = true;
      return { lines: pass.match(/[^]{1,5}/gu), pace: zh ? 75 : 46, delay: 180 };
    }
  } else if (!item) return task('snapshot', {}, 420);
  console.log('not verified', body.slice(-320));
  return t('请检查验收数据。', 'Review required.');
};
await record(
  'agent-browser',
  async () => {
    await sleep(340);
    assert.ok(
      await page.evaluate(
        async ([id, text]) => (await window.api.agentSession.send(id, text)).ok,
        [workers[1], instructions]
      )
    );
  },
  8200
);
console.log(await state(), i);
assert.equal(good, true);
assert.deepEqual((await state()).saved, [true, true, false]);
assert.match((await state()).message, /15/);
await q('.agent-chat-view.is-shown')
  .getByText(t('验收通过', 'Check passed'), { exact: true })
  .waitFor({ timeout: 4800 });
await see('agent-browser');
