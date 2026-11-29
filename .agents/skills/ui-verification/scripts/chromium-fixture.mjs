import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

async function retryOnce(label, run) {
  try {
    return await run();
  } catch (error) {
    console.warn(`${label} failed. Retrying once.`, error);
    return run();
  }
}

export async function launchFixtureChromium({ executablePath = process.env.CHROME_EXECUTABLE, showScrollbars = false } = {}) {
  if (executablePath) {
    executablePath = path.resolve(executablePath);
    if (!(await fs.stat(executablePath)).isFile()) throw new Error(`Browser executable is not a file: ${executablePath}`);
  }
  // Playwright chooses its matching headless shell and creates a new temporary
  // profile for each launch attempt. Each scenario still has its own context.
  return retryOnce('Chromium fixture launch', () => chromium.launch({
    headless: true,
    timeout: 12_000,
    executablePath: executablePath || undefined,
    ...(showScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {})
  }));
}

export function listenFixtureServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

export function closeFixtureServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function downloadFont(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 48 || bytes.toString('ascii', 0, 4) !== 'wOF2' || bytes.readUInt32BE(8) !== bytes.length) {
    throw new Error(`Invalid WOFF2 response for ${url}`);
  }
  return bytes;
}

/** Fetch the actual production font bytes before mounting any of the cases. */
export async function prepareFixtureFonts(baseStylesheet, { allowFallback = false } = {}) {
  const css = await fs.readFile(baseStylesheet, 'utf8');
  const urls = [...new Set(css.match(/https:\/\/www\.oppo\.com\/content\/dam\/statics\/fonts\/cn\/OPPOSans[^"')\s]+\.woff2/g))];
  const downloads = await Promise.allSettled(urls.map(url => retryOnce(`Fixture font ${url}`, () => downloadFont(url))));
  const failures = downloads.flatMap((result, index) => result.status === 'rejected'
    ? [`${urls[index]}: ${result.reason.message}${result.reason.cause ? ` (${result.reason.cause})` : ''}`]
    : []);
  if (failures.length) {
    const message = `Could not prepare production OPPO Sans fonts:\n${failures.join('\n')}`;
    if (!allowFallback) throw new Error(message);
    console.warn(`${message}\nExplicit font fallback enabled.`);
  }
  const assets = new Map(urls.map((url, index) => [url, downloads[index].value]));
  return async context => {
    if (!assets.size) return;
    await context.route(url => assets.has(url.href), route => {
      const bytes = assets.get(route.request().url());
      return route.fulfill({
        status: bytes ? 200 : 503,
        contentType: bytes ? 'font/woff2' : 'text/plain',
        headers: { 'access-control-allow-origin': '*' },
        body: bytes ?? 'Fixture font download failed'
      });
    });
  };
}
