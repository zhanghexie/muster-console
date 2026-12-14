await startSet();
await select(0);
const title = t('演出时间对照', 'Compare set times');
const words = {
  title: t('时间对照', 'Set times'),
  adjacent: t('首尾相接', 'Back to back'),
  cross: t('时间重叠', 'Overlap'),
  ok: t('两场都保留，无需提醒。', 'Keep both without a warning.'),
  warn: t('保留两场，提醒观众有 15 分钟重叠。', 'Keep both and flag the 15-minute overlap.'),
};
const html = fs
  .readFileSync(path.join(import.meta.dirname, 'graphic.html'), 'utf8')
  .replace(/{{(\w+)}}/g, (_, key) => words[key]);
let r = 0;
global.demoReply = (p) => {
  if (r++ === 0) return { name: 'host_ui_render', args: { title, html, mode: 'inline' } };
  const o = p.messages.at(-1).content,
    v = JSON.parse(typeof o === 'string' ? o : o[0].text);
  if (!v.result?.markdown) {
    console.log('invalid widget', JSON.stringify(v).slice(0, 180));
    return 'Error';
  }
  return (
    t('切换上方的按钮，就能对比两种情况。', 'Switch between the two schedules to compare them.') +
    '\n\n' +
    v.result.markdown
  );
};
await send(0, t('把演出画到时间轴上，我想对比两种情况。', 'Let me compare both cases on a timeline.'));
await sleep(1400);
await rest();
global.demoReply = () => undefined;
await s();
console.log('iframes', await page.locator('iframe').count());
await probe(
  '.agent-chat-view.is-shown .composer-draft-action,.agent-chat-view.is-shown .msg-favorite-btn',
  5
);
await lift();
const b = frame().locator('#b');
await b.waitFor({ timeout: 4300 });
await record(
  'interactive',
  async () => {
    await sleep(890);
    await b.click();
    await rest(1700);
    assert.equal(await frame().locator('#min').textContent(), '15 min');
  },
  3840
);
await native('interactive');
