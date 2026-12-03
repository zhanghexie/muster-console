import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PAGES_ASSET_LIMIT, githubReleaseUrl } from './build-extension-center-mirror.mjs';

const [originArg, expectedFile, localDirectory] = process.argv.slice(2);
if (!originArg || !expectedFile) throw new Error('Provide the Pages origin and expected catalog file');
const origin = new URL(originArg);
assert.equal(origin.protocol, 'https:');
assert.equal(origin.href, origin.origin + '/');
const expected = await fs.readFile(expectedFile);
const catalogUrl = new URL('/catalog.json', origin);

async function request(url, timeout) {
  if (localDirectory) {
    assert.equal(url.origin, origin.origin);
    assert(!url.pathname.includes('..'));
    return new Response(await fs.readFile(path.join(localDirectory, ...url.pathname.split('/').filter(Boolean))));
  }
  const response = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url.pathname}`);
  return response;
}

let live;
let failure;
for (let attempt = 0; attempt < 6; attempt++) {
  try {
    // Distinguish the new deployment from a previously cached copy.
    catalogUrl.searchParams.set('revision', `${createHash('sha256').update(expected).digest('hex')}-${attempt}`);
    const response = await request(catalogUrl, 15_000);
    const received = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(received, expected, 'Production catalog differs from the approved output');
    live = JSON.parse(received);
    break;
  } catch (error) {
    failure = error;
    if (attempt < 5) await delay(5_000);
  }
}
if (!live) throw failure;

for (const release of live.releases) {
  const url = new URL(release.packageUrl);
  assert.equal(url.origin, origin.origin, 'Package origin must match the production catalog');
  assert.equal(url.href, new URL(`packages/${release.publisherId}/${release.extensionId}/${release.version}/${release.sha256}.json`, origin).href);
  githubReleaseUrl({ ...release, packageUrl: release.sourcePackageUrl }, release.publisherId !== 'muster');
  const digest = createHash('sha256');
  const response = await request(url, 40_000);
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    assert(size <= PAGES_ASSET_LIMIT, 'Package exceeds the Pages file limit');
    digest.update(chunk);
  }
  assert.equal(digest.digest('hex'), release.sha256, release.packageKey);
  console.log(`${release.packageKey}@${release.version} · ${size} bytes · SHA-256 OK`);
}
