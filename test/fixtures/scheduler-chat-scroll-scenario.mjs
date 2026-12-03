/** Production AgentFloat; real Chromium wheel input, synthetic paged scheduler IPC. */
export default async function ({ page, capture, assert }) {
  const open = page.locator('.agent-notify-chat').first();
  await open.waitFor();
  for (const label of ['first-open', 'reopen']) {
    await page.evaluate(() => {
      window.__firstDiagramCommit = null;
      window.__diagramCommitObserver?.disconnect();
      window.__diagramCommitObserver = new MutationObserver(() => {
        if (window.__firstDiagramCommit) return;
        const root = document.querySelector('[data-agent-purpose="dispatch"]');
        if (!root) return;
        const diagram = root.querySelector('.md-mermaid, .md-mermaid-fallback');
        if (diagram) window.__firstDiagramCommit = { warm: !!diagram.querySelector('svg'), kind: diagram.className };
      });
      window.__diagramCommitObserver.observe(document.body, { childList: true, subtree: true });
    });
    await open.click();
    const list = page.locator('[data-agent-purpose="dispatch"] .chat-list');
    await list.waitFor();
    if (label === 'reopen') {
      await page.waitForFunction(() => window.__firstDiagramCommit !== null);
      assert.ok(await page.evaluate(() => window.__firstDiagramCommit?.warm), 'reopen: first diagram commit uses warm SVG');
    }
    await page.waitForTimeout(450);
    assert.ok(await list.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2), `${label}: tail`);
    assert.ok(await list.locator('.md-mermaid svg').count() > 0, `${label}: Mermaid realized`);
    await capture(label);
    await list.hover();
    await page.evaluate(() => {
      const root = document.querySelector('[data-agent-purpose="dispatch"] .chat-list');
      window.__schedulerWheelSamples = [];
      let running = true;
      window.__stopSchedulerWheelSample = () => { running = false; };
      const frame = () => {
        const rect = root.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 48);
        const witness = hit?.closest('[data-mid]');
        window.__schedulerWheelSamples.push({ t: performance.now(), top: root.scrollTop, id: witness?.getAttribute('data-mid'), y: witness?.getBoundingClientRect().top });
        if (running) requestAnimationFrame(frame);
      }; requestAnimationFrame(frame);
    });
    for (let i = 0; i < 16; i += 1) {
      await page.mouse.wheel(0, -90);
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(450);
    const samples = await page.evaluate(() => { window.__stopSchedulerWheelSample(); return window.__schedulerWheelSamples; });
    const reversals = samples.slice(1).filter((b, i) => { const a = samples[i]; return a.id && a.id === b.id && b.y < a.y - 2; });
    console.log(JSON.stringify({ label, sampleCount: samples.length, reversals }));
    await capture(`${label}-wheel-stop`);
    const stop = samples.filter(sample => sample.t >= samples.at(-1).t - 200);
    assert.ok(stop.length >= 5 && stop[0].id, `${label}: final stop window has visible witness`);
    assert.ok(stop.every(sample => sample.id === stop[0].id && Math.abs(sample.y - stop[0].y) <= 1), `${label}: final 200ms has no late drift`);
    assert.ok(samples.at(-1).top < samples[0].top - 500, `${label}: real native wheels moved history`);
    assert.equal(reversals.length, 0, `${label}: upward wheel must not reverse stable visible witness`);
    if (label === 'reopen') {
      const readAnchor = () => list.evaluate(root => {
        const r = root.getBoundingClientRect();
        const node = document.elementFromPoint(r.left + r.width / 2, r.top + 48)?.closest('[data-mid]');
        return { id: node?.getAttribute('data-mid'), offset: node ? node.getBoundingClientRect().top - r.top : null };
      });
      const before = await readAnchor();
      assert.ok(before.id, 'history reopen has a visible message anchor');
      await page.locator('.agent-panel-title-row button').last().click(); await page.waitForTimeout(250);
      await open.click(); await list.waitFor();
      await page.waitForTimeout(450);
      const after = await readAnchor();
      console.log(JSON.stringify({ label: 'history-reopen', before, after }));
      await capture('history-reopen');
      assert.equal(after.id, before.id, 'history reopen retains visible message');
      assert.ok(Math.abs(after.offset - before.offset) <= 2, 'history reopen retains visible offset within 2px');
    }
    await page.getByRole('button', { name: '滚动到底部' }).click(); await page.waitForTimeout(400);
    await page.locator('.agent-panel-title-row button').last().click(); await page.waitForTimeout(250);
  }
}
