await touch('.agent-notify-chat');
await rest();
const create = async (title) =>
  page.evaluate(
    async ([workspaceId, title]) =>
      (
        await window.api.agentApps.call(workspaceId, {
          appId: 'tasks',
          commandId: 'create',
          params: { values: { title } },
        })
      ).record.id,
    [workspaceId, title]
  );
const titles = [
  t('核对三座舞台的演出时间', 'Verify the three stages'),
  t('测试首尾相接的两场演出', 'Test back-to-back sets'),
  t('在手机上确认收藏提示', 'Verify favorites on mobile'),
];
for (const entry of titles.slice(0, 2)) await create(entry);
await page.evaluate(([id, text]) => window.api.chat.send(text, id), [workspaceId, todoText]);
await create(titles[2]);
await rest(1150);
await lift();
await record(
  'todo',
  async () => {
    await touch('.agent-phone-toggle', 740);
    const tile = page
      .locator('[class*=phone] button:visible')
      .filter({ hasText: /待办|Tasks|To-do|Todo/i })
      .first();
    if (await tile.count()) await touch(tile, 680);
    else {
      const pos = await q('.agent-phone-toggle').boundingBox();
      await page.mouse.click(pos.x - 250, 400);
      await sleep(720);
    }
    await touch('.ap-record', 820);
    const choices = page.locator('[class*=phone] button:visible');
    const complete = choices.filter({ hasText: /^完成$|^Complete$|^Done$|^Mark complete$/i }).first();
    if (await complete.count()) await touch(complete, 560);
    else {
      await probe('[class*=phone] button', 10);
      throw Error('Missing complete action');
    }
    await rest(220);
  },
  5550
);
await see('todo');
