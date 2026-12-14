await startSet();
await select(0);
const title = t('收藏功能 · 验收报告', 'Saved sets · Test report');
const html = `<style>
body{font-family:system-ui;color:#e2e6ed;background:#171a20;padding:13px 20px;margin:0}h2{font-weight:570;font-size:20px;letter-spacing:-.5px;margin:5px 0 22px}
button{font:inherit;color:inherit;cursor:pointer;border:1px solid #ffffff16;background:#262a31;padding:8px 16px;border-radius:8px;margin:0 8px 6px 0}button.active{background:#9de8cc;color:#132a21}
table{width:100%;font-size:14px;border-collapse:collapse;margin:14px 0}
td,th{padding:13px 8px;text-align:left;border-bottom:1px solid #ffffff17}th{font-weight:450;color:#a7b5bd}td:last-child{color:#86e7bf}tr.bad td:last-child,.bad{color:#ff987e}
#why{background:#262a31;padding:14px 16px;border-radius:8px;font-size:14px;line-height:1.7}#why strong{color:#9de8cc}
</style>
<h2>Afterglow　 /　${t('舞台时间冲突', 'Stage timing')}</h2>
<button id="all" class="active">${t('全部', 'All')}　3</button><button id="failed">${t('未通过', 'Failed')}　1</button>
<table><thead><tr><th>${t('舞台', 'Stages')}</th><th>${t('时间段', 'Set times')}</th><th>${t('重叠', 'Overlap')}</th><th>${t('结果', 'Result')}</th></tr></thead><tbody>${[
  [t('主舞台 × 林间', 'Main × Forest'), '15:00 – 16:00　 /　15:45 – 16:30', 15],
  [t('主舞台 × 湖畔', 'Main × Lake'), '15:00 – 16:00　 /　16:00 – 17:00', 0],
  [t('林间 × 湖畔', 'Forest × Lake'), '15:45 – 16:30　 /　16:00 – 17:00', 30],
]
  .map(
    ([name, time, min]) =>
      '<tr class="' +
      (min ? 'pass' : 'bad') +
      '"><td>' +
      name +
      '</td><td>' +
      time +
      '</td><td>' +
      min +
      ' min</td><td>' +
      (min ? t('✓ 通过', '✓ Pass') : t('× 误报', '× False alarm')) +
      '</td></tr>'
  )
  .join(
    ''
  )}</tbody></table><div id="why" hidden><strong>16:00　→　16:00</strong>　${t('两场演出首尾相接，应该允许收藏，不提醒。', 'There is no overlap. Save both without a warning.')}</div>
<script>for(const id of ['all','failed'])document.getElementById(id).addEventListener('click',()=>{for(const row of document.querySelectorAll('tr.pass'))row.hidden=id==='failed';for(const el of document.querySelectorAll('button'))el.classList.toggle('active',id===el.id);document.getElementById('why').hidden=id==='all'})</script>`;
let r = 0;
global.demoReply = (p) => {
  if (r++ === 0) return { name: 'host_ui_render', args: { title, html, mode: 'inline' } };
  const o = p.messages.at(-1).content,
    v = JSON.parse(typeof o === 'string' ? o : o[0].text);
  if (!v.result?.markdown) {
    console.log('invalid widget', JSON.stringify(v).slice(0, 180));
    return 'Error';
  }
  return (
    t('已核对三个舞台，只有一组误报。', 'Checked all three stages. One pair triggered a false warning.') +
    '\n\n' +
    v.result.markdown
  );
};
await send(0, t('把失败的冲突用例筛出来。', 'Show me which overlap check failed.'));
await sleep(1400);
await rest();
global.demoReply = () => undefined;
await s();
console.log('iframes', await page.locator('iframe').count());
await probe(
  '.agent-chat-view.is-shown .composer-draft-action,.agent-chat-view.is-shown .msg-favorite-btn',
  5
);
