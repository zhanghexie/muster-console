export default async function ({ page, capture, assert, check, width }) {
  const worker = page.locator('.agent-chat-view .chat-msg.assistant');
  const scheduler = page.locator('.is-scheduler-reply');
  await scheduler.getByRole('table').last().waitFor();
  await capture('reply');
  await check('.is-scheduler-reply .chat-msg-avatar', { inside: true });
  await check('.is-scheduler-reply .chat-text', {
    inside: true, styles: { outlineWidth: '1px', borderRadius: 'var(--radius-chat-card)', padding: '9px 14px' }
  });
  const grid = table => {
    const { borderTopWidth, borderRadius, fontSize } = getComputedStyle(table);
    const cell = getComputedStyle(table.querySelector('td'));
    const header = getComputedStyle(table.querySelector('th'));
    return {
      borderTopWidth, borderRadius, fontSize, padding: cell.padding, headerWeight: header.fontWeight,
      vertical: cell.borderRightWidth, horizontal: header.borderBottomWidth
    };
  };
  const original = await page.locator('.file-editor-md-body table').evaluate(grid);
  assert.equal(original.borderTopWidth, '1px');
  assert.notEqual(original.borderRadius, '0px');
  assert.equal(original.vertical, '1px');
  assert.equal(original.horizontal, '1px');
  assert.equal(original.padding, '5px 10px');

  for (const reply of [worker, scheduler]) {
    const tables = reply.getByRole('region', { name: '表格' });
    const layout = await reply.evaluate(el => {
      const [intro, lead, body] = el.querySelectorAll('.chat-text > p');
      const table = el.querySelector('.md-table-scroll');
      const rect = node => node.getBoundingClientRect();
      const content = table.closest('.chat-text');
      const style = getComputedStyle(content);
      return {
        text: rect(lead).width, size: parseFloat(getComputedStyle(lead).fontSize),
        partGap: rect(lead).top - rect(intro).bottom, paragraphGap: rect(body).top - rect(lead).bottom,
        column: rect(content).width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        replyWidth: rect(el).width, table: rect(table.querySelector('table')).width,
        tableOverflow: table.scrollWidth - table.clientWidth,
        pageOverflow: el.closest('.chat-list').scrollWidth - el.closest('.chat-list').clientWidth
      };
    });
    assert.equal(layout.partGap, layout.paragraphGap, 'adjacent text parts leave one paragraph gap');
    assert.equal(layout.paragraphGap, layout.size);
    if (reply === worker) assert.equal(layout.column, layout.replyWidth);
    assert.equal(layout.text, Math.min(layout.column, 52 * layout.size), 'only prose gets a line length limit');
    assert.equal(layout.table, layout.column);
    assert.ok(layout.tableOverflow <= 1, 'CJK prose wraps inside the table');
    assert.deepEqual(await reply.getByRole('table').first().evaluate(grid), original, 'match the Markdown preview grid');
    assert.equal(layout.pageOverflow, 0);
    if (width < 500) {
      await tables.first().focus();
      await page.keyboard.press('Tab');
      assert.ok(await tables.last().evaluate(el => el === document.activeElement));
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => document.activeElement.scrollLeft > 0, null, { timeout: 2000 });
    }
  }
  await check('.agent-chat-view .chat-text > p', { font: 'OPPO Sans', styles: { color: 'var(--fg-secondary)' } }, 0);
  await check('.agent-chat-view .chat-text > p', { styles: { color: 'var(--fg-primary)' } }, 1);
  await check('.is-scheduler-reply .chat-text > p', { styles: { color: 'var(--fg-primary)' } }, 0);
}
