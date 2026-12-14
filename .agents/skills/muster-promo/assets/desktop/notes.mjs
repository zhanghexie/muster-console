const inChat = (s) => q('.agent-chat-view.is-shown ' + s);
const diagram = [
  '```mermaid',
  'flowchart LR',
  t(' S[收藏演出] --> Q{时间重叠？}', ' S[Save set] --> Q{Overlap?}'),
  t(' Q -->|是| W[显示分钟数]', ' Q -->|Yes| W[Show minutes]'),
  t(' Q -->|否| K[保留收藏]', ' Q -->|No| K[Save both]'),
  ' W --> K',
  '```',
].join('\n');
await select(1);
await send(1, t('用流程图画出收藏时的判断过程。', 'Diagram the decision when a fan saves a set.'), diagram);
await rest(1170);
await record(
  'diagram',
  async () => {
    const diagram = page.locator('.agent-chat-view.is-shown [class*=mermaid] svg:visible').first();
    if (await diagram.count()) await diagram.hover();
    await sleep(590);
    await rest();
  },
  2450
);
await native('diagram');
await record(
  'bookmark',
  async () => {
    const msg = inChat('.chat-msg.user');
    await msg.hover();
    await sleep(360);
    await msg
      .locator('.msg-favorite-btn')
      .first()
      .evaluate((b) => b.click());
    await sleep(540);
    await msg.click({ button: 'right' });
    await sleep(520);
  },
  2770
);
await s();
await press('Escape');
await send(
  1,
  t('提醒我在手机上验收时间提示。', 'Remind me to check the warning on mobile.'),
  {
    name: 'host_ui_reminders',
    args: { action: 'add', text: t('用手机检查重叠 15 分钟的提示', 'Check the 15-minute warning on mobile') },
  },
  t('已添加提醒。', 'Reminder added.')
);
await rest(420);
await record(
  'reminder',
  async () => {
    await touch(inChat('.session-reminder-trigger'));
    await rest(620);
  },
  2480
);
await native('reminder');
await press('Escape');
await record(
  'queue',
  async () => {
    for (const text of [
      t('核对 16:00 首尾相接的情况。', 'Check adjacent sets at 16:00.'),
      t('再测一次取消收藏。', 'Test removing a favorite, too.'),
    ]) {
      await inChat('.composer-editable').fill(text);
      await sleep(365);
      await touch(inChat('.composer-draft-action'), 500);
    }
    await rest(440);
  },
  3340
);
await native('queue');
