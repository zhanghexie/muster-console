import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { renderMobilePairingQr } from '../../src/main/mobileRemote/pairingQr.ts';

prepareZXingModule({ overrides: {
  wasmBinary: readFileSync(new URL(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')))
} });

async function scan(image) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const [code] = await readBarcodes({ data, width: info.width, height: info.height }, { formats: ['QRCode'] });
  return { code, data, width: info.width, height: info.height };
}

function assertScanned(assert, result, link, state) {
  const { code, width, height } = result;
  assert.ok(code?.isValid, `${state}: ZXing could not decode the ${width}×${height} bitmap`);
  assert.equal(new TextDecoder().decode(code.bytes), link, `${state}: decoded invite differs`);
  const version = Number(JSON.parse(code.extra).Version);
  console.log(`${state}: decoded ${width}×${height} bitmap, v${version} (${17 + 4 * version}×${17 + 4 * version} modules)`);
  return version;
}

function assertQuietZone(assert, { data, width, height }, version, state) {
  const modules = 17 + 4 * version;
  const quiet = Math.floor(width * 4 / (modules + 8));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= quiet && x < width - quiet && y >= quiet && y < height - quiet) continue;
      const pixel = (y * width + x) * 4;
      assert.ok(Math.min(data[pixel], data[pixel + 1], data[pixel + 2], data[pixel + 3]) >= 245,
        `${state}: missing four-module white quiet zone`);
    }
  }
}

export default async function ({ page, theme, width, capture, assert }) {
  await page.clock.setFixedTime(1_899_999_400_000);
  const links = await page.evaluate(() => window.__uiFixture.links);
  const link = links.official;
  await page.evaluate(src => { window.__uiFixture.qrDataUrl = src; }, await renderMobilePairingQr(link));
  const generate = page.getByRole('button', { name: '生成配对码' });
  await expect(generate).toBeEnabled();
  await generate.click();
  const name = '手机 App 配对二维码';
  const inline = page.getByRole('img', { name });
  await inline.waitFor();
  await page.mouse.move(0, 0);
  await capture('inline');
  const inlineBitmap = await inline.screenshot({ animations: 'disabled' });
  const inlineState = `${theme}/${width} inline`;
  const inlineResult = await scan(sharp(inlineBitmap));
  const version = assertScanned(assert, inlineResult, link, inlineState);
  assert.ok(version < QRCode.create(link).version, `${inlineState}: pairing QR is as dense as the old M symbol`);
  assertScanned(assert, await scan(sharp(inlineBitmap).resize(180, 180).blur(0.5)), link, `${inlineState} downsampled`);

  const trigger = page.getByRole('button', { name: '放大二维码' });
  const dialog = page.getByRole('dialog', { name });
  const close = dialog.getByRole('button', { name: '关闭' });
  // Start with a real pointer click and use the keyboard to reopen after Escape.
  await trigger.click();
  await expect(close).toBeFocused();
  await page.mouse.move(0, 0);
  await capture('enlarged');
  const enlarged = await scan(sharp(await dialog.getByRole('img', { name }).screenshot({ animations: 'disabled' })));
  const enlargedState = `${theme}/${width} enlarged`;
  const enlargedVersion = assertScanned(assert, enlarged, link, enlargedState);
  assert.equal(enlargedVersion, version, `${enlargedState}: enlarged code uses a different symbol version`);
  assert.ok(enlarged.width >= inlineResult.width + 60, `${enlargedState}: image did not enlarge`);
  assertQuietZone(assert, enlarged, enlargedVersion, enlargedState);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await page.mouse.click(4, 4);
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Space');
  await close.click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  assert.equal(await page.evaluate(() => window.__uiFixture.createInviteCalls), 1);

  // Production PNGs for LAN-only and multi-interface invites must also decode byte for byte.
  if (theme === 'light' && width === 780) {
    for (const [name, invite] of Object.entries({ lan: links.lan, multiRoute: links.multiRoute })) {
      const png = Buffer.from((await renderMobilePairingQr(invite)).split(',')[1], 'base64');
      const result = await scan(sharp(png));
      const version = assertScanned(assert, result, invite, name);
      assert.ok(version < QRCode.create(invite).version, `${name}: invite did not get a smaller QR version`);
      assertQuietZone(assert, result, version, name);
    }
  }
}
