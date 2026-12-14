await shotWork();
await touch(page.locator('.scheduler-overview-modes button').last(), 900);
await rest(280);
const expert = t('交互设计', 'Interaction design'),
  helper = t('收藏验收', 'Favorites QA');
const instructions = t(
  '持续跟进收藏体验。安排回归测试，核对结果，向调度汇报。',
  'Own the favorites experience. Delegate regression checks, verify results and report to the dispatcher.'
);
const expertId = await page.evaluate(
  async ([id, name, instructions]) =>
    (await window.api.expertFriends.create(id, { name, avatarId: 'pixel', instructions })).id,
  [workspaceId, expert, instructions]
);
assert.ok(expertId);
const trigger = page.locator('[data-stage-panel=main] .expert-friends-trigger');
await touch(trigger);
const row = page.locator('.expert-friends-row').filter({ hasText: expert }).first();
await touch(row.locator('.expert-friends-pin'), 350);
await touch(trigger);
await rest(560);
const invoke = (name, args = {}, delay = 290) => ({ name, args, delay });
const request = t(
  '把收藏体验交给交互设计专家，后续每次更新都请他跟进。',
  'Have our design expert review favorites after each update.'
);
const brief = t(
  '请持续跟进收藏体验。先安排回归，核对重叠提示。',
  'Own the favorites experience. Start by checking overlap warnings.'
);
const task = t(
  '核对收藏回归报告，列出首尾相接、重叠场次的结果。',
  'Read the favorites test report. Check adjacent and overlapping sets.'
);
const report = t(
  '首尾相接不提示。时间重叠时，两场都保留，提示重叠 15 分钟。',
  'No warning for adjacent sets. Keep both favorites and show a 15-minute warning for overlapping sets.'
);
const finalReport = t(
  '已核验三组用例。两场都可收藏，只在时间重叠时提醒。',
  'All three checks passed. Keep both favorites and only warn on overlap.'
);
import { execFileSync } from 'node:child_process';
const data = execFileSync(process.execPath, ['--test', 'tests/schedule.test.mjs'], {
  encoding: 'utf8',
  cwd: project,
});
assert.ok(data.includes('pass 3'));
fs.writeFileSync(project + '/tests/interaction.txt', data);
const stamp = Date.now(),
  states = { main: 0, expert: 0, worker: 0 };
let verified = false;
const transcript = [];
global.demoReply = (p) => {
  const tools = (p.tools ?? []).map((t) => t.function.name);
  if (tools.includes('memory_candidates')) return;
  const id = tools.includes('host_experts_run')
    ? 'main'
    : tools.includes('host_experts_workers')
      ? 'expert'
      : 'worker';
  const turn = states[id]++,
    last = p.messages.at(-1);
  const body = JSON.stringify(last.content);
  const log = [
    id,
    turn,
    (Date.now() - stamp) / 1000,
    last.role,
    body.includes(brief),
    body.includes(task),
    body.includes(report),
    body.includes(finalReport),
  ];
  transcript.push(log);
  console.log('turn', ...log);
  if (body.includes('error\\":')) console.log(body.slice(0, 190));
  const mail = (to, subject, text, delay) => invoke('host_mail_send', { to, subject, text }, delay);
  if (id === 'main') {
    if (turn === 0) return mail(expertId, t('跟进收藏体验', 'Favorites review'), brief, 300);
    if (turn === 1) return t('交互设计专家会跟进每次更新。', 'The design expert will follow each update.');
    if (last.role === 'user') return invoke('host_mail_read');
    if (body.includes(finalReport)) {
      verified = true;
      return t('已收到验收结论。', 'Review received.');
    }
  }
  if (id === 'expert') {
    if (last.role === 'user') return invoke('host_mail_read', {}, 2750);
    if (body.includes(report))
      return mail('scheduler', t('收藏体验 · 验收通过', 'Favorites · Passed'), finalReport, 1300);
    if (turn === 1 && body.includes(brief))
      return {
        ...invoke(
          'host_sessions_create',
          { name: helper, task, asSubagent: true, inherit: true, isolation: 'shared' },
          540
        ),
        intro: t(
          '我会派「收藏验收」核对三组用例，再向调度汇报。',
          'I’ll have Favorites QA check all three cases, then report back.'
        ),
      };
    if (turn === 2) return invoke('host_mail_read', {}, 2870);
    if (turn === 3)
      return {
        lines: [
          t('已派「收藏验收」核对三组边界用例。', 'Favorites QA is checking all three boundary cases.'),
        ],
        pace: 2300,
      };
    return t('**本轮验收完成。** 我会持续跟进后续版本。', '**Review complete.** I’ll check each update.');
  }
  if (id === 'worker') {
    if (turn === 0 && body.includes(task)) return invoke('read', { path: 'tests/interaction.txt' }, 550);
    if (turn === 1 && body.includes('pass 3') && body.includes('15 min overlap'))
      return mail('parent', t('收藏回归 · 3 / 3', 'Regression · 3 / 3'), report, 750);
    return t('已发送核对结果。', 'Results sent.');
  }
  return '✓';
};
await lift();
await rest(340);
await record(
  'friends',
  async () => {
    await sleep(360);
    assert.ok(
      await page.evaluate(
        async ([id, q]) => (await window.api.chat.send(q, id)).accepted,
        [workspaceId, request]
      )
    );
    await sleep(410);
    assert.ok(
      await page.evaluate(
        async ([id, q]) => (await window.api.agentSession.send(id, q)).ok,
        [
          expertId,
          t(
            '接一下调度的委托，安排 Worker 做回归。',
            'Take the assignment from the dispatcher and delegate the regression checks.'
          ),
        ]
      )
    );
    await sleep(1390);

    await trigger.click();
    await sleep(340);
    await row.locator('.expert-friends-open').click();
    await rest(360);
  },
  12600
);
await see('expert');
console.log((await page.locator('[data-stage-panel=main]').innerText()).slice(-570));
console.log(states, verified);
assert.ok(verified);
assert.ok(states.worker >= 3 && states.expert >= 5);
fs.writeFileSync(studio + '/' + lang + '-expert-log.json', JSON.stringify(transcript));
