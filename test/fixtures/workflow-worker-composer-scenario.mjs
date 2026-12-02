export default async function ({ page, capture, assert }) {
  const returnButton = page.getByRole('button', { name: '返回工作流运行' });
  const toolbar = page.getByRole('toolbar').filter({ has: returnButton });
  await toolbar.waitFor({ state: 'attached' });
  assert.equal(await toolbar.getAttribute('data-mp-stage'), 'out');
  const topEdge = page.locator('.center-pane-toolbar-host').filter({ has: toolbar }).locator('.center-pane-toolbar-hotzone');
  await topEdge.hover({ position: { x: 20, y: 2 } });
  await toolbar.and(page.locator('[data-mp-stage="in"]')).waitFor();
  await capture('worker-topbar');
  await page.mouse.move(40, 240);
  await toolbar.and(page.locator('[data-mp-stage="out"]')).waitFor({ state: 'attached' });
  await page.locator('.agent-chat-view.is-shown .chat-input-shell').waitFor();
  const editor = page.locator('.agent-chat-view.is-shown [contenteditable="true"]').first();
  await editor.fill('仅用于离线输入区验证的示例草稿');
  await capture('worker-composer');
  const geometry = await page.evaluate(() => {
    const panel = document.querySelector('.center-panel').getBoundingClientRect();
    const chat = document.querySelector('.agent-chat-view.is-shown').getBoundingClientRect();
    const composer = document.querySelector('.agent-chat-view.is-shown .chat-input-shell').getBoundingClientRect();
    const send = document.querySelector('.agent-chat-view.is-shown button[aria-label="发送"]');
    const sendRect = send?.getBoundingClientRect();
    const hit = sendRect && document.elementFromPoint(sendRect.x + sendRect.width / 2, sendRect.y + sendRect.height / 2);
    return { panelBottom: panel.bottom, chatBottom: chat.bottom, composerBottom: composer.bottom,
      sendBottom: sendRect?.bottom, sendHit: !!send && (hit === send || send.contains(hit)) };
  });
  assert.ok(geometry.chatBottom <= geometry.panelBottom + 1, JSON.stringify(geometry));
  assert.ok(geometry.composerBottom <= geometry.panelBottom + 1, JSON.stringify(geometry));
  assert.ok(geometry.sendBottom <= geometry.panelBottom + 1 && geometry.sendHit, JSON.stringify(geometry));
  assert.equal(await editor.textContent(), '仅用于离线输入区验证的示例草稿');
}
