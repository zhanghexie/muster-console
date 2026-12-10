/** AgentFloat production component and CSS in Chromium; IPC is mocked. */
export default async function ({ page, theme, width, capture, assert }) {
  const row = page.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item').first();
  const button = row.locator('.agent-notify-chat');
  await button.waitFor();
  await page.mouse.move(width - 10, 10);
  const read = () => row.evaluate(row => {
    const button = row.querySelector('.agent-notify-chat');
    const pill = button.querySelector('.agent-notify-chat-pill');
    const label = button.querySelector('.session-capsule-label');
    const name = row.querySelector('.agent-notify-text');
    const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
    return { row: rect(row), button: rect(button), pill: rect(pill), name: rect(name), text: label.textContent,
      labelClient: label.clientWidth, labelScroll: label.scrollWidth, overflow: getComputedStyle(label).textOverflow,
      maxWidth: getComputedStyle(button).maxWidth, documentOverflow: document.documentElement.scrollWidth > innerWidth };
  });
  const waitText = text => page.waitForFunction(expected => document.querySelector('.agent-notify-chat .session-capsule-label')?.textContent === expected, text);
  const setStatus = (status, text) => page.evaluate(({ status, text }) => window.__capsuleFixture.status(status, text), { status, text });
  const longText = '正在处理一段很长的任务状态，需要等待完成';
  const idle = await read();
  await capture('idle');
  await setStatus('thinking', longText);
  await waitText(longText);
  const long = await read();
  await capture('long-status');
  const originalBounds = await button.boundingBox();
  await button.hover();
  await waitText('对话');
  // Move within the original button but outside the shortened pill, then wait for paint.
  const pointer = { x: originalBounds.x + originalBounds.width / 2 + 1, y: originalBounds.y + originalBounds.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  const hoverFrames = await page.evaluate(({ x, y }) => new Promise(resolve => {
    const frames = [];
    const sample = () => {
      const button = document.querySelector('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-notify-chat');
      const hit = document.elementFromPoint(x, y);
      frames.push({ text: button.querySelector('.session-capsule-label').textContent,
        hitButton: hit === button || button.contains(hit) });
      if (frames.length < 20) requestAnimationFrame(sample); else resolve(frames);
    };
    requestAnimationFrame(sample);
  }), pointer);
  await capture('hover');
  const hover = await read();
  await page.mouse.move(5, 10);
  await waitText(longText);
  const afterLeave = await read();
  await button.hover();
  await waitText('对话');
  // The retained area must still activate the same button, not the name beneath it.
  await page.mouse.click(pointer.x, pointer.y);
  await page.waitForTimeout(100);
  const clickedOriginalArea = (await button.locator('.session-capsule-label').textContent()) === '收起';
  if (!clickedOriginalArea) await button.click(); // Continue gathering independent failures.
  await waitText('收起');
  const opened = await read();
  await page.mouse.move(width - 10, 10);
  await button.hover();
  await waitText('收起');
  const openHover = await read();
  const delta = (a, b) => Math.abs(a - b) < 1;
  const results = [];
  function check(name, fn) {
    try { fn(); results.push({ name, result: 'PASS' }); }
    catch (error) { results.push({ name, result: 'FAIL', detail: error.message }); }
  }
  check('hug-content', () => {
    assert.equal(idle.text, '对话');
    assert.ok(idle.pill.width + 6 < long.pill.width, 'short content must use less width than long status');
    assert.ok(idle.pill.width < 55, 'short capsule must be compact');
  });
  check('right-anchor-name-row', () => {
    assert.ok(idle.pill.width + 6 < long.pill.width, 'compare different actual capsule widths');
    for (const value of [long, hover]) {
      assert.ok(delta(idle.button.right, value.button.right), 'button right edge moves');
      assert.ok(delta(idle.row.left, value.row.left) && delta(idle.row.width, value.row.width), 'row geometry moves');
      assert.ok(delta(idle.name.left, value.name.left), 'name start moves');
    }
  });
  check('max-width-ellipsis-narrow', () => {
    assert.ok(long.pill.width > idle.pill.width + 6, 'long status must grow from short capsule');
    assert.ok(long.button.width <= 88.5, `long capsule exceeds 88px: ${long.button.width}`);
    assert.ok(long.labelScroll > long.labelClient && long.overflow === 'ellipsis', 'long status must truncate visually');
    assert.equal(long.text, longText, 'full status remains in DOM');
    assert.equal(long.documentOverflow, false, 'viewport overflows');
  });
  check('mouse-hover', () => {
    assert.equal(long.text, longText);
    assert.equal(hover.text, '对话');
    assert.ok(hoverFrames.every(frame => frame.text === '对话' && frame.hitButton), 'hover must remain stable under the original pointer across frames');
    assert.equal(afterLeave.text, longText, 'leaving the original hit area restores status');
    assert.ok(hover.pill.width + 6 < long.pill.width, 'hover must shrink the capsule');
    assert.ok(delta(long.button.right, hover.button.right), 'hover must keep right edge');
  });
  check('expanded-close', () => {
    assert.ok(clickedOriginalArea, 'clicking the retained original button area must open the panel');
    assert.equal(opened.text, '收起');
    assert.equal(openHover.text, '收起');
    assert.ok(delta(opened.pill.width, idle.pill.width), 'two short action labels should have similar compact width');
  });
  console.log(JSON.stringify({ theme, width, idle, long, hover, hoverFrames, afterLeave, clickedOriginalArea, opened, openHover, checks: results }));
  const failed = results.filter(item => item.result === 'FAIL');
  if (failed.length && process.env.CAPSULE_BASELINE !== '1') throw new Error(JSON.stringify(failed));
}
