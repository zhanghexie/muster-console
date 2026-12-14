global.q = (s) => page.locator(s).first();
global.touch = async (s, ms = 500) => {
  await (typeof s === 'string' ? q(s) : s).click({ timeout: 2800 });
  await sleep(ms);
};
global.rest = async (ms = 480) => {
  await page.mouse.move(668, 15);
  await sleep(ms);
};
global.see = async (name = 'check') => {
  await rest(380);
  await native(name);
};
global.probe = async (s, n = 26) =>
  console.log(
    await page.locator(s).evaluateAll(
      (els, n) =>
        els
          .filter((x) => x.clientWidth > 0)
          .slice(0, n)
          .map((x) => {
            const r = x.getBoundingClientRect();
            return [
              Math.round(r.x),
              Math.round(r.y),
              String(x.className).slice(0, 49),
              x.ariaLabel || x.title || (x.innerText || '').slice(0, 24),
            ].join(' ');
          })
          .join('\n'),
      n
    )
  );

global.startSet = async (w = 1440, h = 900) => {
  await setup(w, h);
  await page.evaluate(
    (id) =>
      window.api.workspaces
        .update(id, { accent: '#414760', avatar: 'builtin-workspace:music' })
        .then(() => null),
    workspaceId
  );
  await rest();
};
global.printapi = async () => console.log(await page.evaluate(() => Object.keys(window.api).join(',')));
global.s = async () => shot('ui');
global.guard = async () => {
  const names = await page.evaluate(async () =>
    (await window.api.workspaces.list()).workspaces.map((w) => w.name)
  );
  for (const [title] of stories) assert.ok(names.includes(title), 'Workspace missing: ' + title);
};
global.fillOther = async () => {
  await send(3, stories[1][3], stories[1][4]);
  await send(5, stories[2][3], stories[2][4]);
  await select(0);
};
global.firstTask = async () => {
  await send(
    0,
    t('看看音乐节排期还剩哪些边界情况。', 'Which schedule cases still need testing?'),
    stories[0][4]
  );
  await send(
    1,
    t('收藏演出时应该怎么提示冲突？', 'How should we handle conflicting favorites?'),
    t(
      '两场都可以收藏。只在时间重叠时提醒。\n\n| 演出 | 时间 |\n|---|---|\n| Echo Harbor | 15:00 – 16:00 |\n| Velvet Pines | 15:45 – 16:30 |\n\n这两场演出重叠 **15 分钟**。',
      'Keep both favorites. Only show a warning when times overlap.\n\n| Artist | Time |\n|---|---|\n| Echo Harbor | 15:00 – 16:00 |\n| Velvet Pines | 15:45 – 16:30 |\n\nThese two sets overlap by **15 minutes**.'
    )
  );
  await select(1);
};
global.press = async (key, ms = 530) => {
  await page.keyboard.press(key);
  await sleep(ms);
};
global.on = async (i) => {
  await touch(page.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-notify-body').nth(i), 700);
  await rest(180);
};
global.fill = async (editor, str, delay = 38) => {
  await editor.focus();
  for (const p of str.match(/[^]{1,2}/gu)) {
    await page.keyboard.insertText(p);
    await sleep(delay);
  }
};
global.frame = () => page.frameLocator('iframe:visible').first();
global.xtool = async (n) => {
  await page.mouse.click(69, 240 + n * 38);
  await rest(1450);
};
global.enableTools = async () => {
  const ids = ['code-animation', 'rubiks-cube', 'dsh-media-desk'];
  await page.evaluate(
    async ([workspaceId, ids]) => {
      for (const extensionId of ids) {
        if (
          !(await window.api.extensions.snapshot(workspaceId)).listing.global.some(
            (x) => x.id === extensionId
          )
        )
          await window.api.extensionCenter.install('muster/' + extensionId);
        const { sourceRootId, selectionRevision } = await window.api.extensions.snapshot(workspaceId);
        await window.api.extensions.setEnabled({
          workspaceId,
          sourceRootId,
          selectionRevision,
          scope: 'global',
          extensionId,
          enabled: true,
        });
      }
    },
    [workspaceId, ids]
  );
  await sleep(640);
  await touch('.utility-library-toggle');
  await rest();
};
global.bigPanel = async () => {
  const r = await q('.agent-panel-resizer').boundingBox();
  await page.mouse.move(r.x + 7, r.y + 6);
  await page.mouse.down();
  await page.mouse.move(r.x + 246, r.y - 196, { steps: 22 });
  await page.mouse.up();
  await rest(520);
};
global.stack = async () => {
  await startSet();
  await firstTask();
  await fillOther();
  await on(0);
  await select(1);
  await lift();
  await rest(440);
  await record(
    'switch',
    async () => {
      await sleep(340);
      await on(1);
      await sleep(390);
      await on(2);
      await sleep(420);
      await on(0);
      await sleep(290);
      await touch('.agent-notify-chat');
      await rest(650);
    },
    6000
  );
  await bigPanel();
  await import('./dialog.mjs');
  await rest();
  await record(
    'delegate',
    async () => {
      await sleep(120);
      await trigger();
    },
    6500
  );
  assert.equal(await page.locator('.session-item:not(.utility-feature-item)').count(), 4);
  await see('delegated');
  await touch('.agent-panel-side-right');
  await rest(680);
  await native('workers');
};
