const lead = t(
  '给音乐节加上收藏。一个人做交互，一个人检查时间冲突。',
  'Add favorites. Have one agent build the UI and another test overlaps.'
);
const toDo = t('把手机上的验收也加到待办。', 'Add a check on mobile to our list.');
const lines = [
  t('在演出卡片上添加收藏星标。', 'Add a star to each set card.'),
  t('验证首尾相接与重叠 15 分钟的场次。', 'Test adjacent sets and a 15-minute overlap.'),
];
const labels = [t('演出星标', 'Favorite stars'), t('边界检查', 'Boundary checks')];
const head = t('分两路同时做。', 'I’ll run these in parallel.');
const result = t(
  '两项任务已派发。\n\n| 会话 | 负责 |\n| --- | --- |\n| 演出星标 | 添加收藏按钮 |\n| 边界检查 | 核对重叠分钟数 |',
  'Both tasks are assigned.\n\n| Session | Assignment |\n| --- | --- |\n| Favorite stars | Add the save button |\n| Boundary checks | Verify the shared minutes |'
);
const targetRef = await page.evaluate(async (id) => {
  const ws = (await window.api.workspaces.list()).workspaces.find((x) => x.id === id);
  return (
    await window.api.workerRouting.reference({
      scope: { workspaceId: id, rootId: 'app', rootsRevision: ws.rootsRevision },
      config: {
        runtimeId: 'pi',
        harnessId: 'muster-core',
        surface: 'gui',
        model: { providerId: 'festival-local', modelId: 'festival' },
      },
    })
  ).targetRef;
}, workspaceId);
let turn = 0;
global.demoReply = (p) => {
  const last = JSON.stringify(p.messages.findLast((x) => x.role === 'user')?.content || '');
  if (last.includes(lead)) {
    if (p.messages.at(-1).role === 'tool')
      console.log('result', JSON.stringify(p.messages.at(-1).content).slice(0, 130));
    const ix = turn++;
    if (ix < 2)
      return {
        delay: 460,
        name: 'host_sessions_create',
        args: {
          task: lines[ix],
          name: labels[ix],
          isolation: 'shared',
          select: false,
          target: { targetRef },
        },
      };
    return { lines: result.match(/[^]{1,4}/gu), pace: zh ? 60 : 30, delay: 380 };
  }
  if (last.includes(toDo))
    return t('已经加上了。打开「待办」就可以勾选。', 'Added. Open Tasks to mark it complete.');
  if (last.includes(lines[0])) return t('星标已经加到演出卡片上。', 'Added a star to each set.');
  if (last.includes(lines[1]))
    return t('两场首尾相接时不应提示。', 'Back-to-back sets should not trigger a warning.');
  return t('已记录。', 'Noted.');
};
const ed = q('.agent-float-panel .composer-editable');
await ed.fill(lead);
global.trigger = async () => {
  await ed.press('Enter');
  await rest(4100);
  console.log(
    'delegation',
    turn,
    await page.locator('.session-item:not(.utility-feature-item)').allTextContents()
  );
};
global.todoText = toDo;
