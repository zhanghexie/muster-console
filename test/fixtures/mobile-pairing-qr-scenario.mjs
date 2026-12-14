import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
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
  const payload = new TextDecoder().decode(code.bytes);
  assert.equal(payload, link, `${state}: decoded invite differs`);
  const version = Number(JSON.parse(code.extra).Version);
  const modules = 17 + 4 * version;
  const pitch = Math.min(width, height) / (modules + 8);
  assert.ok(version >= 1 && version <= 8, `${state}: QR exceeds version 8`);
  assert.ok(Buffer.byteLength(payload) <= 190, `${state}: QR payload exceeds 190 bytes`);
  const url = new URL(payload);
  const key = state.includes('regional') ? 'routes' : 'address';
  assert.deepEqual([...url.searchParams.keys()], [key, 'pairingId', 'exchangeToken']);
  if (key === 'routes') assert.equal(url.searchParams.get(key), 'cf,cn,http://192.168.1.37:7950');
  console.log(JSON.stringify({ state, width, height, version, modules, pitch, payloadBytes: Buffer.byteLength(payload), payload }));
  return version;
}

function assertQuietZone(assert, { data, width, height }, version, state) {
  const modules = 17 + 4 * version;
  const quiet = Math.floor(width * 4 / (modules + 8));
  // A fractional locator edge can include a background pixel in the screenshot.
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (x >= quiet && x < width - quiet && y >= quiet && y < height - quiet) continue;
      const pixel = (y * width + x) * 4;
      assert.ok(Math.min(data[pixel], data[pixel + 1], data[pixel + 2], data[pixel + 3]) >= 245,
        `${state}: missing four-module white quiet zone`);
    }
  }
}

export default async function ({ page, theme, width, capture, assert }) {
  await page.clock.setFixedTime(1_899_999_880_000);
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
  assert.equal((await inline.boundingBox()).width, 240, `${inlineState}: expected 240 CSS px preview`);
  assert.ok(inlineResult.width / (17 + 4 * version + 8) >= 4, `${inlineState}: less than four pixels per module`);
  assertQuietZone(assert, inlineResult, version, inlineState);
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

  await page.evaluate(src => {
    window.__uiFixture.route = 'regional';
    window.__uiFixture.qrDataUrl = src;
  }, await renderMobilePairingQr(links.regional));
  await page.getByRole('button', { name: '重新生成配对码' }).click();
  await expect(page.getByRole('textbox', { name: '手机配对链接' })).toHaveValue(links.regional);
  await page.mouse.move(0, 0);
  if (width === 390) await capture('regional-inline');
  const regionalBitmap = await inline.screenshot({ animations: 'disabled' });
  const regional = await scan(sharp(regionalBitmap));
  const label = theme + '/' + width + ' regional';
  const regionalVersion = assertScanned(assert, regional, links.regional, label);
  assertQuietZone(assert, regional, regionalVersion, label);
  assertScanned(assert, await scan(sharp(regionalBitmap).resize(180, 180).blur(0.5)), links.regional, label + ' downsampled');
  await trigger.click();
  await expect(close).toBeFocused();
  const regionalLarge = await scan(sharp(await dialog.getByRole('img', { name }).screenshot({ animations: 'disabled' })));
  assert.equal(assertScanned(assert, regionalLarge, links.regional, label + ' enlarged'), regionalVersion);
  assertQuietZone(assert, regionalLarge, regionalVersion, label + ' enlarged');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Exercise the displayed LAN code as well as the public signaling code.
  if (theme === 'light' && width === 780) {
    await page.evaluate(src => {
      window.__uiFixture.route = 'lan';
      window.__uiFixture.qrDataUrl = src;
    }, await renderMobilePairingQr(links.lan));
    await page.getByRole('button', { name: '重新生成配对码' }).click();
    await expect(page.getByRole('textbox', { name: '手机配对链接' })).toHaveValue(links.lan);
    await page.mouse.move(0, 0);
    await capture('lan-inline');
    const result = await scan(sharp(await inline.screenshot({ animations: 'disabled' })));
    const lanVersion = assertScanned(assert, result, links.lan, 'light/780 lan-inline');
    assertQuietZone(assert, result, lanVersion, 'light/780 lan-inline');
    assert.ok(result.width / (17 + 4 * lanVersion + 8) >= 4);
  }
}
