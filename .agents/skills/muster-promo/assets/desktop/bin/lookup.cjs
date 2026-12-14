// Runs only as the local, sandboxed CLI demo process. Verify this session's recall.
const fs = require('node:fs');
const { zh, query, expected } = JSON.parse(fs.readFileSync('.demo-rule.json'));
const t = (a, b) => (zh ? a : b);
const log = console.log;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const u = new URL(process.env.MUSTER_TOOL_URL);
  if (u.hostname !== '127.0.0.1' || process.env.MUSTER_HOST !== '1') throw Error('host');
  log('\x1b[36;1m    Afterglow    /    ' + t('日程导出', 'Calendar export') + '    ·    CLI\x1b[0m\n');
  await pause(220);
  log(
    '    ›  ' + t('导出时，时间冲突的演出怎么处理？', 'What happens to conflicting sets on export?') + '\n'
  );
  await pause(420);
  log('    \x1b[90mhost.memory.search    ' + query + '\x1b[0m\n');
  const res = await fetch(u, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + process.env.MUSTER_SESSION_TOKEN,
    },
    body: JSON.stringify({
      name: 'host.memory.search',
      arguments: { query, mode: 'task' },
      resultView: 'model',
    }),
  });
  const data = await res.json();
  const find = (x) =>
    typeof x === 'string' && x === expected
      ? x
      : x && typeof x === 'object'
        ? Object.values(x).map(find).find(Boolean)
        : null;
  const rule = find(data);
  if (!res.ok || !rule) throw Error('result ' + res.status + ' ' + Object.keys(data).slice(0, 6).join(','));
  await pause(350);
  log('    \x1b[32m✓  ' + t('已找到项目规则', 'Project rule found') + '\x1b[0m\n    ' + rule + '\n');
  await pause(355);
  log('    \x1b[36m15:00 – 16:00    Echo Harbor     ✓\x1b[0m');
  log('    \x1b[36m15:45 – 16:30    Velvet Pines    ✓\x1b[0m\n');
  log(
    '    ' + t('两场都保留，日历中标注 15 分钟重叠。', 'Keep both entries and flag the 15-minute overlap.')
  );
  fs.writeFileSync('.recall-status', 'ok');
})().catch((err) => {
  fs.writeFileSync('.recall-status', String(err.message).slice(0, 70));
});
process.stdin.resume();
