// The Afterglow site must not regress to a Chromium-only or isolated-window recording.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { checkCanvasLayout, checkMacFrame } from '../apps/website/capture-check.mjs';

for (const locale of ['zh', 'en']) {
  const dir = new URL('../docs/media/readme/' + locale + '/', import.meta.url);
  for (const name of ['festival-mail.png', 'festival-memory.png', 'festival-mail.gif', 'festival-screen.gif',
    'browser-home.gif', 'agent-browser.gif']) {
    const file = fileURLToPath(new URL(name, dir));
    await checkMacFrame(file);
    if (name.endsWith('.gif')) {
      const { pages } = await sharp(file).metadata();
      assert.ok(pages > 1);
      await checkMacFrame(file, file + ' middle', Math.floor(pages / 2));
    }
  }
  await checkMacFrame(fileURLToPath(new URL('../apps/website/media/' + locale + '/preview.png', import.meta.url)));
}

// Reproduce each failure independently on a copy of the actual recorded title bar.
const source = new URL('../docs/media/readme/zh/festival-mail.png', import.meta.url);
const header = await sharp(fileURLToPath(source))
  .extract({ left: 0, top: 0, width: 1440, height: 36 }).ensureAlpha().raw().toBuffer();

async function badStrip(start, end, color) {
  const bytes = Buffer.from(header);
  for (let row = 0; row < 36; row++) {
    bytes.fill(Buffer.from(color), (row * 1440 + start) * 4, (row * 1440 + end) * 4);
  }
  return sharp(bytes, { raw: { width: 1440, height: 36, channels: 4 } }).png().toBuffer();
}
await assert.rejects(checkMacFrame(await badStrip(0, 1440, [65, 72, 97, 71]), 'web contents'), /translucent/);
await assert.rejects(checkMacFrame(await badStrip(0, 78, [67, 69, 78, 255]), 'no controls'), /red window control/);
await assert.rejects(checkMacFrame(await badStrip(57, 74, [193, 166, 76, 255]), 'palette loss'), /green window control/);
await assert.rejects(checkMacFrame(await badStrip(340, 1350, [67, 69, 78, 255]), 'isolated window'), /flat title bar/);

// On the new overview shots the app's dimming scrim intentionally covers the
// frame. Even there the three native buttons must survive resizing and encoding.
for (const locale of ['en', 'zh']) {
  const dir = new URL('../docs/media/readme/' + locale + '/', import.meta.url);
  for (const name of ['workspaces.gif', 'workflow.gif', 'board.gif', 'canvas-handoff.gif',
    'little-things.gif', 'switch-project.gif', 'shared-todo.gif', 'expert.gif']) {
    const file = fileURLToPath(new URL(name, dir));
    const { pages } = await sharp(file).metadata();
    assert.ok(pages > 1);
    await checkMacFrame(file, file + ' middle', Math.floor(pages / 2), true);
    if (name === 'board.gif') await checkCanvasLayout(file, pages-1);
    if (name === 'canvas-handoff.gif') await checkCanvasLayout(file);
  }
}
console.log('Website captures passed, including four negative controls.');
