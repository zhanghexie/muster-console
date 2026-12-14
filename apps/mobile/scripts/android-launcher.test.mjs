import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PNG } from 'pngjs';
import config from '../app.config.ts';

test('Android adaptive foreground keeps the full orbit and nodes in the launcher safe circle', () => {
  const { foregroundImage, backgroundColor } = config.android.adaptiveIcon;
  const foreground = new URL(foregroundImage, new URL('../', import.meta.url));
  const { data, width, height } = PNG.sync.read(readFileSync(foreground));
  assert.equal(width, height);
  const channels = 4;

  let furthest = 0;
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  let accentVisible = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      if (!data[offset + 3]) continue;
      furthest = Math.max(furthest, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2));
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      accentVisible ||= data[offset] === 69 && data[offset + 1] === 208 && data[offset + 2] === 160 && data[offset + 3] === 255;
    }
  }

  const pixelsPerDp = width / 108;
  assert.ok(furthest <= 33 * pixelsPerDp, 'foreground overflows the centered 66 dp safe circle');
  assert.ok(maxX - minX + 1 >= 48 * pixelsPerDp && maxY - minY + 1 >= 48 * pixelsPerDp,
    'launcher mark is too small');
  assert.ok(accentVisible, 'orbit brand accent is missing');
  assert.equal(backgroundColor, '#101010');
  assert.equal(config.ios.icon ?? config.icon, '../../build/icon.png');
  assert.equal(config.android.icon ?? config.icon, '../../build/icon.png');
});

test('iOS permission prompts include the same localized purpose keys in Chinese and English', () => {
  const english = config.locales.en.ios;
  const chinese = config.locales['zh-Hans'].ios;
  for (const key of ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSLocalNetworkUsageDescription']) {
    assert.match(english[key], /[A-Za-z]/);
    assert.doesNotMatch(english[key], /\p{Script=Han}/u);
    assert.match(chinese[key], /\p{Script=Han}/u);
    assert.equal(config.ios.infoPlist[key], english[key]);
  }
});
