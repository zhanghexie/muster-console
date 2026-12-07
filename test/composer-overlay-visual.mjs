/** Scroll real chat content under the composer and compare the painted edges. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { acquireTestLease } from './helpers/lease.mjs';

const root = path.resolve(import.meta.dirname, '..');
const release = acquireTestLease(root);
const output = process.env.COMPOSER_OVERLAY_SCREENSHOTS;
let browser;

try {
  const bundle = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import './.agents/skills/ui-verification/assets/fixture-api';
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import './src/renderer/src/i18n';
      import { StoreProvider } from './src/renderer/src/store';
      import { ChatSurfaceView } from './src/renderer/src/chatSurface/ChatSurfaceView';
      import { applyTheme } from './src/renderer/src/theme';
      import { builtinTheme } from './src/shared/theme';
      import type { ChatSurface } from './src/shared/chatSurface';

      const { theme, suggestions } = (window as any).fixtureSettings;
      applyTheme(builtinTheme(theme)!);
      const snapshot = {
        messages: [{
          id: 'example', role: 'assistant', ts: Date.now(),
          suggestedReplies: suggestions ? ['把第一个方案详细展开', '顺手比较第二个方案', '继续聊聊还有什么选择'] : undefined,
          parts: [{ kind: 'text', text: Array.from({ length: 40 }, (_, i) =>
            '第 ' + (i + 1) + ' 段。先说明自己的感受和需要，同时给对方留出回应的空间。').join('\\n\\n') }]
        }],
        busy: false, queuedCount: 0, queuedItems: [], mode: null, preset: null, status: null
      };
      const surface: ChatSurface = {
        sessionId: 'overlay-fixture', caps: { surfaceKind: 'gui-session', draftKey: 'overlay-fixture' },
        subscribe: () => () => {}, getSnapshot: () => snapshot,
        actions: { send: async () => true, stop() {}, clear: async () => {}, retry() {}, cancelQueued() {} }
      };
      createRoot(document.getElementById('root')!).render(
        <StoreProvider><main className="agent-chat-view">
          <ChatSurfaceView surface={surface} findEnabled={false} />
        </main></StoreProvider>);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'dataurl', '.webp': 'dataurl', '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{ "url": "https://fixture.invalid/" }' }
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE,
    ignoreDefaultArgs: ['--hide-scrollbars']
  });
  if (output) await fs.mkdir(output, { recursive: true });

  for (const [theme, width, height, noGutter, suggestions] of [
    ['dark', 534, 440, true, false],
    ['light', 390, 440, true, false],
    ['dark', 650, 710, true, true],
    ['dark', 920, 440, false, false]
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const label = `${theme}-${width}`;
    await page.route('**/*', route => route.abort());
    await page.setContent('<div id="root"></div>');
    for (const name of ['base', 'float', 'agent-chat', 'markdown', 'chat']) {
      await page.addStyleTag({ path: path.join(root, 'src/renderer/src/styles', name + '.css') });
    }
    await page.addStyleTag({ content: `
      #root { height: 100vh; background: var(--surface-canvas); }
      ${noGutter ? '.chat-list { scrollbar-width: none; }' : ''}
    ` });
    await page.evaluate(settings => { window.fixtureSettings = settings; }, { theme, suggestions });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const list = page.locator('.chat-list');
    const column = list.locator('.agent-chat-col');
    const input = page.locator('.chat-input-shell');
    await input.waitFor();
    await page.waitForFunction(() => {
      const surface = document.querySelector('.chat-surface-view');
      const wrap = surface.querySelector('.agent-chat-composer-wrap');
      return parseFloat(surface.style.getPropertyValue('--composer-overlay-h')) === wrap.offsetHeight;
    });
    const originalScroll = await list.evaluate(el => el.scrollTop);
    await page.mouse.move(60, 100);
    await page.mouse.wheel(0, -480);
    await page.waitForFunction(top => document.querySelector('.chat-list').scrollTop < top, originalScroll);
    const view = await list.boundingBox();
    const box = await input.boundingBox();
    const bounds = await column.boundingBox();
    const top = Math.ceil(box.y);
    const left = Math.ceil(bounds.x);
    const right = Math.floor(bounds.x + bounds.width) - 1;
    if (output) {
      await page.screenshot({ path: path.join(output, label + '.png'), animations: 'disabled', caret: 'hide' });
    }
    assert.equal(box.width, Math.min(772, view.width - 28), `${label}: composer keeps its existing width`);
    assert.equal(view.y + view.height - box.y - box.height, 14, `${label}: composer keeps its 14px bottom inset`);
    assert.equal(await page.locator('.composer-reply-suggestions').count(), suggestions ? 1 : 0, `${label}: suggestion row state`);
    assert.equal(box.height, suggestions ? 150 : 112, `${label}: composer height follows its content`);
    assert.equal(bounds.x + bounds.width / 2, box.x + box.width / 2, `${label}: the two columns share a center`);
    assert.ok(bounds.x - box.x >= 6, `${label}: composer must extend 6px past the transcript on both sides`);

    // Paint across the column to test coverage independently of glyph widths.
    await page.addStyleTag({ content: '.agent-chat-col { background: rgb(0, 170, 90); }' });
    const pixels = async () => {
      const screenshot = await page.screenshot({ animations: 'disabled', caret: 'hide' });
      return sharp(screenshot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    };
    const withInk = await pixels();
    // Clear the ink while leaving message layout and the scroll position intact.
    const hideMessages = await page.addStyleTag({ content: '.agent-chat-col { visibility: hidden; }' });
    const background = await pixels();
    await hideMessages.evaluate(el => el.remove());
    const pixel = (image, x, y) => {
      const offset = (y * image.info.width + x) * image.info.channels;
      return image.data.subarray(offset, offset + image.info.channels);
    };
    for (const x of [left, right]) {
      assert.notDeepEqual(pixel(withInk, x, top - 4), pixel(background, x, top - 4), `${label}: ink must reach x=${x} above the composer`);
      for (const y of [top + 8, top + 35, Math.floor(box.y + box.height + 4)]) {
        assert.deepEqual(pixel(withInk, x, y), pixel(background, x, y), `${label}: transcript ink bled through at (${x}, ${y})`);
      }
    }
    await page.close();
  }
  console.log('composer overlay: card dimensions, column alignment and scroll coverage verified');
} finally {
  await browser?.close();
  release();
}
