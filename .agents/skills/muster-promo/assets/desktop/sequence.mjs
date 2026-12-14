global.focusScene = async () => {
  await app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'));
    w.show();
    w.focus();
    w.webContents.focus();
  });
  await page.bringToFront();
  await sleep(380);
  assert.equal(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('index.html'))
        .isFocused()
    ),
    true
  );
};
global.vote = async (i) => {
  const [x, y] = await page.evaluate(async (i) => {
    const w = document.querySelector('webview');
    const box = w.getBoundingClientRect();
    const pos = await w.executeJavaScript(
      "(()=>{const r=document.querySelectorAll('input')[" +
        i +
        '].getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()'
    );
    return [pos[0] + box.x, pos[1] + box.y];
  }, i);
  await page.mouse.click(x, y);
  await sleep(250);
};
global.launchStory = async (clip) => {
  await focusScene();
  await setup(1440, 900);
  await lift();
  await page.evaluate(async (id) => {
    await window.api.workspaces.update(id, { accent: '#414760', avatar: 'builtin-workspace:music' });
  }, workspaceId);
  await send(
    0,
    t(
      '检查演出表的时间冲突，尤其是首尾相接的两场。',
      'Check the schedule for conflicts. Include back-to-back sets.'
    ),
    t(
      '三组用例里有一组没通过。\n\n| 舞台 | 重叠时长 | 结果 |\n| --- | --- | --- |\n| 主舞台 × 林间 | 15 分钟 | 通过 |\n| 主舞台 × 湖畔 | 0 分钟 | 失败 |\n| 湖畔 × 林间 | 30 分钟 | 通过 |\n\n主舞台的演出结束时，湖畔的演出才开始。它们只是共用了 **16:00** 这个时间点。',
      'One of three cases failed.\n\n| Stages | Overlap | Result |\n| --- | --- | --- |\n| Main × Forest | 15 min | Pass |\n| Main × Lake | 0 min | Fail |\n| Lake × Forest | 30 min | Pass |\n\nThe first set ends at **16:00**. The next one starts at exactly the same time.'
    )
  );
  await send(
    1,
    t(
      '给音乐节排期加个收藏按钮。两场演出时间重叠时提醒我。',
      'Add favorites to the festival schedule. Warn me when two sets overlap.'
    ),
    t(
      '每场演出旁边都有一颗星。点一下收藏，再点一下就取消。\n\n**先试试这两场**\n\n| 乐队 | 舞台 | 时间 |\n| --- | --- | --- |\n| Echo Harbor | 主舞台 | 15:00 – 16:00 |\n| Velvet Pines | 林间 | 15:45 – 16:30 |\n\n这两场有 **15 分钟** 重叠。你希望保留两场，还是只能选一场？',
      'Click the star next to a set to save it. Click again to remove it.\n\n**Try these two sets**\n\n| Artist | Stage | Time |\n| --- | --- | --- |\n| Echo Harbor | Main | 15:00 – 16:00 |\n| Velvet Pines | Forest | 15:45 – 16:30 |\n\nThese sets overlap by **15 minutes**. Can fans save both?'
    )
  );
  await record(
    clip === 'mail9' ? 'split9' : 'split',
    async () => {
      await sleep(230);
      await page.mouse.move(1411, 54);
      await sleep(360);
      await q('.center-pane-layout-action').evaluate((el) => el.click());
      await sleep(740);
      await press('Escape', 360);
      await page.getByTestId('center-pane-handle-0').focus();
      await page.keyboard.press('Control+\\');
      await sleep(560);
      await page
        .locator('.session-item')
        .filter({ hasText: t('收藏演出', 'Saved sets') })
        .first()
        .click();
      await page.mouse.move(710, 14);
      await sleep(680);
      assert.equal(await page.locator('.agent-chat-view.is-shown').count(), 2);
    },
    4700
  );
  await native('tasks');
  await focusScene();
  const a = t('请把失败的用例发给收藏演出会话。', 'Send the failing case to the Saved sets session.');
  const b = t('首尾相接不算冲突', 'Back-to-back sets do not conflict');
  const m = t(
    '| 舞台 | 演出时间 |\n| --- | --- |\n| 主舞台 | 15:00 – 16:00 |\n| 湖畔 | 16:00 – 17:00 |\n\n一场刚结束，下一场才开始。这里的重叠时长是 **0 分钟**。',
    '| Stage | Set time |\n| --- | --- |\n| Main | 15:00 – 16:00 |\n| Lake | 16:00 – 17:00 |\n\nThese sets meet at 16:00. They overlap by **0 minutes**.'
  );
  await record(
    clip,
    async () => {
      actions.push({ name: 'host_mail_read', args: {}, delay: 2270 });
      await page.evaluate(
        ([id, q]) => window.api.agentSession.send(id, q),
        [
          workers[1],
          t('看看测试会话发来的边界用例。', 'Check the test agent’s message for the boundary case.'),
        ]
      );
      await sleep(320);
      await send(
        0,
        a,
        { name: 'host_mail_send', args: { to: workers[1], subject: b, text: m } },
        t('用例已发出。', 'Sent the test case.'),
        t(
          '收到。结束时间等于下一场的开始时间时，不显示提醒。',
          'Got it. If one set ends when the next begins, no warning appears.'
        )
      );
    },
    7700
  );
  await sleep(480);
  assert.equal(actions.length, 0);
  assert.ok((await page.locator('.agent-chat-view.is-shown').last().innerText()).includes(b));
  const letters = page.locator('.agent-chat-view.is-shown [data-mail-letter]');
  assert.ok((await letters.count()) >= 2, 'Need both letters in the chats');
  await native('letters');
  console.log(
    'Mail read',
    'Chinese characters',
    await page.evaluate(() =>
      document.body.innerText
        .match(/[\u4e00-\u9fff]+/g)
        ?.map((x) => x.slice(0, 5))
        .slice(0, 5)
    )
  );
};
global.showProject = async (clip) => {
  await send(
    1,
    t('两场都保留，标出重叠的分钟数。', 'Keep both. Show how many minutes overlap.'),
    t(
      '可以同时收藏两场了。\n\n- **首尾相接**，两颗星都亮起，不提示冲突。\n- **时间重叠**，保留两颗星，显示重叠的分钟数。\n\n试试主舞台的 Echo Harbor 和林间的 Velvet Pines。',
      'You can save both sets now.\n\n- **Back to back** — keep both stars with no warning.\n- **Overlapping** — keep both stars and show the shared minutes.\n\nTry Echo Harbor and Velvet Pines.'
    )
  );
  await page.locator('.app-shell').waitFor();
  const button = page.getByRole('button', { name: zh ? '展开右侧栏' : /expand right|show right/i }).first();
  if (await button.isVisible()) await button.click();
  else {
    console.log(
      await page.evaluate(() =>
        [...document.querySelectorAll('button')]
          .map((x) => x.ariaLabel || x.title)
          .filter((s) => s && /side|expand|right/i.test(s))
      )
    );
    return;
  }
  await sleep(600);
  await page.evaluate(
    async ([workspaceId, sessionId]) =>
      window.api.browser.open({ newTab: true, workspaceId, sessionId }).then(() => null),
    [workspaceId, workers[1]]
  );
  await sleep(800);
  const field = page.locator('.right-browser-address-field input:visible').first();
  await field.fill(url + '/?lang=' + lang);
  await field.press('Enter');
  await page.locator('webview').first().waitFor();
  await sleep(820);
  const closePane = page
    .locator(
      '[aria-label="收起资源面板"],[title="收起资源面板"],[aria-label="Collapse resource panel"],[title="Collapse resource panel"],[aria-label*="Collapse resources" i]'
    )
    .first();
  if (await closePane.isVisible()) await closePane.click();
  await page.mouse.move(710, 14);
  await sleep(820);
  assert.ok((await page.locator('webview').boundingBox()).width >= 920);

  await send(
    1,
    t('边界用例现在都通过了吗？', 'Do the boundary cases pass now?'),
    t(
      '三组用例都通过了。\n\n| 舞台 | 重叠时长 | 结果 |\n| --- | --- | --- |\n| 主舞台 × 湖畔 | 0 分钟 | 无提示 |\n| 主舞台 × 林间 | 15 分钟 | 保留两场 |\n| 湖畔 × 林间 | 30 分钟 | 保留两场 |\n\n可以在右侧预览里逐一试这三组搭配。',
      'All three cases pass.\n\n| Stages | Overlap | Result |\n| --- | --- | --- |\n| Main × Lake | 0 min | No warning |\n| Main × Forest | 15 min | Keep both |\n| Lake × Forest | 30 min | Keep both |\n\nYou can try all three combinations in the preview.'
    )
  );
  await finalStage();
  await switchBack();
};
global.finalStage = async () => {
  await focusScene();
  const a = await page.evaluate(() => document.querySelector('webview').getBoundingClientRect());
  console.log('browser width', a.width);
  const state = async () =>
    await page.evaluate(() =>
      document
        .querySelector('webview')
        .executeJavaScript("Array.from(document.querySelectorAll('input')).map(e=>e.checked)")
    );
  const initial = await state();
  for (let i = 0; i < 3; i++) if (initial[i]) await vote(i);
  await page.mouse.move(700, 13);
  await sleep(390);
  await native('before-stars');

  await vote(0);
  await page.mouse.move(700, 13);
  await sleep(300);
  await native('one-star');
  await vote(1);
  await page.mouse.move(700, 13);
  await sleep(320);
  await native('stars');
  assert.deepEqual(await state(), [true, true, false]);
  const warning = await page.evaluate(() =>
    document.querySelector('webview').executeJavaScript('document.querySelector("output").textContent')
  );
  assert.match(warning, /15/);
};
global.captureMemory = async () => {
  await setup(1510, 832);
  await lift();
  await page.evaluate(async (id) => {
    await window.api.workspaces.update(id, { accent: '#414760', avatar: 'builtin-workspace:music' });
  }, workspaceId);
  const drafts = [
    [
      t(
        '时间冲突按两场演出实际重叠的分钟数计算，首尾相接不算冲突。',
        'Calculate conflicts using the minutes two sets share. Back-to-back sets never conflict.'
      ),
      t('排期校验和重叠测试', 'Schedule validation and overlap tests'),
    ],
    [
      t(
        '遇到时间冲突也保留两场收藏，导出日程时不自动删除任何一场。',
        'Keep both favorites even when times conflict. Never drop either set during calendar export.'
      ),
      t('收藏演出和导出个人日程', 'Saving favorites and exporting personal schedules'),
    ],
  ];
  for (const [summary, condition] of drafts) {
    const result = await page.evaluate(
      async ([id, summary, condition]) => {
        const { disposition } = await window.api.knowledge.create(id, {
          namespace: 'worker',
          draft: { kind: 'stable_constraint', summary, applicability: [condition] },
        });
        return disposition;
      },
      [workspaceId, summary, condition]
    );
    console.log('Demo record', result);
    await sleep(1450);
  }
  await select(1);
  await send(
    1,
    t('导出个人日程时，时间冲突的两场演出怎么处理？', 'How should we export two favorites that overlap?'),
    t(
      '按之前的决定，两场都要保留。\n\n| 乐队 | 时间 | 导出 |\n|---|---|---|\n| Echo Harbor | 15:00 – 16:00 | 保留 |\n| Velvet Pines | 15:45 – 16:30 | 保留 |\n\n这两场重叠 **15 分钟**。如果一场在 16:00 结束，另一场在 16:00 开始，重叠时长就是 **0 分钟**。',
      'Keep both, as we decided earlier.\n\n| Artist | Set time | Export |\n|---|---|---|\n| Echo Harbor | 15:00 – 16:00 | Keep |\n| Velvet Pines | 15:45 – 16:30 | Keep |\n\nThese two sets share **15 minutes**. When one ends at 16:00 and the other starts at 16:00, the overlap is **0 minutes**.'
    )
  );
  const open = async () => {
    await page.locator('.utility-feature-item').nth(2).click();
    await page.mouse.move(680, 16);
    await sleep(950);
    await page.locator('#knowledge-tab-entries').click();
    await sleep(480);
    const query = page.locator('#knowledge-panel-entries .knowledge-toolbar input');
    await query.fill(t('冲突', 'conflict'));
    await query.press('Tab');
    await page.mouse.move(680, 16);
    await sleep(620);
    assert.ok((await page.locator('#knowledge-panel-entries .knowledge-card').count()) >= 2);
    await sleep(300);
  };
  await page.getByTestId('center-pane-handle-0').focus();
  await page.keyboard.press('Control+\\');
  await sleep(520);
  await record(
    'memory',
    async () => {
      await open();
    },
    4300
  );
  await see('recall');
};
