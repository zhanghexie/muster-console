/** Geometry regression for production BoardCard and board.css; no visual acceptance. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { launchFixtureChromium, prepareFixtureFonts } from '../.agents/skills/ui-verification/scripts/chromium-fixture.mjs';
import { acquireTestLease } from './helpers/lease.mjs';
const root = process.cwd();
const styleDir = path.join(root, 'src/renderer/src/styles');
const release = acquireTestLease(root);
const longReply = '当前目录是 `/Users/fixture/Muster/VeryLongWorkspaceFolderWithoutAnySpacesOrSeparators/session`，你有具体想做的吗？';
let browser;
try {
  const bundle = await build({ stdin: { resolveDir: root, loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import './src/renderer/src/i18n';
    import { BoardCard } from './src/renderer/src/panels/BoardCard';
    window.api = { on: () => () => {} } as any;
    const common = { runtimeLabel:'Codex', relTimeTs:Date.now(), isActive:false, onSelect:()=>{}, onContextMenu:()=>{}, onArchive:()=>{} };
    createRoot(document.getElementById('root')!).render(<div className="board-status-body">
      <BoardCard {...common} sessionId="archive" name="归档会话标题" status="exited" liveLabel="已完成" branch="ao/test" orphanWorktree archived />
      <BoardCard {...common} sessionId="review" name="待验收会话标题" status="waiting" reviewable />
      <BoardCard {...common} sessionId="idle" name="空闲会话标题" status="idle" replyPreview="真实助手输出正文" />
      <BoardCard {...common} sessionId="long-reply" name="长路径预览" status="idle" replyPreview={${JSON.stringify(longReply)}} />
    </div>);
  ` }, bundle: true, write: false, loader: { '.css': 'empty' }, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"http://localhost/fixture.js"' } });
  const installFontRoutes = await prepareFixtureFonts(path.join(styleDir, 'base.css'));
  browser = await launchFixtureChromium();
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await installFontRoutes(page.context());
  await page.setContent('<div id="root"></div>');
  for (const name of ['base', 'left', 'board', 'markdown']) await page.addStyleTag({ path: path.join(styleDir, name + '.css') });
  await page.addStyleTag({ content: 'body { margin: 20px; } .board-card { margin: 8px 0; }' });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const cards = page.locator('.board-status-body .board-card');
  await cards.first().waitFor();
  await page.getByText('真实助手输出正文').waitFor();
  const preview = cards.filter({ hasText: '长路径预览' }).locator('.board-card-output');
  assert.equal(await preview.locator('code').textContent(), longReply.split('`')[1]);
  assert.equal(await preview.textContent(), longReply.replaceAll('`', ''));
  await page.evaluate(() => document.fonts.ready);
  for (const width of [220, 330]) {
    await page.locator('.board-status-body').evaluate((el, w) => { el.style.width = w + 'px'; }, width);
    const replyFits = await preview.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = Array.from(range.getClientRects());
      // A font's glyph box can overhang its line box by pixels. The clamped
      // third line is still in Range rects, with its center below the clip.
      const visible = lines.filter(line => (line.top + line.bottom) / 2 < bounds.bottom);
      const css = getComputedStyle(el);
      const lineHeight = Number.parseFloat(css.lineHeight);
      return lines.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1) &&
        el.scrollWidth <= el.clientWidth && css.overflow === 'hidden' &&
        new Set(visible.map(line => Math.floor(((line.top + line.bottom) / 2 - bounds.top) / lineHeight))).size === 2 && visible.length < lines.length &&
        visible.every(line => line.bottom <= bounds.bottom + 1) &&
        bounds.height <= 2 * lineHeight + 1;
    });
    assert.ok(replyFits, `width ${width}: reply text crossed the card's content bounds`);
    for (let i = 0; i < await cards.count(); i++) {
      const card = cards.nth(i);
      await page.mouse.move(750, 550);
      const before = await card.boundingBox();
      await card.hover();
      const during = await card.boundingBox();
      assert.equal(during.height, before.height, `card ${i}, width ${width}: hover changed height`);
      assert.equal(await card.locator('.session-archive-btn').evaluate(el => getComputedStyle(el).visibility), 'visible');
      await card.locator('.session-reltime').waitFor({ state: 'hidden', timeout: 2000 });
      assert.equal(await card.locator('.board-card-toolbar, .board-card-more-btn, .board-card-actions').count(), 0);
      await page.mouse.move(750, 550);
      await card.locator('.board-card-name').focus();
      const focused = await card.boundingBox();
      assert.equal(focused.height, before.height, `card ${i}, width ${width}: focus changed height`);
      await page.locator('body').evaluate(el => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    }
  }
  console.log('BoardCard reply text fits, and hover and focus keep card height at 220px and 330px widths.');
} finally {
  try { await browser?.close(); }
  finally { release(); }
}
