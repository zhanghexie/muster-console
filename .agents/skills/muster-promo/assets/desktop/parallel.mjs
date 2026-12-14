import { createTeam } from './team.mjs';
global.stories = [
  [
    t('音乐节排期', 'Festival schedule'),
    'music',
    '#505bb4',
    t('收藏功能进展怎么样？', 'How is the favorites feature coming along?'),
    t(
      '**两位 Agent 正在并行处理。**\n\n| 会话 | 负责 | 进度 |\n| --- | --- | --- |\n| Codex | 收藏交互 | 可预览 |\n| Claude Code | 冲突测试 | 2 / 3 |\n\n最后一组用例没有通过。',
      '**Two agents are working in parallel.**\n\n| Session | Task | Progress |\n| --- | --- | --- |\n| Codex | Favorites | In preview |\n| Claude Code | Conflicts | 2 / 3 |\n\nOne boundary case still fails.'
    ),
    t('哪一组？', 'Which case?'),
    t(
      '主舞台 16:00 结束，湖畔舞台 16:00 开始。两场被误判为重叠。\n\n我让测试会话把用例直接发给负责收藏的会话。',
      'One set ends at 16:00. The next starts at 16:00. We counted that as an overlap.\n\nI’ll have the test agent send the case to the agent building favorites.'
    ),
  ],
  [
    t('场地导览', 'Venue guide'),
    'maps',
    '#207b75',
    t('从地铁站到三个舞台要走多久？', 'How far is each stage from the metro?'),
    t(
      '**步行路线已更新。**\n\n| 目的地 | 距离 | 步行 |\n| --- | --- | --- |\n| 主舞台 | 420 m | 6 分钟 |\n| 林间舞台 | 680 m | 9 分钟 |\n| 湖畔舞台 | 960 m | 13 分钟 |',
      '**Walking routes updated.**\n\n| Stage | Distance | Walk |\n| --- | --- | --- |\n| Main | 420 m | 6 min |\n| Forest | 680 m | 9 min |\n| Lake | 960 m | 13 min |'
    ),
    t('标出无障碍入口。', 'Mark the accessible entrance.'),
    t(
      '已在东门标出无障碍入口。\n\n- 新路线绕开北侧台阶\n- 图例补充了轮椅标识\n- 离线地图也已更新',
      'The accessible entrance is at East Gate.\n\n- The route avoids the north steps.\n- The map key includes a wheelchair icon.\n- The offline map is up to date.'
    ),
  ],
  [
    t('票务服务', 'Ticketing API'),
    'development',
    '#996440',
    t('检票接口的回归测试跑完了吗？', 'How did the check-in tests go?'),
    t(
      '**回归测试通过 48 项。**\n\n| 场景 | 通过 | 耗时 |\n| --- | --- | --- |\n| 首次入场 | 24 / 24 | 1.2 s |\n| 重复扫码 | 16 / 16 | 0.8 s |\n| 弱网重试 | 8 / 8 | 0.6 s |',
      '**All 48 checks passed.**\n\n| Coverage | Passed | Time |\n| --- | --- | --- |\n| First scan | 24 / 24 | 1.2 s |\n| Duplicates | 16 / 16 | 0.8 s |\n| Retries | 8 / 8 | 0.6 s |'
    ),
    t('重复扫码会扣掉两次名额吗？', 'Can a second scan use another ticket?'),
    t(
      '不会。同一张票重复扫码只记一次入场。\n\n我补了一条并发测试，两台设备同时扫码也只会写入一条记录。',
      'No. Repeat scans count as one entry.\n\nI added a concurrency test. Two devices scanning the same ticket produce a single check-in.'
    ),
  ],
];
global.demoReply = (payload) => {
  const last = JSON.stringify(payload.messages.findLast((x) => x.role === 'user')?.content ?? '');
  for (const s of stories)
    for (const i of [5, 3])
      if (last.includes(s[i]))
        return {
          lines: s[i + 1].match(/[^]{1,4}/gu),
          pace: i === 3 ? 25 : zh ? 150 : 66,
          delay: i === 3 ? 65 : 350,
        };
};
global.ask = async (i, p) => {
  const r = await page.evaluate(([id, q]) => window.api.chat.send(q, id), [works[i], stories[i][p]]);
  if (!r.accepted) throw Error(JSON.stringify(r));
};
global.buildSet = async () => {
  const team = await createTeam({ page, project, primary: workspaceId, stories, t, sleep });
  global.works = team.works;
  workers.push(...team.workers);
  await page.evaluate((id) => window.api.workspaces.switch(id).then(() => null), workspaceId);
  await sleep(580);
  await select(0);
  await sleep(330);
  console.log('Three workspaces', works.length);
  await guard();
};
global.shotWork = async () => {
  await setup(1620, 900);
  await Promise.all(stories.map((_, i) => ask(i, 3)));
  await sleep(2700);
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.mouse.move(700, 14);
  await page.keyboard.press('Control+Shift+O');
  await sleep(1100);
  console.log('Layout', await page.locator('.scheduler-overview-modes').count());
  await lift();
  await page.mouse.move(138, 541);
  await sleep(420);
};
global.sceneMulti = async () => {
  await page.keyboard.press('Control+Shift+O');
  await sleep(700);
  await record(
    'parallel',
    async () => {
      await page.keyboard.press('Control+Shift+O');
      await sleep(880);
      for (const i of [0, 1, 2]) {
        await ask(i, 5);
        await sleep(180);
      }
    },
    6500
  );
  await sleep(400);
  await native('parallel');
  await record(
    'stage',
    async () => {
      await page.locator('.scheduler-overview-modes button').last().click();
      await page.mouse.move(750, 15);
      await sleep(1400);
      await page.locator('[data-stage-panel=thumbnail]').last().click();
      await page.mouse.move(750, 15);
      await sleep(1400);
      await page.locator('[data-stage-panel=thumbnail]').first().click();
      await page.mouse.move(750, 15);
      await sleep(1500);
    },
    5200
  );
  await native('stage');
};
