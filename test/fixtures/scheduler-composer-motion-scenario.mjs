/** Real production AgentFloat, native typing; synthetic IME and accepted scheduler IPC. */
export default async function ({ page, capture, assert }) {
  await page.locator('.agent-notify-chat').click();
  const panel = page.locator('[data-agent-purpose="dispatch"]');
  const editor = panel.locator('[contenteditable="true"]').first();
  const list = panel.locator('.chat-list');
  await editor.waitFor(); await page.waitForTimeout(500);
  assert.equal(await page.locator('.chat-send-flight').count(), 0, 'existing history never plays send flight');
  const geometry = () => panel.evaluate(root => {
    const box = root.getBoundingClientRect();
    const title = document.querySelector('.agent-panel-title-row')?.getBoundingClientRect();
    const wrap = root.querySelector('.agent-chat-composer-wrap');
    const composer = wrap?.getBoundingClientRect();
    const header = root.querySelector('.chat-input-shell .composer-actions-header');
    window.__initialComposerHeader ??= header;
    const slot = header?.getBoundingClientRect();
    const input = root.querySelector('.chat-input-shell')?.getBoundingClientRect();
    const list = root.querySelector('.chat-list');
    const surface = root.matches('.chat-surface-view') ? root : root.querySelector('.chat-surface-view');
    const style = getComputedStyle(surface);
    const tail = [...root.querySelectorAll('.chat-text')].at(-1)?.getBoundingClientRect();
    return { bottom: box.bottom, titleTop: title?.top, composerTop: composer?.top,
      composerHeight: composer?.height, tailBottom: tail?.bottom, slotHeight: slot?.height, inputTop: input?.top,
      overlayHeight: parseFloat(style.getPropertyValue('--composer-overlay-h')),
      filler: parseFloat(style.getPropertyValue('--composer-suggestion-filler')) || 0,
      physicalHeight: wrap?.offsetHeight, headerInside: !!header?.closest('.chat-input-shell'),
      sameHeader: header === window.__initialComposerHeader,
      headerTop: slot?.top, headerBottom: slot?.bottom, inputBottom: input?.bottom,
      externalCapsules: root.querySelectorAll('.composer-reply-slot').length,
      bottomGap: list.scrollHeight - list.clientHeight - list.scrollTop };
  });
  const before = await geometry();
  await capture('empty');
  assert.ok(!before.slotHeight || before.slotHeight < 2, 'empty input has no permanent capsule strip');
  assert.equal(before.externalCapsules, 0, 'no capsule row outside original input card');
  assert.ok(Math.abs(before.overlayHeight - before.physicalHeight) < 2, 'overlay height is actual composer, without scroll reserve');
  assert.ok(before.filler >= 0 && before.filler <= 38, 'suggestion reserve is bounded and scroll-only');
  await list.hover(); await page.mouse.wheel(0, -420); await page.waitForTimeout(250);
  const jump = panel.locator('.chat-jump-bottom-pos'); await jump.waitFor();
  const jumpGeometry = await jump.evaluate(el => {
    const root = el.closest('.chat-surface-view');
    const css = getComputedStyle(root);
    return { bottom: parseFloat(getComputedStyle(el).bottom), overlay: parseFloat(css.getPropertyValue('--composer-overlay-h')),
      gap: parseFloat(css.getPropertyValue('--composer-scroll-gap')) || 24 };
  });
  assert.ok(Math.abs(jumpGeometry.bottom - jumpGeometry.overlay - jumpGeometry.gap) < 2, 'default jump button retains physical composer + original gap placement');
  await capture('history-reading');
  await panel.getByRole('button', { name: '滚动到底部' }).click(); await page.waitForTimeout(350);
  await page.evaluate(() => window.__composerMotion.offer());
  await panel.locator('.composer-actions-header .suggestion-capsule').first().waitFor();
  await capture('suggestions');
  const offered = await geometry();
  assert.ok(offered.headerInside && offered.headerTop >= offered.inputTop - 1 && offered.headerBottom <= offered.inputBottom + 1,
    'suggestions remain inside original input shell header');
  assert.equal(offered.externalCapsules, 0, 'suggestions never become an external capsule');
  assert.ok(offered.sameHeader, 'suggestions reuse the original inside-card header');
  assert.ok(Math.abs(offered.filler - Math.max(0, 38 - offered.slotHeight)) < 2, 'scroll filler subtracts the actually visible original row');
  const stableSlot = (current, label) => {
    assert.ok(Math.abs(current.tailBottom - before.tailBottom) < 2, `${label}: transcript tail stays put (${before.tailBottom} → ${current.tailBottom}, overlay ${current.overlayHeight}, filler ${current.filler})`);
    assert.ok(Math.abs(current.titleTop - before.titleTop) < 2, `${label}: title remains anchored`);
    assert.ok(current.sameHeader, `${label}: original inside-card header keeps its identity`);
    assert.ok(Math.abs(current.overlayHeight - current.physicalHeight) < 2, `${label}: measured overlay remains physical`);
  };
  stableSlot(offered, 'suggestions appear');
  await editor.click();
  await editor.press('Tab');
  assert.equal(await editor.innerText(), '请继续核对这段回复');
  await page.waitForTimeout(350);
  stableSlot(await geometry(), 'accept suggestion');
  await editor.fill('');
  await editor.pressSequentially('Native typing first line');
  await page.waitForTimeout(350);
  stableSlot(await geometry(), 'type one line');

  await page.evaluate(() => {
    window.__composerMotion.setBusy(true);
    window.__resizeSamples = [];
    const wrap = document.querySelector('.agent-chat-composer-wrap');
    const list = document.querySelector('.chat-list');
    const sample = () => {
      window.__resizeSamples.push({ height: wrap.offsetHeight, gap: list.scrollHeight - list.clientHeight - list.scrollTop });
      if (window.__resizeSamples.length < 70) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  for (let line = 2; line <= 6; line += 1) {
    await editor.press('Shift+Enter');
    await editor.pressSequentially(`Line ${line}`);
  }
  await editor.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    el.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '输入法' }));
  });
  assert.equal(await page.evaluate(() => window.__composerMotion.accepted.length), 0, 'composition never sends');
  await editor.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '输入法' })));
  await editor.pressSequentially(' IME committed'); await page.waitForTimeout(450);
  const editing = await geometry(); await capture('editing');
  const resizeFrames = await page.evaluate(() => window.__resizeSamples);
  const resized = resizeFrames.filter(frame => frame.height > before.composerHeight + 3);
  assert.ok(editing.composerHeight > before.composerHeight + 30, 'multiline input actually expands the overlay');
  assert.ok(resized.length >= 3 && Math.max(...resized.map(frame => frame.gap)) < 25, 'active transcript follows the measured composer during motion');
  assert.ok(editing.bottomGap < 2, 'expanded composer keeps transcript at bottom');
  assert.ok(Math.abs(editing.bottom - before.bottom) < 2, 'panel bottom stays anchored');
  assert.ok(Number.isFinite(editing.titleTop) && Number.isFinite(editing.tailBottom), 'title and content geometry measured');
  await page.evaluate(() => {
    window.__flightSamples = []; let count = 0;
    const sample = () => {
      const flight = document.querySelector('.chat-send-flight .chat-text');
      const target = document.querySelector('[data-mid="sent-1"] .chat-text');
      const rect = flight?.getBoundingClientRect(), end = target?.getBoundingClientRect();
      window.__flightSamples.push({ t: performance.now(), flight: rect ? { x: rect.x, y: rect.y } : null,
        target: end ? { x: end.x, y: end.y } : null });
      if (++count < 90) requestAnimationFrame(sample);
    }; requestAnimationFrame(sample);
  });
  await page.evaluate(() => window.__composerMotion.setBusy(false));
  await editor.press('Enter');
  await page.waitForFunction(() => window.__composerMotion.accepted.length === 1);
  await page.locator('[data-mid="sent-1"] .chat-text').waitFor();
  await page.waitForTimeout(1100);
  const samples = await page.evaluate(() => window.__flightSamples);
  const visible = samples.filter(sample => sample.flight);
  assert.ok(visible.length >= 3, 'accepted direct send has visible flight frames');
  assert.ok(Math.abs(visible[0].flight.y - editing.composerTop) < editing.composerHeight + 70, 'flight originates near composer');
  const matched = visible.filter(sample => sample.target);
  assert.ok(matched.length >= 2, 'flight and real matching bubble coexist');
  const distance = sample => Math.hypot(sample.flight.x - sample.target.x, sample.flight.y - sample.target.y);
  const firstDistance = distance(matched[0]);
  const finalDistance = distance(matched.at(-1));
  const flightSpan = matched.at(-1).t - matched[0].t;
  assert.ok(flightSpan >= 100 && finalDistance < Math.max(6, firstDistance * 0.1),
    `flight reaches the user bubble over multiple frames (${firstDistance} → ${finalDistance}px, ${flightSpan}ms)`);
  assert.equal(await page.locator('.chat-send-flight').count(), 0, 'flight removed promptly');
  await capture('accepted');

  // A separate send provides a screenshot without interrupting the trajectory sample.
  await page.evaluate(() => window.__composerMotion.setBusy(false));
  const longChinese = ['这是一条用于检验发送动画**完整气泡宽度**的长中文消息，飞行途中应当保持自然换行，不能挤成每行一个字的竖条。',
    '第二段中文继续验证真实 Markdown 块的排版，发送动画必须展示可读的完整内容，并保持每行足够宽，不能读取跳过内容的占位宽度。',
    '第三段包含另一组较长的中文说明，用于同时检查窄窗口和宽窗口的自然折行，动画中间帧与最终落点必须拥有相同的气泡宽度和行数。'].join('\n\n');
  await editor.fill(longChinese);
  await page.evaluate(() => {
    window.__longFlightFrameBoxes = [];
    const surface = document.querySelector('.chat-surface-view');
    const watcher = new MutationObserver(() => {
      const animation = surface.querySelector('.chat-send-flight .chat-text')?.getAnimations()[0];
      if (!animation) return;
      watcher.disconnect();
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration * 0.35;
      const observe = () => {
        const copy = surface.querySelector('.chat-send-flight .chat-text');
        const target = surface.querySelector('[data-mid="sent-2"] .chat-text');
        const painted = copy && [...copy.children].every(child => child.checkVisibility({ contentVisibilityAuto: true }));
        const rect = copy?.getBoundingClientRect();
        window.__longFlightFrameBoxes.push({ t: performance.now(), width: rect?.width, height: rect?.height,
          layoutWidth: copy?.offsetWidth, painted,
          targetPainted: target?.checkVisibility({ contentVisibilityAuto: true }) });
        if (copy && window.__longFlightFrameBoxes.length < 12) requestAnimationFrame(observe);
      }; requestAnimationFrame(observe);
    });
    watcher.observe(surface, { childList: true });
  });
  await editor.press('Enter');
  await page.locator('.chat-send-flight').waitFor({ state: 'attached' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const longFlight = await page.evaluate(() => {
    const measure = node => {
      if (!node) return null;
      // Record skipped content before any range/rect read can realize auto content.
      const painted = node.checkVisibility({ contentVisibilityAuto: true });
      const rect = node.getBoundingClientRect(), css = getComputedStyle(node);
      const textRects = [];
      // Text-node ranges count rendered lines without counting paragraph boxes.
      if (painted) {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const range = document.createRange(); range.selectNodeContents(walker.currentNode);
          textRects.push(...[...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0));
        }
      }
      const lines = [...new Set(textRects.map(rect => Math.round(rect.top * 2) / 2))];
      return { painted, width: rect.width, height: rect.height, layoutWidth: node.offsetWidth, layoutHeight: node.offsetHeight,
        cssWidth: css.width, lineHeight: css.lineHeight, lines: lines.length,
        longestLine: Math.max(0, ...textRects.map(rect => rect.width)), text: node.textContent,
        overflow: node.scrollWidth - node.clientWidth };
    };
    const flight = measure(document.querySelector('.chat-send-flight .chat-text'));
    const target = measure(document.querySelector('[data-mid="sent-2"] .chat-text'));
    return { flight, target, frameBoxes: [...window.__longFlightFrameBoxes] };
  });
  await capture('flight-long-chinese-mid', { animations: 'allow' });
  assert.ok(longFlight.flight?.painted, 'intermediate flight has real visible content, not an auto-content placeholder');
  assert.equal(longFlight.flight.text.replace(/\s/g, ''), longChinese.replace(/\*\*/g, '').replace(/\s/g, ''), 'flying bubble contains the complete long Chinese send');
  assert.ok(longFlight.flight.layoutWidth >= 180 && longFlight.flight.longestLine >= 130,
    `long Chinese flight retains readable line width: ${JSON.stringify(longFlight)}`);
  assert.ok(longFlight.flight.lines >= 2 && longFlight.flight.lines <= 20 && longFlight.flight.overflow < 2,
    `flight wraps into readable lines without horizontal clipping: ${JSON.stringify(longFlight)}`);
  await page.locator('.chat-send-flight').waitFor({ state: 'detached' });
  const landed = await page.locator('[data-mid="sent-2"] .chat-text').evaluate(node => {
    const rect = node.getBoundingClientRect();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), textRects = [];
    while (walker.nextNode()) { const range = document.createRange(); range.selectNodeContents(walker.currentNode);
      textRects.push(...[...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)); }
    return { width: rect.width, height: rect.height, layoutWidth: node.offsetWidth, layoutHeight: node.offsetHeight,
      lines: new Set(textRects.map(rect => Math.round(rect.top * 2) / 2)).size };
  });
  assert.ok(longFlight.frameBoxes.length >= 2 && longFlight.frameBoxes.every(frame => frame.painted &&
    Math.abs(frame.layoutWidth - landed.layoutWidth) <= 2),
  `first rendered frames keep all blocks visible at the landing width: ${JSON.stringify({ frames: longFlight.frameBoxes, landed })}`);
  assert.ok(Math.abs(longFlight.flight.layoutWidth - landed.layoutWidth) <= 2,
    `flight layout matches fully painted landing width: ${JSON.stringify({ longFlight, landed })}`);
  assert.ok(Math.abs(longFlight.flight.layoutHeight - landed.layoutHeight) <= 2,
    `flight layout matches fully painted landing height: ${JSON.stringify({ longFlight, landed })}`);
  assert.ok(Math.abs(longFlight.flight.lines - landed.lines) <= 1,
    `flight preserves final bubble line count: ${JSON.stringify({ longFlight, landed })}`);
  console.log(JSON.stringify({ longChineseFlight: longFlight, landed }));
  await page.evaluate(() => { window.__composerMotion.setBusy(false); window.__composerMotion.reduced(); });
  await editor.fill('Reduced motion direct send'); await editor.press('Enter');
  await page.waitForFunction(() => window.__composerMotion.accepted.length === 3);
  assert.equal(await page.locator('.chat-send-flight').count(), 0, 'reduced motion skips flight');
  const after = await geometry();
  assert.ok(after.bottomGap < 2, 'accepted send returns to bottom');
  console.log(JSON.stringify({ before, editing, after, flightFrames: visible.length,
    flightStart: firstDistance, flightEnd: finalDistance, flightSpan, resizeMaxGap: Math.max(...resized.map(frame => frame.gap)) }));
  await capture('reduced');
  await page.evaluate(() => window.__composerMotion.offerQuestion());
  const questionCard = panel.locator('[data-mid="ask-visual-card"] .ac-uq');
  await questionCard.waitFor({ state: 'visible' });
  await questionCard.getByText('接下来希望如何处理？', { exact: true }).waitFor();
  await questionCard.getByText('继续核对', { exact: true }).waitFor();
  await questionCard.getByText('稍后处理', { exact: true }).waitFor();
  const cardGeometry = await questionCard.evaluate(card => {
    const box = card.getBoundingClientRect();
    const list = card.closest('.chat-list').getBoundingClientRect();
    const composer = card.closest('.chat-surface-view').querySelector('.agent-chat-composer-wrap').getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, width: box.width, viewportTop: list.top, composerTop: composer.top };
  });
  assert.ok(cardGeometry.width > 150 && cardGeometry.top >= cardGeometry.viewportTop - 2 && cardGeometry.bottom <= cardGeometry.composerTop + 2,
    `pure pending question is readable above composer: ${JSON.stringify(cardGeometry)}`);
  assert.equal(await panel.locator('[data-mid="ask-visual-card"] .chat-pending-lite').count(), 0,
    'pending card never becomes a blank avatar plus waiting placeholder');
  await capture('pending-question-no-parts');
}
