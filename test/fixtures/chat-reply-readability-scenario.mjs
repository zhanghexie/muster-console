export default async function ({ page, capture, assert, check, width }) {
  const reply = page.locator('.chat-msg.assistant');
  const tables = reply.getByRole('region', { name: '表格' });
  await tables.last().waitFor();
  await capture('reply');
  const layout = await reply.evaluate(el => {
    const [intro, lead, body] = el.querySelectorAll('.chat-text > p');
    const [table] = el.querySelectorAll('.md-table-scroll');
    const header = table.querySelector('th');
    const rect = node => node.getBoundingClientRect();
    return {
      column: rect(el).width, text: rect(lead).width, size: parseFloat(getComputedStyle(lead).fontSize),
      partGap: rect(lead).top - rect(intro).bottom, paragraphGap: rect(body).top - rect(lead).bottom,
      table: rect(table.querySelector('table')).width, tableOverflow: table.scrollWidth - table.clientWidth,
      headerWeight: getComputedStyle(header).fontWeight, verticalRule: getComputedStyle(header).borderRightWidth,
      pageOverflow: el.closest('.chat-list').scrollWidth - el.closest('.chat-list').clientWidth
    };
  });
  assert.equal(layout.partGap, layout.paragraphGap, 'collapsed tools leave one paragraph gap');
  assert.equal(layout.paragraphGap, layout.size);
  assert.equal(layout.text, Math.min(layout.column, 52 * layout.size), 'only prose gets a line length limit');
  assert.equal(layout.table, layout.column);
  assert.ok(layout.tableOverflow <= 1, 'CJK prose wraps inside the table');
  assert.equal(layout.headerWeight, '500');
  assert.equal(layout.verticalRule, '0px');
  assert.equal(layout.pageOverflow, 0);
  await check('.chat-text > p', { font: 'OPPO Sans', styles: { color: 'var(--fg-secondary)' } }, 0);
  await check('.chat-text > p', { styles: { color: 'var(--fg-primary)' } }, 1);
  if (width < 500) {
    await tables.first().focus();
    await page.keyboard.press('Tab');
    assert.ok(await tables.last().evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement.scrollLeft > 0, null, { timeout: 2000 });
  }
}
