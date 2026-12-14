const pageUrl = url + '/?lang=' + lang;
const groups = [
  [
    '项目资料',
    'Project docs',
    ['需求清单', 'Requirements'],
    ['观众反馈', 'Feedback'],
    ['交互规范', 'Design guide'],
    ['无障碍检查', 'Accessibility'],
  ],
  [
    '演出排期',
    'Lineup',
    ['舞台总览', 'Stage overview'],
    ['演出时间表', 'Set times'],
    ['冲突用例', 'Overlap cases'],
    ['日历导出', 'Calendar export'],
    ['排期变更', 'Schedule changes'],
  ],
  [
    '场地导览',
    'Venue guide',
    ['场地地图', 'Map'],
    ['出入口', 'Gates'],
    ['步行路线', 'Walking routes'],
    ['无障碍路线', 'Accessible routes'],
  ],
  ['票务服务', 'Tickets', ['票务接口', 'Ticket API'], ['检票流程', 'Check-in'], ['入场须知', 'Admission']],
  [
    '视觉设计',
    'Design',
    ['主视觉', 'Key art'],
    ['颜色与字体', 'Colors & type'],
    ['图标库', 'Icons'],
    ['宣传海报', 'Posters'],
  ],
  [
    '发布验收',
    'Release',
    ['移动端检查', 'Mobile checks'],
    ['回归报告', 'Regression report'],
    ['发布记录', 'Release notes'],
  ],
];
const tree = {
  id: 'festival',
  label: 'Afterglow',
  children: groups.map(([cn, en, ...links], i) => ({
    id: 'grp-' + i,
    label: t(cn, en),
    children: links.map(([zhText, enText], k) => ({
      id: 'afterglow-' + i + '-' + k,
      label: t(zhText, enText),
      url:
        i === 1 && k === 1
          ? pageUrl
          : 'https://afterglow.example/' + enText.toLowerCase().replaceAll(' ', '-'),
      description:
        i === 1 && k === 1
          ? t(
              '河谷音乐节 · 8 月 16 日\n查看三个舞台的演出，收藏喜欢的乐队。',
              'River Valley · August 16\nExplore three stages and save your favorite sets.'
            )
          : t('河谷音乐节 · ' + cn, 'River Valley · ' + en),
    })),
  })),
};
assert.ok(
  await page.evaluate(
    async ([id, node]) =>
      (await window.api.workspaceBookmarks.change(id, { kind: 'add', parentId: null, node, index: 0 })).ok,
    [workspaceId, tree]
  )
);
global.shelfStart = async () => {
  await lift();
  await rest(270);
  const home = page.locator('.browser-home:visible .browser-home-current').last();
  await touch(home.locator('button').filter({ hasText: 'Afterglow' }), 310);
  await press('ArrowRight', 450);
  await rest(320);
  console.log(await home.innerText());
};
