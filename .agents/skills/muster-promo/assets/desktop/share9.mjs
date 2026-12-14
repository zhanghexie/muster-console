await startSet();
await select(1);
const rule = t(
  '时间冲突时保留两场收藏，导出日程时也保留两场。',
  'Keep both favorites when sets conflict, including on calendar export.'
);
const query = t('冲突', 'conflict');
const utterance = t('请记住这条项目规则。', 'Remember this project rule. ') + rule;
await lift();
await record(
  'remember',
  async () => {
    await sleep(120);
    await send(
      1,
      utterance,
      { name: 'host_memory_remember', args: { text: rule, searchKeys: [query, 'Afterglow'] } },
      t(
        '已提交到记忆中心。\n\n- **收藏**　保留两颗星。\n- **导出**　保留两场演出。',
        'Sent to the Memory Center.\n\n- **Favorites**　Keep both stars.\n- **Export**　Keep both sets.'
      )
    );
    await rest(1040);
  },
  3800
);
await native('remember');
console.log('remaining actions', actions.length);
const hit = async () =>
  page.evaluate(
    async ([id, query, rule]) =>
      (await window.api.knowledge.search(id, { namespace: 'worker', query })).some(
        (h) => h.record.summary === rule
      ),
    [workspaceId, query, rule]
  );
for (let i = 0; i < 8 && !(await hit()); i++) await sleep(380);
assert.ok(await hit(), 'No rule from the demo GUI');
fs.writeFileSync(project + '/.demo-rule.json', JSON.stringify({ zh, query, expected: rule }));
await record(
  'lookup',
  async () => {
    await sleep(260);
    await page.evaluate(
      async ([workspaceId, cwd, name]) => {
        const s = await window.api.sessions.create({
          workspaceId,
          cwd,
          rootId: 'app',
          name,
          runtime: 'claude-code',
          force: true,
        });
        await window.api.sessions.select(s.id);
      },
      [workspaceId, project, t('日程导出 · CLI', 'Export · CLI')]
    );
    await rest(3570);
  },
  5400
);
await native('lookup');
assert.equal(fs.readFileSync(project + '/.recall-status', 'utf8'), 'ok');
console.log('PASS confirmed GUI to CLI via host.memory.search');
