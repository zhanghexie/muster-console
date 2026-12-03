export default async function ({ page, width, capture, assert }) {
  const trigger = page.getByRole('button', { name: '后台任务', exact: true });
  await trigger.click();
  const panel = page.getByRole('dialog', { name: '后台任务' });
  const terminal = panel.getByRole('region', { name: '终端输出' });
  const ready = async command => {
    await terminal.locator('.xterm-screen').waitFor({ timeout: 5000 });
    await terminal.locator('.bg-task-output-hint').waitFor({ state: 'hidden', timeout: 5000 });
    assert.ok((await terminal.locator('.bg-task-command').textContent()).endsWith(command));
  };
  await ready('npm run dev');
  await page.mouse.move(2, 2);
  await capture('terminal-and-task-list');

  const measureLayout = () => panel.evaluate(element => {
    const rect = selector => element.querySelector(selector).getBoundingClientRect();
    const outer = element.getBoundingClientRect();
    const composer = element.closest('.chat-input-shell').getBoundingClientRect();
    const area = element.closest('.chat-surface-view').getBoundingClientRect();
    const terminal = rect('.bg-task-detail');
    const sidebar = rect('.bg-task-sidebar');
    const row = rect('.bg-task-select');
    const label = rect('.bg-task-item-label');
    const state = rect('.bg-task-item-state');
    const panelStyle = getComputedStyle(element);
    const bodyStyle = getComputedStyle(element.querySelector('.bg-tasks-body'));
    const colors = ['running', 'done', 'error', 'cancelled'].map(status =>
      getComputedStyle(element.querySelector(`.bg-task-item-state.is-${status}`)).backgroundColor);
    const center = box => (box.top + box.bottom) / 2;
    return {
      outerGaps: [outer.top - area.top, composer.right - outer.right, composer.top - outer.bottom, outer.left - composer.left],
      terminalGaps: [terminal.top - outer.top, outer.right - terminal.right, outer.bottom - terminal.bottom, terminal.left - outer.left],
      frameGap: Number.parseFloat(panelStyle.getPropertyValue('--frame-gap')),
      bodyGap: Number.parseFloat(bodyStyle.gap),
      bodyPadding: Number.parseFloat(bodyStyle.padding),
      rowHeight: row.height,
      rowToken: Number.parseFloat(panelStyle.getPropertyValue('--sidebar-row-height')),
      rowAligned: Math.abs(center(label) - center(state)) <= 1 && state.right <= label.left,
      sidebarWidth: sidebar.width,
      statusColors: new Set(colors).size,
      stacked: terminal.top >= sidebar.bottom,
      narrow: element.clientWidth < 420
    };
  });
  const checkGutters = ({ frameGap, outerGaps, terminalGaps, bodyGap, bodyPadding }) => {
    assert.ok(outerGaps[0] >= frameGap - 1, JSON.stringify(outerGaps));
    assert.ok(outerGaps.slice(1).every(gap => Math.abs(gap - frameGap) <= 1), JSON.stringify(outerGaps));
    assert.ok(terminalGaps.every(gap => gap >= frameGap), JSON.stringify(terminalGaps));
    assert.equal(bodyGap, frameGap);
    assert.equal(bodyPadding, frameGap);
  };
  const layout = await measureLayout();
  checkGutters(layout);
  assert.equal(layout.rowHeight, layout.rowToken);
  assert.ok(layout.rowAligned, JSON.stringify(layout));
  assert.equal(layout.statusColors, 4, 'the four task states have distinct dot colors');
  assert.equal(await panel.locator('.bg-task-select svg, .bg-task-select .status-badge').count(), 0);
  if (!layout.narrow) assert.ok(layout.sidebarWidth >= 116 && layout.sidebarWidth <= 152, JSON.stringify(layout));
  assert.equal(layout.stacked, layout.narrow, JSON.stringify(layout));

  if (width === 860) {
    const originalGap = await page.evaluate(() => {
      const root = document.documentElement;
      const original = root.style.getPropertyValue('--frame-gap');
      root.style.setProperty('--frame-gap', '6px');
      return original;
    });
    const adjusted = await measureLayout();
    assert.equal(adjusted.frameGap, 6);
    checkGutters(adjusted);
    await page.evaluate(gap => document.documentElement.style.setProperty('--frame-gap', gap), originalGap);

    const before = await panel.boundingBox();
    const grip = await panel.locator('.bg-tasks-resizer').boundingBox();
    await page.mouse.move(grip.x + 8, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x - 96, grip.y - 48, { steps: 4 });
    await page.mouse.up();
    const after = await panel.boundingBox();
    assert.ok(after.width < before.width - 80);
    assert.ok(after.y >= layout.frameGap - 1, 'a saved drag size still leaves the top gutter');
  }
  await panel.getByRole('button', { name: /构建检查/ }).click();
  await ready('npm run build');
  await panel.getByRole('button', { name: /检查部署/ }).focus();
  await page.keyboard.press('Enter');
  await panel.getByRole('button', { name: '取消定时' }).waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
}
