global.lift = async () => {
  await app.evaluate(({ BrowserWindow, app }) => {
    const a = BrowserWindow.getAllWindows();
    const w = a.find((x) => x.webContents.getURL().includes('index.html')),
      s = a.find((x) => x.webContents.getURL().startsWith('data:'));
    app.focus({ steal: true });
    s.moveTop();
    w.moveTop();
    w.focus();
    w.webContents.focus();
  });
  await sleep(480);
};
global.experts = async () => {
  let people = [];
  for (const entry of [
    [t('交互设计', 'Interaction design'), 'pixel'],
    [t('质量保障', 'Quality assurance'), 'bubble'],
    [t('数据分析', 'Data analysis'), 'atlas'],
  ]) {
    people.push(
      await page.evaluate(
        ([id, [name, avatarId]]) => window.api.expertFriends.create(id, { name, avatarId }),
        [works[0], entry]
      )
    );
  }
  const id = people[0].id;
  actions.push(
    t(
      '**不要让两颗星互相排斥。**\n\n1. 保留两场，告诉观众有几分钟重叠。\n2. 在演出表底部显示提示，保留当前位置。\n3. 只要取消其中一颗星，就收起提示。\n\n如果下一场恰好在上一场结束时开始，就不需要提示。',
      '**Keep both stars selected.**\n\n1. Show the number of minutes the sets share.\n2. Put the warning below the schedule. Keep the scroll position.\n3. Hide it as soon as either star is cleared.\n\nBack-to-back sets need no warning.'
    )
  );
  console.log(
    await page.evaluate(
      ([id, q]) => window.api.agentSession.send(id, q).then((x) => x.ok),
      [id, t('两场演出重叠的时候，怎么提示观众最合适？', 'What should we show when two sets overlap?')]
    )
  );
  await sleep(1100);
  await page.locator('[data-stage-panel=main] .expert-friends-trigger').click();
  await page.mouse.move(700, 15);
  await sleep(600);
  console.log(
    await page.evaluate(() => document.querySelector('[data-stage-panel=main]').innerText.slice(-205))
  );
  await sleep(680);
};
global.board = async () => {
  const lines = [
    [t('验证时间冲突', 'Check set conflicts'), t('三组边界用例已通过。', 'All three boundary cases pass.')],
    [
      t('演出收藏', 'Favorites'),
      t('两场演出重叠 15 分钟，是否保留两场？', 'Two sets overlap by 15 minutes. Keep both?'),
    ],
    [t('更新步行时间', 'Update walking times'), t('三条路线已核对。', 'All three routes are verified.')],
    [
      t('东门的无障碍路线', 'Step-free route'),
      t('路线已改到东门，请核对地图。', 'The new route uses East Gate. Check the map.'),
    ],
    [t('检票压力测试', 'Load testing'), t('回归集通过 48 项。', 'All 48 checks pass.')],
    [t('重复扫码检查', 'Review the second scan'), t('同时扫码只计一次。', 'One check-in per ticket.')],
  ];
  for (const [i, [q, a]] of lines.entries()) {
    actions.push(a);
    await page.evaluate(([id, q]) => window.api.agentSession.send(id, q), [workers[i], q]);
    await sleep(380);
  }
  await sleep(1200);
  await page.evaluate(async (ids) => {
    for (let i = 0; i < ids.length; i++)
      await window.api.sessions.setPhase(ids[i], {
        value: ['done', 'needs_you', 'idle', 'needs_you', 'done', 'idle'][i],
      });
  }, workers);
  await sleep(350);
  await page.keyboard.press('Control+Shift+G');
  await sleep(820);
  await page.mouse.move(704, 16);
  await sleep(470);
  await native('board');
};
global.flowData = async () => {
  const id = 'festival-check',
    flowName = t('演出表发布检查', 'Schedule release check');
  const roles = [
    ['editor', t('排期编辑', 'Editor')],
    ['qa', t('测试工程师', 'Test engineer')],
    ['design', t('交互设计', 'Designer')],
    ['lead', t('发布负责人', 'Release lead')],
  ].map(([id, name]) => ({ id, name, responsibility: name }));
  const nodes = [
    [
      'schedule',
      t('整理演出表', 'Prepare schedule'),
      'editor',
      t('按舞台和开始时间整理当天的演出，核对时区与结束时间。', 'Check stage names, times and time zones.'),
    ],
    [
      'tests',
      t('测试时间冲突', 'Test overlaps'),
      'qa',
      t(
        '覆盖首尾相接、部分重叠和重复收藏三组用例，汇总失败原因。',
        'Cover adjacent sets, overlaps and duplicate favorites. Summarize failures.'
      ),
    ],
    [
      'layout',
      t('检查窄屏布局', 'Check mobile layout'),
      'design',
      t('检查两种语言的演出卡和冲突提示。', 'Inspect set cards and overlap notices in both languages.'),
    ],
    [
      'report',
      t('汇总检查结果', 'Review findings'),
      'lead',
      t('合并界面与测试结论，列出需要决定的问题。', 'Summarize UI and test findings, flag open questions.'),
    ],
    [
      'approval',
      t('确认发布', 'Approve release'),
      null,
      t('是否发布这一版演出表？', 'Publish this schedule?'),
    ],
  ].map(([id, name, roleId, task]) =>
    roleId
      ? { id, name, type: 'agent', roleId, task, isolate: false }
      : { id, name, type: 'approval', question: task }
  );
  const edges = [
    ['schedule', 'tests'],
    ['schedule', 'layout'],
    ['tests', 'report'],
    ['layout', 'report'],
    ['report', 'approval'],
  ].map(([from, to]) => ({ from, to }));
  const nav = {
    definitions: [{ workflowId: id, name: flowName, available: true, activeCount: 0, needsInput: false }],
    runs: [],
    sessionOwners: {},
  };
  const details = {
    definition: {
      name: id,
      displayName: flowName,
      description: t(
        '同时检查收藏逻辑和手机布局。两项检查完成后汇总结果，等待发布确认。',
        'Test favorites and phone layout in parallel. Collect both reports for approval.'
      ),
      fingerprint: 'e4b2f17ae4854cf2',
      trust: 'trusted',
    },
    inputs: [{ name: 'date', type: 'string', default: '08.16' }],
    schedule: '',
    runs: [],
    topology: { nodes, edges, roles },
    nodes,
    roles,
  };
  const variants = [
    ['prepare', t('排期整理 · 顺序', 'Schedule · Sequence'), ['schedule', 'report', 'approval']],
    ['check', t('多端检查 · 并行', 'Review · Parallel'), ['schedule', 'tests', 'layout', 'report']],
    [id, flowName, nodes.map((n) => n.id)],
  ];
  const byId = {};
  nav.definitions = variants.map(([key, label, ids], i) => {
    const group = ids.map((n) => nodes.find((el) => el.id === n));
    const links =
      i === 0
        ? [
            { from: 'schedule', to: 'report' },
            { from: 'report', to: 'approval' },
          ]
        : edges.filter((e) => ids.includes(e.to));
    byId[key] = {
      ...details,
      definition: {
        ...details.definition,
        name: key,
        displayName: label,
        description:
          i === 0
            ? t('整理排期后提交给负责人确认。', 'Prepare the schedule, then request approval.')
            : i === 1
              ? t('同时检查收藏逻辑和移动端布局。', 'Test the logic and layout in parallel.')
              : details.definition.description,
      },
      topology: { roles, nodes: group, edges: links },
      nodes: group,
    };
    return { ...nav.definitions[0], workflowId: key, name: label };
  });
  const run = global.filmRun
    ? (await import('./sample-run.cjs')).default({ id, flowName, nodes, edges, roles, t, nav, details })
    : null;
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, [ws, nav, byId, run]) => {
      if (!process.argv.includes('--demo-build')) throw Error('Demo only');
      for (const key of ['workflow:navigation', 'workflow:definitionDetails']) ipcMain.removeHandler(key);
      if (run) {
        ipcMain.removeHandler('workflow:runDetails');
        ipcMain.handle('workflow:runDetails', (_, id, key) =>
          id === ws && key === run.run.runId ? run : null
        );
      }
      ipcMain.handle('workflow:navigation', (_, id) =>
        id === ws ? nav : { definitions: [], runs: [], sessionOwners: {} }
      );
      ipcMain.handle('workflow:definitionDetails', (_, id, key) => (id === ws ? byId[key] : null));
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('index.html'))
        .webContents.send('workflow:changed', { workspaceId: ws });
    },
    [works[0], nav, byId, run]
  );
  await sleep(750);
};
global.flow = async () => {
  await flowData();
  await page.locator('.workflow-sidebar-item').first().click();
  await page.mouse.move(800, 14);
  await sleep(850);
  await page.mouse.move(140, 550);
  await sleep(450);
  console.log(
    await page.evaluate(() =>
      [...document.querySelectorAll('[role=tab]')]
        .map((el) => el.ariaLabel || el.innerText)
        .filter(Boolean)
        .slice(-8)
    )
  );
};
