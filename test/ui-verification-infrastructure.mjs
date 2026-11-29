/** Exercise fixture setup and teardown without a desktop browser or an external CDN. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { chromium } from 'playwright-core';
import { closeFixtureServer, launchFixtureChromium, listenFixtureServer, prepareFixtureFonts } from '../.agents/skills/ui-verification/scripts/chromium-fixture.mjs';

const tempRoot = path.resolve(os.tmpdir());
const directory = await fs.mkdtemp(path.join(tempRoot, 'ma-ui-fixture-test-'));
const server = createServer((_request, response) => {
  response.writeHead(200);
  response.flushHeaders(); // Keep the response open to test forced connection cleanup.
});
const otherServer = createServer();

try {
  const messages = mock.method(console, 'warn', () => {});
  const browser = {};
  let launchCount = 0;
  const launch = mock.method(chromium, 'launch', async () => {
    if (++launchCount === 1) throw new Error('first launch exited before ready');
    return browser;
  });
  assert.equal(await launchFixtureChromium({ executablePath: '', showScrollbars: true }), browser);
  assert.equal(launch.mock.calls.length, 2);
  for (const call of launch.mock.calls) {
    assert.deepEqual(call.arguments[0], {
      headless: true, timeout: 12_000, executablePath: undefined, ignoreDefaultArgs: ['--hide-scrollbars']
    });
  }
  await assert.rejects(launchFixtureChromium({ executablePath: path.join(directory, 'missing-browser') }), { code: 'ENOENT' });
  assert.equal(launch.mock.calls.length, 2, 'An invalid explicit browser cannot fall back to the default');
  assert.match(String(messages.mock.calls[0].arguments[1]), /exited before ready/);

  const font = 'https://www.oppo.com/content/dam/statics/fonts/cn/OPPOSans3.0cn-Regular.woff2';
  const styles = path.join(directory, 'base.css');
  await fs.writeFile(styles, `@font-face { font-family: "OPPO Sans"; src: url('${font}'); }`);
  const bytes = Buffer.alloc(48); // Only the transport header is exercised here.
  bytes.write('wOF2');
  bytes.writeUInt32BE(bytes.length, 8);
  let downloads = 0;
  const fetchFont = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, font);
    assert.ok(options.signal instanceof AbortSignal);
    if (++downloads === 1) throw new TypeError('temporary CDN failure');
    return new Response(bytes);
  });
  const install = await prepareFixtureFonts(styles);
  for (let i = 0; i < 2; i++) {
    await install({
      async route(matches, fulfill) {
        assert.equal(matches(new URL(font)), true);
        assert.equal(matches(new URL('https://example.test/other.woff2')), false);
        await fulfill({
          request: () => ({ url: () => font }),
          fulfill: response => assert.deepEqual(response, {
            status: 200, contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: bytes
          })
        });
      }
    });
  }
  assert.equal(downloads, 2, 'Cases reuse the successful production font bytes');
  assert.match(String(messages.mock.calls[1].arguments[1]), /temporary CDN failure/);
  fetchFont.mock.mockImplementation(async () => new Response('not a font'));
  await assert.rejects(prepareFixtureFonts(styles), /Invalid WOFF2 response/);
  assert.equal(fetchFont.mock.calls.length, 4, 'A broken dependency still fails after the retry');
  fetchFont.mock.restore();

  const [origin, otherOrigin] = await Promise.all([listenFixtureServer(server), listenFixtureServer(otherServer)]);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(origin, otherOrigin);
  const response = await fetch(origin, { signal: AbortSignal.timeout(5000) });
  await Promise.all([assert.rejects(response.text(), { name: 'TypeError' }), closeFixtureServer(server)]);
  assert.equal(server.listening, false);
  assert.equal(otherServer.listening, true);
} finally {
  mock.reset();
  try {
    await Promise.all([closeFixtureServer(server), closeFixtureServer(otherServer)]);
  } finally {
    assert.equal(path.dirname(directory), tempRoot);
    assert.ok(path.basename(directory).startsWith('ma-ui-fixture-test-'));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
console.log('UI fixture setup: Chromium retry, exact font bytes and retry, independent ports and owned connection cleanup passed.');
